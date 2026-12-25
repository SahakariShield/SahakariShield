"""Async SQLAlchemy engine and session factory."""
import os
from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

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


async def get_db() -> AsyncIterator[AsyncSession]:
    """FastAPI-compatible dependency yielding one async database session."""
    async with AsyncSessionLocal() as session:
        yield session


async def dispose_db() -> None:
    """Dispose the connection pool during application shutdown."""
    await engine.dispose()
