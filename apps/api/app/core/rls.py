"""Transaction-scoped PostgreSQL tenant context."""
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def set_tenant_context(session: AsyncSession, coop_id: UUID) -> None:
    if not isinstance(coop_id, UUID):
        coop_id = UUID(str(coop_id))
    # set_config(..., true) is transaction-local, equivalent to SET LOCAL.
    await session.execute(
        text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
        {"tenant_id": str(coop_id)},
    )
