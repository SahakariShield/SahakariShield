"""Platform control-plane endpoints for organizations and global settings."""
import hmac
import json
import os

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.core.db import get_db
from app.core.tenant_db import CORE_DATABASE_URL, provision_organization, resolve_organization
from app.models import Cooperative

router = APIRouter(prefix="/platform", tags=["platform administration"])

class OrganizationCreate(BaseModel):
    slug: str = Field(min_length=3, max_length=50, pattern=r"^[a-z0-9][a-z0-9-]*[a-z0-9]$")
    display_name: str = Field(min_length=2, max_length=200)
    tenant_type: str
    reg_no: str | None = Field(default=None, min_length=1, max_length=100)
    name_ne: str | None = Field(default=None, max_length=255)
    primary_capital_paisa: int = Field(default=0, ge=0, strict=True)
    settings: dict = Field(default_factory=dict)

class SettingsUpdate(BaseModel):
    settings: dict

def require_platform_admin(provided: str | None):
    expected = os.getenv("PLATFORM_ADMIN_API_KEY", "")
    if not expected or not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(403, "Platform administrator key required")

@router.post("/organizations", status_code=201)
async def create_organization(payload: OrganizationCreate, x_platform_admin_key: str | None = Header(default=None)):
    require_platform_admin(x_platform_admin_key)
    if not payload.reg_no:
        raise HTTPException(422, "reg_no is required for cooperative registration")
    try:
        return await provision_organization(
            payload.slug,
            payload.display_name,
            payload.tenant_type,
            payload.settings,
            name_ne=payload.name_ne,
            reg_no=payload.reg_no,
            primary_capital_paisa=payload.primary_capital_paisa,
        )
    except ValueError as exc:
        raise HTTPException(409, str(exc))
    except Exception as exc:
        raise HTTPException(500, f"Organization provisioning failed: {type(exc).__name__}")

@router.get("/organizations")
async def list_organizations(x_platform_admin_key: str | None = Header(default=None)):
    require_platform_admin(x_platform_admin_key)
    engine = create_async_engine(CORE_DATABASE_URL)
    try:
        async with engine.connect() as conn:
            rows = (await conn.execute(text("""
                SELECT organization_id, slug, display_name, tenant_type, database_name, status, created_at
                FROM organizations ORDER BY created_at
            """))).mappings().all()
            return [dict(row) for row in rows]
    finally:
        await engine.dispose()

@router.put("/organizations/{slug}/settings")
async def update_organization_settings(slug: str, payload: SettingsUpdate, x_platform_admin_key: str | None = Header(default=None)):
    require_platform_admin(x_platform_admin_key)
    engine = create_async_engine(CORE_DATABASE_URL)
    try:
        async with engine.begin() as conn:
            result = await conn.execute(text("""
                UPDATE organizations SET settings=CAST(:settings AS jsonb), updated_at=now()
                WHERE slug=:slug
            """), {"slug": slug, "settings": json.dumps(payload.settings)})
            if result.rowcount == 0:
                raise HTTPException(404, "Organization not found")
        return {"slug": slug, "settings": payload.settings, "status": "saved"}
    finally:
        await engine.dispose()

@router.get("/settings")
async def get_platform_settings(x_platform_admin_key: str | None = Header(default=None)):
    require_platform_admin(x_platform_admin_key)
    engine = create_async_engine(CORE_DATABASE_URL)
    try:
        async with engine.connect() as conn:
            rows = (await conn.execute(text("SELECT setting_key, setting_value, updated_at FROM platform_settings ORDER BY setting_key"))).mappings().all()
            return {row["setting_key"]: {"value": row["setting_value"], "updated_at": row["updated_at"].isoformat()} for row in rows}
    finally:
        await engine.dispose()

@router.put("/settings/{setting_key}")
async def update_platform_setting(setting_key: str, payload: SettingsUpdate, x_platform_admin_key: str | None = Header(default=None)):
    require_platform_admin(x_platform_admin_key)
    if len(setting_key) > 100 or not setting_key.replace("_", "").replace("-", "").isalnum():
        raise HTTPException(400, "Invalid setting key")
    engine = create_async_engine(CORE_DATABASE_URL)
    try:
        async with engine.begin() as conn:
            await conn.execute(text("""
                INSERT INTO platform_settings (setting_key, setting_value, updated_at)
                VALUES (:key, CAST(:value AS jsonb), now())
                ON CONFLICT (setting_key) DO UPDATE
                SET setting_value=EXCLUDED.setting_value, updated_at=now()
            """), {"key": setting_key, "value": json.dumps(payload.settings)})
        return {"setting_key": setting_key, "value": payload.settings, "status": "saved"}
    finally:
        await engine.dispose()


@router.get("/organizations/public/{slug}")
async def get_public_organization(slug: str, db: AsyncSession = Depends(get_db)):
    """Return only the public tenant identity required before login."""
    org = await resolve_organization(slug)
    if org is not None:
        return {"coop_id": str(org["organization_id"]), "slug": org["slug"], "display_name": org["display_name"]}
    cooperative = (await db.execute(select(Cooperative).where(Cooperative.slug == slug))).scalar_one_or_none()
    if cooperative is None:
        raise HTTPException(404, "Cooperative not found")
    return {"coop_id": str(cooperative.coop_id), "slug": cooperative.slug, "display_name": cooperative.name_en}
