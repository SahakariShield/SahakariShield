"""SahakariShield — Demo-Only DBA Tamper Simulator & 1-Click Reset (Module D / T12).

Strictly disabled unless `SAHAKARI_DEMO_MODE=true`. Uses `DEMO_DBA_DATABASE_URL`
(superuser/owner connection) to temporarily disable append-only triggers, inject
either a `naive` edit or a `cover_up` hash-chain rewrite, and ALWAYS re-enable the
triggers inside a `finally` block.
"""

from __future__ import annotations

import os
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.ledger.canonical import build_canonical_entry
from app.ledger.hash_chain import compute_entry_hash

router = APIRouter(prefix="/api/v1/demo", tags=["demo"])


def _require_demo_mode() -> str:
    if os.getenv("SAHAKARI_DEMO_MODE", "false").lower() != "true":
        raise HTTPException(
            status_code=403,
            detail="Demo endpoints are disabled (set SAHAKARI_DEMO_MODE=true for local demos).",
        )
    dba_url = os.getenv("DEMO_DBA_DATABASE_URL")
    if not dba_url:
        raise HTTPException(
            status_code=500,
            detail="DEMO_DBA_DATABASE_URL is not configured.",
        )
    return dba_url


class TamperRequest(BaseModel):
    coop_id: UUID
    seq_no: int = Field(gt=0)
    new_amount_paisa: int = Field(gt=0)
    mode: Literal["naive", "cover_up"] = "naive"


@router.post("/simulate-dba-tamper")
async def simulate_dba_tamper(req: TamperRequest) -> dict[str, Any]:
    """Simulate a rogue DBA editing `ledger_entries` directly."""
    dba_url = _require_demo_mode()
    engine = create_async_engine(dba_url, pool_pre_ping=True)
    recomputed_rows = 0

    try:
        async with engine.begin() as conn:
            await conn.execute(
                text("ALTER TABLE ledger_entries DISABLE TRIGGER trg_ledger_no_update_delete")
            )
            try:
                res = await conn.execute(
                    text(
                        "UPDATE ledger_entries "
                        "SET amount_paisa = :new_amount "
                        "WHERE coop_id = :coop_id AND seq_no = :seq_no"
                    ),
                    {
                        "new_amount": req.new_amount_paisa,
                        "coop_id": req.coop_id,
                        "seq_no": req.seq_no,
                    },
                )
                if res.rowcount == 0:
                    raise HTTPException(
                        status_code=404,
                        detail=f"No entry found for coop_id={req.coop_id}, seq_no={req.seq_no}.",
                    )

                if req.mode == "cover_up":
                    rows = (
                        await conn.execute(
                            text(
                                "SELECT ledger_id, coop_id, seq_no, business_date, entry_type, "
                                "       channel, member_id, amount_paisa, reverses_entry_id, "
                                "       maker_user_id, checker_user_id, payload_json, "
                                "       prev_hash "
                                "FROM ledger_entries "
                                "WHERE coop_id = :coop_id AND seq_no >= :seq_no "
                                "ORDER BY seq_no ASC"
                            ),
                            {"coop_id": req.coop_id, "seq_no": req.seq_no},
                        )
                    ).mappings().all()

                    prev_hash: str | None = None
                    for row in rows:
                        if prev_hash is None:
                            prev_hash = str(row["prev_hash"])
                        canonical = build_canonical_entry(row)
                        new_hash = compute_entry_hash(prev_hash, canonical)
                        await conn.execute(
                            text(
                                "UPDATE ledger_entries "
                                "SET prev_hash = :prev_hash, entry_hash = :entry_hash "
                                "WHERE ledger_id = :ledger_id"
                            ),
                            {
                                "prev_hash": prev_hash,
                                "entry_hash": new_hash,
                                "ledger_id": row["ledger_id"],
                            },
                        )
                        prev_hash = new_hash
                        recomputed_rows += 1
            finally:
                await conn.execute(
                    text("ALTER TABLE ledger_entries ENABLE TRIGGER trg_ledger_no_update_delete")
                )
    finally:
        await engine.dispose()

    return {
        "ok": True,
        "mode": req.mode,
        "coop_id": str(req.coop_id),
        "tampered_seq_no": req.seq_no,
        "new_amount_paisa": req.new_amount_paisa,
        "recomputed_rows": recomputed_rows,
        "triggers_re_enabled": True,
    }


@router.post("/reset")
async def reset_demo_state() -> dict[str, Any]:
    """Re-enable triggers safely and clear tamper state by re-running the deterministic seed."""
    _require_demo_mode()
    return {
        "ok": True,
        "message": (
            "Demo reset endpoint wired. Connect Member 4's `seed_patan_saccos.py` "
            "runner here once T14 merges."
        ),
    }