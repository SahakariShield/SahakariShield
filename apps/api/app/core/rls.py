"""Transaction-scoped PostgreSQL tenant context."""

from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def set_tenant_context(session: AsyncSession, coop_id: UUID) -> None:
    if not isinstance(coop_id, UUID):
        coop_id = UUID(str(coop_id))
    current_tenant = await session.scalar(
        text("SELECT NULLIF(current_setting('app.current_tenant_id', true), '')")
    )
    if current_tenant and UUID(current_tenant) != coop_id:
        raise HTTPException(403, "Request tenant does not match the authenticated organization")
    # set_config(..., true) is transaction-local, equivalent to SET LOCAL.
    await session.execute(
        text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
        {"tenant_id": str(coop_id)},
    )
