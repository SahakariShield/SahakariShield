"""SahakariShield Subsystem 1 — Concurrency-Safe Ledger Append Service (Module B / T05).

Implements Lane A (synchronous, <50ms, zero AI):
    1. Validate strict integer paisa, Maker-Checker, and entry-type invariants.
    2. Open READ COMMITTED transaction (owned by `append_entry`).
    3. Bind transaction-local PostgreSQL RLS (`app.current_tenant_id`).
    4. Acquire per-cooperative `pg_advisory_xact_lock`.
    5. Verify cooperative exists and `business_date > day_end_closed_date`.
    6. Run Tier-1 deterministic policy gate (skipped for CORRECTION & AUDIT_DECISION).
    7. Read chain head (`seq_no`, `entry_hash` or `GENESIS_HASH`).
    8. Mint `uuid4()`, compute RFC 8785 + SHA-256 `entry_hash` via FROZEN Module A.
    9. INSERT into `ledger_entries` and COMMIT.
   10. Schedule Lane B Tier-2 worker strictly POST-COMMIT using primitive `str` UUIDs only.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal, Protocol
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from .canonical import MAX_SAFE_INT, assert_no_floats, canonical_dumps
from .hash_chain import GENESIS_HASH, compute_entry_hash

# ---------------------------------------------------------------------------
# Constants & Entry Types
# ---------------------------------------------------------------------------

VALID_ENTRY_TYPES: frozenset[str] = frozenset(
    {
        "DEPOSIT",
        "WITHDRAWAL",
        "LOAN_DISBURSEMENT",
        "LOAN_REPAYMENT",
        "CORRECTION",
        "AUDIT_DECISION",
    }
)

VALID_CHANNELS: frozenset[str] = frozenset(
    {
        "CASH",
        "BANK_TRANSFER",
        "CONNECTIPS",
        "CHEQUE",
        "INTERNAL_JOURNAL",
    }
)

# Per T05 spec: Tier-1 policy gate is skipped for non-originating ledger entries.
POLICY_BYPASS_ENTRY_TYPES: frozenset[str] = frozenset({"CORRECTION", "AUDIT_DECISION"})

# Non-monetary governance entries do not trigger monetary Tier-2 fraud scoring.
TIER2_SKIP_ENTRY_TYPES: frozenset[str] = frozenset({"AUDIT_DECISION"})

PolicyStatus = Literal["PASS", "SOFT_WARN", "HARD_BLOCK"]


# ---------------------------------------------------------------------------
# Domain Exceptions (map cleanly to HTTP status codes in FastAPI routes)
# ---------------------------------------------------------------------------


class LedgerError(Exception):
    """Base error for ledger write operations."""

    http_status: int = 400


class InvalidLedgerEntryError(LedgerError):
    """Raised when an entry violates money, type, or structural invariants."""

    http_status: int = 422


class MakerCheckerViolationError(LedgerError):
    """Raised when checker_user_id equals maker_user_id."""

    http_status: int = 422


class CooperativeNotFoundError(LedgerError):
    """Raised when the target cooperative does not exist or is hidden by RLS."""

    http_status: int = 404


class DayEndClosedError(LedgerError):
    """Raised when attempting to back-date an entry on or before day_end_closed_date."""

    http_status: int = 409


class PolicyHardBlockError(LedgerError):
    """Raised when the Tier-1 deterministic policy engine returns HARD_BLOCK."""

    http_status: int = 422

    def __init__(self, verdict: PolicyVerdict) -> None:
        self.verdict = verdict
        super().__init__(
            f"Transaction blocked by Tier-1 policy ({len(verdict.deviations)} violation(s))."
        )


# ---------------------------------------------------------------------------
# Typed Contracts (DTOs & Protocols)
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class PolicyDeviation:
    rule_code: str
    flagged_field: str
    severity: Literal["SOFT_WARN", "HARD_BLOCK"]
    actual_value: Any
    statutory_limit: Any
    legal_citation: str
    remediation: str = ""


@dataclass(frozen=True, slots=True)
class PolicyVerdict:
    verdict: PolicyStatus
    deviations: tuple[PolicyDeviation, ...] = ()

    @property
    def is_blocked(self) -> bool:
        return self.verdict == "HARD_BLOCK"


@dataclass(frozen=True, slots=True)
class CooperativeContext:
    coop_id: UUID
    tenant_type: str
    primary_capital_paisa: int
    day_end_closed_date: date | None


@dataclass(frozen=True, slots=True)
class LedgerEntryInput:
    coop_id: UUID
    business_date: date
    entry_type: str
    channel: str
    amount_paisa: int
    maker_user_id: UUID
    checker_user_id: UUID | None = None
    member_id: UUID | None = None
    reverses_entry_id: UUID | None = None
    payload_json: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class AppendedEntry:
    ledger_id: UUID
    coop_id: UUID
    seq_no: int
    business_date: date
    entry_type: str
    channel: str
    member_id: UUID | None
    amount_paisa: int
    reverses_entry_id: UUID | None
    maker_user_id: UUID
    checker_user_id: UUID | None
    payload_json: dict[str, Any]
    prev_hash: str
    entry_hash: str


@dataclass(frozen=True, slots=True)
class AppendResult:
    entry: AppendedEntry
    policy_verdict: PolicyVerdict
    tier2_scheduled: bool


class BackgroundTaskScheduler(Protocol):
    """Matches FastAPI's `BackgroundTasks.add_task` signature."""

    def add_task(self, func: Callable[..., Any], *args: Any, **kwargs: Any) -> None: ...


PolicyEvaluatorFn = Callable[
    [AsyncSession, CooperativeContext, LedgerEntryInput],
    Awaitable[PolicyVerdict],
]

Tier2DispatcherFn = Callable[[str, str], Any]


# ---------------------------------------------------------------------------
# Pure Helper: signed_effect(entry)
# ---------------------------------------------------------------------------


def signed_effect(entry: Mapping[str, Any] | Any) -> int:
    """Return the signed integer-paisa cashflow impact of a ledger entry.

    Convention (cooperative liquidity pool perspective):
      - DEPOSIT / LOAN_REPAYMENT  -> +amount_paisa (inflow to pool)
      - WITHDRAWAL / LOAN_DISBURSEMENT -> -amount_paisa (outflow from pool)
      - CORRECTION -> amount_paisa as signed adjustment (+/-)
      - AUDIT_DECISION -> 0 (immutable governance record; non-monetary)
    """
    if isinstance(entry, Mapping):
        entry_type = entry["entry_type"]
        amount = entry["amount_paisa"]
    else:
        entry_type = entry.entry_type
        amount = entry.amount_paisa

    if isinstance(amount, bool) or not isinstance(amount, int):
        raise InvalidLedgerEntryError(
            f"amount_paisa must be strict int (not bool/float), got {type(amount).__name__}"
        )
    if abs(amount) > MAX_SAFE_INT:
        raise InvalidLedgerEntryError(
            f"amount_paisa exceeds safe integer bound (abs(v) < 2**53): {amount}"
        )

    if entry_type in ("DEPOSIT", "LOAN_REPAYMENT"):
        if amount <= 0:
            raise InvalidLedgerEntryError(
                f"{entry_type} requires positive amount_paisa, got {amount}"
            )
        return amount

    if entry_type in ("WITHDRAWAL", "LOAN_DISBURSEMENT"):
        if amount <= 0:
            raise InvalidLedgerEntryError(
                f"{entry_type} requires positive amount_paisa, got {amount}"
            )
        return -amount

    if entry_type == "CORRECTION":
        if amount == 0:
            raise InvalidLedgerEntryError("CORRECTION requires non-zero amount_paisa")
        return amount

    if entry_type == "AUDIT_DECISION":
        if amount != 0:
            raise InvalidLedgerEntryError(
                f"AUDIT_DECISION must have amount_paisa == 0, got {amount}"
            )
        return 0

    raise InvalidLedgerEntryError(f"Unsupported entry_type: {entry_type!r}")


# ---------------------------------------------------------------------------
# Internal Validation
# ---------------------------------------------------------------------------


def _validate_entry_input(entry_input: LedgerEntryInput) -> None:
    if entry_input.entry_type not in VALID_ENTRY_TYPES:
        raise InvalidLedgerEntryError(
            f"Invalid entry_type {entry_input.entry_type!r}; "
            f"expected one of {sorted(VALID_ENTRY_TYPES)}"
        )

    if entry_input.channel not in VALID_CHANNELS:
        raise InvalidLedgerEntryError(
            f"Invalid channel {entry_input.channel!r}; "
            f"expected one of {sorted(VALID_CHANNELS)}"
        )

    # Validates strict integer paisa, safe bounds, and entry-type sign rules.
    signed_effect(entry_input)

    if (
        entry_input.checker_user_id is not None
        and entry_input.checker_user_id == entry_input.maker_user_id
    ):
        raise MakerCheckerViolationError(
            "Maker-Checker violation: checker_user_id cannot equal maker_user_id."
        )

    if entry_input.entry_type == "CORRECTION" and entry_input.reverses_entry_id is None:
        raise InvalidLedgerEntryError(
            "CORRECTION entries must specify reverses_entry_id."
        )

    if not isinstance(entry_input.payload_json, dict):
        raise InvalidLedgerEntryError("payload_json must be a JSON object (dict).")

    try:
        assert_no_floats(entry_input.payload_json, path="$.payload_json")
    except (TypeError, ValueError) as exc:
        raise InvalidLedgerEntryError(str(exc)) from exc


async def _default_pass_policy(
    _session: AsyncSession,
    _coop: CooperativeContext,
    _entry: LedgerEntryInput,
) -> PolicyVerdict:
    return PolicyVerdict(verdict="PASS")


# ---------------------------------------------------------------------------
# Core Lane A Service: append_entry()
# ---------------------------------------------------------------------------


async def append_entry(
    session: AsyncSession,
    entry_input: LedgerEntryInput,
    *,
    policy_evaluator: PolicyEvaluatorFn | None = None,
    background_tasks: BackgroundTaskScheduler | None = None,
    tier2_dispatcher: Tier2DispatcherFn | None = None,
) -> AppendResult:
    """Atomically validate, hash-chain, and append a single ledger entry.

    Requires a fresh `AsyncSession` not already inside a transaction so that
    `append_entry` controls `READ COMMITTED`, `pg_advisory_xact_lock`, and
    guarantees COMMIT completes *before* scheduling Lane B Tier-2 tasks.
    """
    _validate_entry_input(entry_input)

    if session.in_transaction():
        raise RuntimeError(
            "append_entry() must own the transaction boundary; "
            "pass a fresh AsyncSession with no active transaction."
        )

    coop_id_str = str(entry_input.coop_id)
    evaluator = policy_evaluator or _default_pass_policy

    async with session.begin():
        # 1. Explicit READ COMMITTED (advisory lock serializes per-coop writers cleanly)
        await session.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED"))

        # 2. Enforce PostgreSQL Row-Level Security tenant context for this transaction
        await session.execute(
            text("SELECT set_config('app.current_tenant_id', :coop_id, true)"),
            {"coop_id": coop_id_str},
        )

        # 3. Acquire per-cooperative transaction-scoped advisory lock (prevents forks)
        await session.execute(
            text(
                "SELECT pg_advisory_xact_lock("
                "CAST(hashtext('sahakari:ledger:' || CAST(:coop_id AS text)) AS bigint)"
                ")"
            ),
            {"coop_id": coop_id_str},
        )

        # 4. Load cooperative config & check day_end_closed_date guard
        coop_row = (
            await session.execute(
                text(
                    "SELECT coop_id, tenant_type, primary_capital_paisa, day_end_closed_date "
                    "FROM cooperatives "
                    "WHERE coop_id = :coop_id"
                ),
                {"coop_id": entry_input.coop_id},
            )
        ).mappings().first()

        if coop_row is None:
            raise CooperativeNotFoundError(
                f"Cooperative {coop_id_str} not found or inaccessible under RLS."
            )

        coop_ctx = CooperativeContext(
            coop_id=coop_row["coop_id"],
            tenant_type=coop_row["tenant_type"],
            primary_capital_paisa=int(coop_row["primary_capital_paisa"]),
            day_end_closed_date=coop_row["day_end_closed_date"],
        )

        if (
            coop_ctx.day_end_closed_date is not None
            and entry_input.business_date <= coop_ctx.day_end_closed_date
        ):
            raise DayEndClosedError(
                f"Cannot append entry for business_date={entry_input.business_date.isoformat()}: "
                f"ledger is closed and anchored through {coop_ctx.day_end_closed_date.isoformat()}."
            )

        # 5. Lane A Tier-1 Deterministic Policy Gate (skipped for CORRECTION / AUDIT_DECISION)
        if entry_input.entry_type in POLICY_BYPASS_ENTRY_TYPES:
            policy_verdict = PolicyVerdict(verdict="PASS")
        else:
            policy_verdict = await evaluator(session, coop_ctx, entry_input)
            if policy_verdict.is_blocked:
                raise PolicyHardBlockError(policy_verdict)

        # 6. Read current chain head under the advisory lock
        head_row = (
            await session.execute(
                text(
                    "SELECT seq_no, entry_hash "
                    "FROM ledger_entries "
                    "WHERE coop_id = :coop_id "
                    "ORDER BY seq_no DESC "
                    "LIMIT 1"
                ),
                {"coop_id": entry_input.coop_id},
            )
        ).mappings().first()

        if head_row is None:
            next_seq_no = 1
            prev_hash = GENESIS_HASH
        else:
            next_seq_no = int(head_row["seq_no"]) + 1
            prev_hash = str(head_row["entry_hash"])

        # 7. Mint UUID and compute deterministic hash using FROZEN Module A
        ledger_id = uuid4()
        canonical_input = {
            "ledger_id": ledger_id,
            "coop_id": entry_input.coop_id,
            "seq_no": next_seq_no,
            "business_date": entry_input.business_date,
            "entry_type": entry_input.entry_type,
            "channel": entry_input.channel,
            "member_id": entry_input.member_id,
            "amount_paisa": entry_input.amount_paisa,
            "reverses_entry_id": entry_input.reverses_entry_id,
            "maker_user_id": entry_input.maker_user_id,
            "checker_user_id": entry_input.checker_user_id,
            "payload_json": entry_input.payload_json,
        }
        entry_hash = compute_entry_hash(prev_hash, canonical_input)

        # Serialize payload_json cleanly via RFC 8785 before storing as JSONB
        payload_json_str = canonical_dumps(entry_input.payload_json).decode("utf-8")

        # 8. Insert immutable ledger row (DB triggers & UNIQUE constraints backstop integrity)
        await session.execute(
            text(
                "INSERT INTO ledger_entries ("
                "  ledger_id, coop_id, seq_no, business_date, entry_type, channel, "
                "  member_id, amount_paisa, reverses_entry_id, maker_user_id, "
                "  checker_user_id, payload_json, prev_hash, entry_hash"
                ") VALUES ("
                "  :ledger_id, :coop_id, :seq_no, :business_date, :entry_type, :channel, "
                "  :member_id, :amount_paisa, :reverses_entry_id, :maker_user_id, "
                "  :checker_user_id, CAST(:payload_json AS jsonb), :prev_hash, :entry_hash"
                ")"
            ),
            {
                "ledger_id": ledger_id,
                "coop_id": entry_input.coop_id,
                "seq_no": next_seq_no,
                "business_date": entry_input.business_date,
                "entry_type": entry_input.entry_type,
                "channel": entry_input.channel,
                "member_id": entry_input.member_id,
                "amount_paisa": entry_input.amount_paisa,
                "reverses_entry_id": entry_input.reverses_entry_id,
                "maker_user_id": entry_input.maker_user_id,
                "checker_user_id": entry_input.checker_user_id,
                "payload_json": payload_json_str,
                "prev_hash": prev_hash,
                "entry_hash": entry_hash,
            },
        )
        # Exiting `async with session.begin():` executes COMMIT and releases the advisory lock.

    appended = AppendedEntry(
        ledger_id=ledger_id,
        coop_id=entry_input.coop_id,
        seq_no=next_seq_no,
        business_date=entry_input.business_date,
        entry_type=entry_input.entry_type,
        channel=entry_input.channel,
        member_id=entry_input.member_id,
        amount_paisa=entry_input.amount_paisa,
        reverses_entry_id=entry_input.reverses_entry_id,
        maker_user_id=entry_input.maker_user_id,
        checker_user_id=entry_input.checker_user_id,
        payload_json=dict(entry_input.payload_json),
        prev_hash=prev_hash,
        entry_hash=entry_hash,
    )

    # 9. Post-Commit Lane B scheduling — strictly primitive str UUIDs, NEVER pass session/ORM!
    tier2_scheduled = False
    if (
        background_tasks is not None
        and tier2_dispatcher is not None
        and entry_input.entry_type not in TIER2_SKIP_ENTRY_TYPES
    ):
        background_tasks.add_task(tier2_dispatcher, str(appended.coop_id), str(appended.ledger_id))
        tier2_scheduled = True

    return AppendResult(
        entry=appended,
        policy_verdict=policy_verdict,
        tier2_scheduled=tier2_scheduled,
    )