"""Organization-aware async SQLAlchemy sessions."""
import os
from collections.abc import AsyncIterator

from fastapi import Header, HTTPException
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql+asyncpg://sahakari_app:sahakari_app_dev_password@localhost:5432/sahakarishield",
)
engine = create_async_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_size=5,
    max_overflow=10,
    echo=os.getenv("SQL_ECHO", "false").lower() == "true",
)
AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)


async def get_db(
    x_organization_id: str | None = Header(default=None, alias="X-Organization-ID"),
) -> AsyncIterator[AsyncSession]:
    """Route requests to an organization's isolated database.

    X-Organization-ID accepts its registered slug or UUID. The legacy shared
    database fallback is available only in development for local migration.
    Successful requests commit once; failed requests are rolled back.
    """
    if not x_organization_id:
        if os.getenv("APP_ENV", "development").lower() != "development":
            raise HTTPException(400, "X-Organization-ID header is required")
        async with AsyncSessionLocal() as session:
            try:
                yield session
                await session.commit()
                from app.core.realtime import publish_committed_events
                await publish_committed_events(session)
            except Exception:
                await session.rollback()
                raise
        return

    from app.core.tenant_db import organization_session

    async with organization_session(x_organization_id) as session:
        try:
            yield session
            await session.commit()
            from app.core.realtime import publish_committed_events
            await publish_committed_events(session)
        except Exception:
            await session.rollback()
            raise


async def dispose_db() -> None:
    await engine.dispose()
    from app.core.tenant_db import dispose_tenant_engines

    await dispose_tenant_engines()

