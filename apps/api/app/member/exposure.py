"""Hamilton exposure allocation with an optional anchored ledger proof."""
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rls import set_tenant_context
from app.ledger.merkle import build_proof
from app.models import Cooperative, LedgerEntry, Member, MerkleAnchor


def hamilton_allocate(total: int, weights: dict[str, int]) -> dict[str, int]:
    if total < 0 or any(weight < 0 for weight in weights.values()):
        raise ValueError("Hamilton inputs must be non-negative")
    denominator = sum(weights.values())
    if denominator == 0:
        return {key: 0 for key in weights}
    allocations = {key: total * weight // denominator for key, weight in weights.items()}
    remainders = {key: total * weight % denominator for key, weight in weights.items()}
    remainder_paisa = total - sum(allocations.values())
    winners = sorted(weights, key=lambda key: (-remainders[key], key))
    for key in winners[:remainder_paisa]:
        allocations[key] += 1
    return allocations


async def get_member_exposure(user: dict[str, Any], db: AsyncSession) -> dict[str, Any]:
    member_id = user.get("member_id")
    if member_id is None:
        raise HTTPException(403, "This user is not linked to a cooperative member")
    await set_tenant_context(db, user["coop_id"])
    coop = (
        await db.execute(select(Cooperative).where(Cooperative.coop_id == user["coop_id"]))
    ).scalar_one_or_none()
    if coop is None:
        raise HTTPException(404, "Cooperative not found")
    members = (
        await db.execute(select(Member).where(Member.coop_id == user["coop_id"]))
    ).scalars().all()
    weights = {str(member.member_id): member.regular_savings_paisa for member in members}
    allocations = hamilton_allocate(coop.primary_capital_paisa, weights)
    own_member_id = str(member_id)
    if own_member_id not in allocations:
        raise HTTPException(403, "Linked member does not belong to this cooperative")

    anchor = (
        await db.execute(
            select(MerkleAnchor)
            .where(MerkleAnchor.coop_id == user["coop_id"])
            .order_by(MerkleAnchor.batch_date.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    proof_status = "NO_ANCHOR"
    proof: dict[str, Any] | None = None
    if anchor:
        entries = (
            await db.execute(
                select(LedgerEntry)
                .where(
                    LedgerEntry.coop_id == user["coop_id"],
                    LedgerEntry.seq_no >= anchor.seq_from,
                    LedgerEntry.seq_no <= anchor.seq_to,
                )
                .order_by(LedgerEntry.seq_no)
            )
        ).scalars().all()
        own_indexes = [
            index for index, entry in enumerate(entries) if entry.member_id == member_id
        ]
        if not own_indexes:
            proof_status = "NO_MEMBER_ENTRY"
        elif len(entries) != anchor.leaf_count:
            proof_status = "ANCHOR_RANGE_MISMATCH"
        else:
            index = own_indexes[-1]
            candidate = build_proof([entry.entry_hash for entry in entries], index)
            if candidate["root"].lower() != anchor.merkle_root_hex.lower():
                proof_status = "ANCHOR_ROOT_MISMATCH"
            else:
                proof_status = "VERIFIED"
                proof = {
                    "ledger_id": str(entries[index].ledger_id),
                    "seq_no": entries[index].seq_no,
                    "entry_hash": entries[index].entry_hash,
                    "leaf_index": index,
                    **candidate,
                }

    return {
        "member_id": own_member_id,
        "capital_exposure_paisa": allocations[own_member_id],
        "cooperative_capital_paisa": coop.primary_capital_paisa,
        "member_savings_paisa": weights[own_member_id],
        "total_savings_paisa": sum(weights.values()),
        "allocation_method": "HAMILTON_LARGEST_REMAINDER",
        "merkle_proof_status": proof_status,
        "merkle_proof": proof,
    }
