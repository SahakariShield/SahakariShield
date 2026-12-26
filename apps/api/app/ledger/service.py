"""Append-only, tenant-scoped ledger writes."""

import base64
import hashlib
import os
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import rfc8785
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rls import set_tenant_context
from app.ledger.versioned_hash import HASH_VERSION_V2, compute_expanded_hash
from app.models import Cooperative, LedgerEntry, Loan, Member, User
from app.policy.engine import validate_transaction


async def append_entry(
    transaction: dict[str, Any], user: dict[str, Any], db: AsyncSession
) -> dict[str, Any]:
    coop_id: UUID = user["coop_id"]
    await set_tenant_context(db, coop_id)
    # Serialize financial appends against day-end sealing for this cooperative.
    await db.execute(
        text(
            "SELECT pg_advisory_xact_lock("
            "CAST(hashtext('sahakari:ledger:' || CAST(:coop_id AS text)) AS bigint)"
            ")"
        ),
        {"coop_id": str(coop_id)},
    )
    coop = (
        await db.execute(
            select(Cooperative).where(Cooperative.coop_id == coop_id).with_for_update()
        )
    ).scalar_one_or_none()
    if coop is None:
        raise HTTPException(404, "Cooperative not found")
    entry_type = transaction["entry_type"]
    reference_no = transaction.get("reference_no")
    if reference_no:
        duplicate = (
            await db.execute(
                select(LedgerEntry).where(LedgerEntry.reference_no == reference_no)
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            raise HTTPException(409, "Duplicate voucher reference_no")
    if entry_type == "ASC_VERDICT":
        if user["role"] not in {"ASC_AUDITOR", "AAMA_ADMIN"}:
            raise HTTPException(403, "Only authorized auditors may append ASC verdicts")
        _verify_signed_verdict(transaction.get("payload") or {}, coop_id)
    elif entry_type not in {
        "DEPOSIT",
        "WITHDRAWAL",
        "LOAN_DISBURSEMENT",
        "LOAN_REPAYMENT",
        "CAPITAL_CONTRIBUTION",
        "CAPITAL_EXPENSE",
        "CORRECTION",
    }:
        raise HTTPException(422, "Unsupported ledger entry_type")
    policy = await validate_transaction(transaction, user, db)
    if not policy["valid"]:
        raise HTTPException(422, detail={"message": "Transaction blocked by policy", **policy})

    payload = dict(transaction.get("payload") or {})
    try:
        maker_id = UUID(str(payload["maker_user_id"]))
    except (KeyError, TypeError, ValueError):
        raise HTTPException(422, "payload.maker_user_id is required")
    checker_id = user["user_id"]
    if maker_id == checker_id and transaction["entry_type"] != "ASC_VERDICT":
        raise HTTPException(422, "Maker and checker must differ")
    maker = (
        await db.execute(select(User).where(User.user_id == maker_id, User.coop_id == coop_id))
    ).scalar_one_or_none()
    if maker is None:
        raise HTTPException(422, "Maker must be a user in this cooperative")

    business_date = transaction.get("business_date") or datetime.now(UTC).date()
    if coop.day_end_closed_date and business_date <= coop.day_end_closed_date:
        raise HTTPException(409, "Business date is already closed")

    last = (
        await db.execute(
            select(LedgerEntry)
            .where(LedgerEntry.coop_id == coop_id)
            .order_by(LedgerEntry.seq_no.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    ledger_id = uuid4()
    transaction_id = f"TX-{uuid4().hex[:16].upper()}"
    reference_no = reference_no or f"LEGACY-{ledger_id.hex}"
    purpose = str(transaction.get("purpose") or payload.get("purpose") or entry_type)
    guarantor_member_id = transaction.get("guarantor_member_id")
    if guarantor_member_id is None and payload.get("guarantor_ids"):
        guarantor_member_id = payload["guarantor_ids"][0]
    if guarantor_member_id is not None:
        guarantor_member_id = UUID(str(guarantor_member_id))
    interest_spread = transaction.get("interest_spread_pct")
    if interest_spread is None:
        interest_spread = payload.get("interest_spread_pct")
    if interest_spread is not None:
        interest_spread = Decimal(str(interest_spread)).quantize(Decimal("0.01"))
    amount_paisa = int(transaction["amount_paisa"])
    if entry_type == "ASC_VERDICT":
        amount_paisa = 0
    elif amount_paisa <= 0:
        raise HTTPException(422, "amount_paisa must be positive")
    member_id = transaction.get("member_id")
    if member_id is not None:
        member_id = UUID(str(member_id))
    member = None
    if member_id is not None:
        member = (
            await db.execute(
                select(Member)
                .where(Member.member_id == member_id, Member.coop_id == coop_id)
                .with_for_update()
            )
        ).scalar_one_or_none()
        if member is None:
            raise HTTPException(422, "Member must belong to this cooperative")
    if entry_type in {"DEPOSIT", "WITHDRAWAL"} and member is None:
        raise HTTPException(422, f"{entry_type} requires member_id")
    if entry_type == "WITHDRAWAL" and member.regular_savings_paisa < amount_paisa:
        raise HTTPException(422, "Withdrawal exceeds the member's available savings")

    material = {
        "ledger_id": str(ledger_id),
        "coop_id": str(coop_id),
        "seq_no": (last.seq_no + 1) if last else 1,
        "business_date": business_date.isoformat(),
        "entry_type": entry_type,
        "channel": transaction["channel"],
        "member_id": str(member_id) if member_id else None,
        "amount_paisa": amount_paisa,
        "transaction_id": transaction_id,
        "reference_no": reference_no,
        "purpose": purpose,
        "guarantor_role": str(transaction.get("guarantor_role") or payload.get("guarantor_role") or "NONE"),
        "guarantor_member_id": str(guarantor_member_id) if guarantor_member_id else None,
        "interest_spread_pct": str(interest_spread) if interest_spread is not None else None,
        "tenure_months": transaction.get("tenure_months") or payload.get("tenure_months"),
        "collateral_type": str(transaction.get("collateral_type") or payload.get("collateral_type") or "NONE"),
        "maker_user_id": str(maker_id),
        "checker_user_id": str(checker_id),
        "payload_json": payload,
        "prev_hash": last.entry_hash if last else None,
    }
    entry_hash = compute_expanded_hash(material)
    entry = LedgerEntry(
        ledger_id=ledger_id,
        coop_id=coop_id,
        seq_no=material["seq_no"],
        business_date=business_date,
        entry_type=entry_type,
        channel=transaction["channel"],
        member_id=member_id,
        amount_paisa=amount_paisa,
        maker_user_id=maker_id,
        checker_user_id=checker_id,
        payload_json=payload,
        prev_hash=material["prev_hash"],
        entry_hash=entry_hash,
        hash_version=HASH_VERSION_V2,
        transaction_id=transaction_id,
        reference_no=reference_no,
        purpose=purpose,
        guarantor_role=str(transaction.get("guarantor_role") or payload.get("guarantor_role") or "NONE"),
        guarantor_member_id=guarantor_member_id,
        interest_spread_pct=Decimal(str(interest_spread)) if interest_spread is not None else None,
        tenure_months=transaction.get("tenure_months") or payload.get("tenure_months"),
        collateral_type=str(transaction.get("collateral_type") or payload.get("collateral_type") or "NONE"),
    )
    db.add(entry)

    if entry_type == "LOAN_DISBURSEMENT":
        if not member_id:
            raise HTTPException(422, "Loan disbursement requires member_id")
        try:
            guarantors = [UUID(str(value)) for value in payload.get("guarantor_ids", [])]
            sector = str(payload["sector"])
            interest_rate_bps = int(
                Decimal(str(interest_spread)) * 100
                if interest_spread is not None
                else payload["interest_rate_bps"]
            )
            tenure_months = int(
                transaction.get("tenure_months") or payload["tenure_months"]
            )
            disbursed_at = datetime.now(UTC)
        except (KeyError, TypeError, ValueError):
            raise HTTPException(
                422, "Loan disbursement requires sector and integer interest_rate_bps"
            )
        if not sector or interest_rate_bps < 0 or len(guarantors) > 2:
            raise HTTPException(422, "Invalid loan terms")
        member.active_debt_paisa += amount_paisa
        if hasattr(coop, "liquid_reserve_paisa"):
            coop.liquid_reserve_paisa -= amount_paisa
        db.add(
            Loan(
                coop_id=coop_id,
                borrower_id=member_id,
                principal_paisa=amount_paisa,
                interest_rate_bps=interest_rate_bps,
                tenure_months=tenure_months,
                sector=sector,
                is_secured=bool(payload.get("is_secured", False)),
                collateral_parcel_id=payload.get("collateral_parcel_id"),
                ltv_bps=payload.get("ltv_bps"),
                guarantor_1_id=guarantors[0] if guarantors else None,
                guarantor_2_id=guarantors[1] if len(guarantors) > 1 else None,
                disbursed_at=disbursed_at,
            )
        )
    elif entry_type == "DEPOSIT":
        member.regular_savings_paisa += amount_paisa
        if hasattr(coop, "total_deposits_paisa"):
            coop.total_deposits_paisa += amount_paisa
            coop.liquid_reserve_paisa += amount_paisa
    elif entry_type == "WITHDRAWAL":
        member.regular_savings_paisa -= amount_paisa
        if hasattr(coop, "total_deposits_paisa"):
            coop.total_deposits_paisa -= amount_paisa
            coop.liquid_reserve_paisa -= amount_paisa
    elif entry_type == "LOAN_REPAYMENT":
        if member is not None:
            member.active_debt_paisa = max(0, member.active_debt_paisa - amount_paisa)
        if hasattr(coop, "liquid_reserve_paisa"):
            coop.liquid_reserve_paisa += amount_paisa

    await db.flush()
    return {
        "transaction_id": transaction_id,
        "reference_no": reference_no,
        "ledger_id": str(ledger_id),
        "seq_no": entry.seq_no,
        "entry_hash": entry_hash,
        "prev_hash": entry.prev_hash,
        "policy": policy,
    }


def _verify_signed_verdict(payload: dict[str, Any], coop_id: UUID) -> None:
    required = {
        "alert_id",
        "coop_id",
        "verdict",
        "rationale",
        "signed_by",
        "signed_at",
        "signature_algorithm",
        "signature_b64",
        "verdict_sha256",
        "maker_user_id",
    }
    if set(payload) != required or payload["signature_algorithm"] != "Ed25519":
        raise HTTPException(
            422, "ASC verdict payload is incomplete or has an unsupported signature"
        )
    if payload["coop_id"] != str(coop_id) or payload["signed_by"] != payload["maker_user_id"]:
        raise HTTPException(422, "ASC verdict signer or tenant does not match")
    key_pem = os.getenv("ASC_ED25519_PRIVATE_KEY")
    if not key_pem and os.getenv("SAHAKARI_USE_DEMO_KEYS", "").lower() == "true":
        from app.ledger.anchor import DEFAULT_CHECKPOINT_PRIVKEY_PATH
        if DEFAULT_CHECKPOINT_PRIVKEY_PATH.is_file():
            key_pem = DEFAULT_CHECKPOINT_PRIVKEY_PATH.read_text(encoding="utf-8")
    if not key_pem:
        raise HTTPException(503, "ASC_ED25519_PRIVATE_KEY is required to verify verdicts")
    try:
        private_key = serialization.load_pem_private_key(key_pem.encode("utf-8"), password=None)
    except (ValueError, TypeError):
        raise HTTPException(503, "ASC_ED25519_PRIVATE_KEY must be an unencrypted PEM private key")
    if not isinstance(private_key, Ed25519PrivateKey):
        raise HTTPException(503, "ASC_ED25519_PRIVATE_KEY must contain an Ed25519 key")
    signed_material = {
        key: payload[key]
        for key in ("alert_id", "coop_id", "verdict", "rationale", "signed_by", "signed_at")
    }
    material = rfc8785.dumps(signed_material)
    if hashlib.sha256(material).hexdigest() != payload["verdict_sha256"]:
        raise HTTPException(422, "ASC verdict hash does not match its signed content")
    try:
        signature = base64.b64decode(payload["signature_b64"], validate=True)
        private_key.public_key().verify(signature, material)
    except (ValueError, TypeError, InvalidSignature):
        raise HTTPException(422, "ASC verdict signature is invalid")
