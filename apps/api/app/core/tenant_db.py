"""Control-plane registry and isolated PostgreSQL database provisioning."""
import asyncio
import json
import os
import re
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from alembic.config import Config
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from alembic import command

CORE_DATABASE_URL = os.getenv("CORE_DATABASE_URL", "postgresql+asyncpg://sahakari_app:sahakari_app_dev_password@localhost:5432/sahakarishield_core")
ADMIN_DATABASE_URL = os.getenv("POSTGRES_ADMIN_URL", "postgresql+asyncpg://sahakari_admin:local_admin_password_change_me@localhost:5432/postgres")
TENANT_DATABASE_URL = os.getenv("TENANT_DATABASE_URL", "postgresql+asyncpg://sahakari_app:sahakari_app_dev_password@localhost:5432/sahakarishield")
_tenant_engines = {}

def tenant_url(db_name: str) -> str:
    return make_url(TENANT_DATABASE_URL).set(database=db_name).render_as_string(hide_password=False)

def _tenant_engine(db_name: str):
    if db_name not in _tenant_engines:
        _tenant_engines[db_name] = create_async_engine(tenant_url(db_name), pool_pre_ping=True, pool_size=5, max_overflow=10)
    return _tenant_engines[db_name]

async def initialize_core_database():
    """Create the core control-plane database and organization registry."""
    admin = create_async_engine(ADMIN_DATABASE_URL, isolation_level="AUTOCOMMIT")
    try:
        async with admin.connect() as conn:
            exists = await conn.scalar(text("SELECT 1 FROM pg_database WHERE datname='sahakarishield_core'"))
            if not exists:
                await conn.execute(text("CREATE DATABASE sahakarishield_core"))
    finally:
        await admin.dispose()

    core_admin = create_async_engine(make_url(ADMIN_DATABASE_URL).set(database="sahakarishield_core"))
    try:
        async with core_admin.begin() as conn:
            await conn.execute(text("GRANT CONNECT ON DATABASE sahakarishield_core TO sahakari_app"))
            await conn.execute(text("GRANT USAGE, CREATE ON SCHEMA public TO sahakari_app"))
    finally:
        await core_admin.dispose()

    core = create_async_engine(CORE_DATABASE_URL)
    try:
        async with core.begin() as conn:
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS organizations (
                    organization_id UUID PRIMARY KEY,
                    slug VARCHAR(63) UNIQUE NOT NULL,
                    display_name VARCHAR(200) NOT NULL,
                    tenant_type VARCHAR(20) NOT NULL CHECK (tenant_type IN ('SACCOS','AAMA_SAMUHA')),
                    database_name VARCHAR(63) UNIQUE NOT NULL,
                    status VARCHAR(20) NOT NULL DEFAULT 'PROVISIONING'
                        CHECK (status IN ('PROVISIONING','ACTIVE','SUSPENDED','FAILED')),
                    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """))
            await conn.execute(text("CREATE INDEX IF NOT EXISTS ix_organizations_status ON organizations(status)"))
            await conn.execute(text("""
                CREATE TABLE IF NOT EXISTS platform_settings (
                    setting_key VARCHAR(100) PRIMARY KEY,
                    setting_value JSONB NOT NULL,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            """))
    finally:
        await core.dispose()

async def resolve_organization(identifier: str):
    core = create_async_engine(CORE_DATABASE_URL, pool_pre_ping=True)
    try:
        async with core.connect() as conn:
            row = (await conn.execute(text("""
                SELECT organization_id, slug, display_name, tenant_type, database_name, status
                FROM organizations WHERE slug=:identifier OR organization_id::text=:identifier
            """), {"identifier": identifier})).mappings().first()
            if row is None or row["status"] != "ACTIVE":
                return None
            return dict(row)
    finally:
        await core.dispose()

@asynccontextmanager
async def organization_session(identifier: str):
    org = await resolve_organization(identifier)
    if org is None:
        raise HTTPException(404, "Organization not found or inactive")
    factory = async_sessionmaker(_tenant_engine(org["database_name"]), class_=AsyncSession, expire_on_commit=False, autoflush=False)
    async with factory() as session:
        await session.execute(
            text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
            {"tenant_id": str(org["organization_id"])},
        )
        yield session

async def dispose_tenant_engines():
    for engine in _tenant_engines.values():
        await engine.dispose()
    _tenant_engines.clear()

async def provision_organization(
    slug: str,
    display_name: str,
    tenant_type: str,
    settings: dict | None = None,
    *,
    name_ne: str | None = None,
    reg_no: str | None = None,
    primary_capital_paisa: int = 0,
):
    """Create a dedicated database, migrate it, and register it as active."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,48}[a-z0-9]", slug):
        raise ValueError("slug must be 3-50 lowercase letters, digits or hyphens")
    if tenant_type not in {"SACCOS", "AAMA_SAMUHA"}:
        raise ValueError("Unsupported tenant type")
    if tenant_type == "SACCOS" and primary_capital_paisa <= 0:
        raise ValueError("SACCOS primary_capital_paisa must be greater than zero")

    core = create_async_engine(CORE_DATABASE_URL)
    try:
        async with core.connect() as conn:
            duplicate = await conn.scalar(text("SELECT 1 FROM organizations WHERE slug=:slug"), {"slug": slug})
            if duplicate:
                raise ValueError("Organization slug already exists")
    finally:
        await core.dispose()

    org_id = uuid.uuid4()
    db_name = "ss_org_" + org_id.hex
    admin = create_async_engine(ADMIN_DATABASE_URL, isolation_level="AUTOCOMMIT")
    try:
        async with admin.connect() as conn:
            await conn.execute(text(f'CREATE DATABASE "{db_name}"'))
    finally:
        await admin.dispose()

    try:
        api_root = Path(__file__).resolve().parents[2]
        cfg = Config(str(api_root / "alembic.ini"))
        cfg.set_main_option("sqlalchemy.url", make_url(ADMIN_DATABASE_URL).set(database=db_name).render_as_string(hide_password=False).replace("%", "%%"))
        # Prevent env.py from replacing this per-tenant admin URL with the
        # process-wide MIGRATION_DATABASE_URL used for the shared bootstrap DB.
        cfg.attributes["tenant_provisioning"] = True
        await asyncio.to_thread(command.upgrade, cfg, "head")

        tenant_engine = create_async_engine(tenant_url(db_name))
        try:
            async with tenant_engine.begin() as conn:
                await conn.execute(text("SELECT set_config('app.current_tenant_id', :id, true)"), {"id": str(org_id)})
                await conn.execute(text("""
                    INSERT INTO cooperatives
                      (coop_id, name, tenant_type, slug, name_en, name_ne, reg_no, primary_capital_paisa)
                    VALUES
                      (:id, :name, :kind, :slug, :name_en, :name_ne, :reg_no, :capital)
                """), {
                    "id": org_id,
                    "name": display_name,
                    "kind": tenant_type,
                    "slug": slug,
                    "name_en": display_name,
                    "name_ne": name_ne or display_name,
                    "reg_no": reg_no or f"PENDING-{org_id.hex[:20].upper()}",
                    "capital": primary_capital_paisa,
                })
        finally:
            await tenant_engine.dispose()

        core = create_async_engine(CORE_DATABASE_URL)
        try:
            async with core.begin() as conn:
                await conn.execute(text("""
                    INSERT INTO organizations
                    (organization_id, slug, display_name, tenant_type, database_name, status, settings)
                    VALUES (:id, :slug, :name, :kind, :db, 'ACTIVE', CAST(:settings AS jsonb))
                """), {"id": org_id, "slug": slug, "name": display_name, "kind": tenant_type,
                       "db": db_name, "settings": json.dumps(settings or {})})
        finally:
            await core.dispose()
        return {"organization_id": str(org_id), "slug": slug, "database_name": db_name, "status": "ACTIVE"}
    except Exception:
        core = create_async_engine(CORE_DATABASE_URL)
        try:
            async with core.begin() as conn:
                await conn.execute(text("""
                    INSERT INTO organizations
                    (organization_id, slug, display_name, tenant_type, database_name, status)
                    VALUES (:id, :slug, :name, :kind, :db, 'FAILED')
                    ON CONFLICT (slug) DO NOTHING
                """), {"id": org_id, "slug": slug, "name": display_name, "kind": tenant_type, "db": db_name})
        finally:
            await core.dispose()
        raise
