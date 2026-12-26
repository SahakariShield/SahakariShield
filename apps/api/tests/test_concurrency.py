"""TS-04: Acceptance tests for Module B (signed_effect + concurrency-safe append_entry)."""

from __future__ import annotations

import asyncio
import os
import statistics
import time
from datetime import date
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.ledger.hash_chain import GENESIS_HASH, verify_chain
from app.ledger.service import (
    CooperativeContext,
    DayEndClosedError,
    InvalidLedgerEntryError,
    LedgerEntryInput,
    MakerCheckerViolationError,
    PolicyDeviation,
    PolicyHardBlockError,
    PolicyVerdict,
    append_entry,
    signed_effect,
)


# ---------------------------------------------------------------------------
# Helpers & Fakes for Zero-DB Unit Tests
# ---------------------------------------------------------------------------


class _FakeBackgroundTasks:
    def __init__(self) -> None:
        self.calls: list[tuple[Any, tuple[Any, ...], dict[str, Any]]] = []

    def add_task(self, func: Any, *args: Any, **kwargs: Any) -> None:
        self.calls.append((func, args, kwargs))


class _FakeMappingResult:
    def __init__(self, row: dict[str, Any] | None) -> None:
        self._row = row

    def mappings(self) -> "_FakeMappingResult":
        return self

    def first(self) -> dict[str, Any] | None:
        return self._row


class _FakeAsyncBegin:
    def __init__(self, session: "_FakeAsyncSession") -> None:
        self._session = session

    async def __aenter__(self) -> "_FakeAsyncBegin":
        self._session._in_tx = True
        return self

    async def __aexit__(self, exc_type: Any, _exc: Any, _tb: Any) -> None:
        self._session._in_tx = False
        if exc_type is None:
            self._session.committed = True
        else:
            self._session.rolled_back = True


class _FakeAsyncSession:
    """Minimal AsyncSession double to test Lane A orchestration without Postgres."""

    def __init__(
        self,
        *,
        coop_id: UUID,
        day_end_closed_date: date | None = None,
        head_row: dict[str, Any] | None = None,
    ) -> None:
        self._coop_id = coop_id
        self._closed_date = day_end_closed_date
        self._head_row = head_row
        self._in_tx = False
        self.committed = False
        self.rolled_back = False
        self.executed_sql: list[str] = []
        self.inserted_params: list[dict[str, Any]] = []

    def in_transaction(self) -> bool:
        return self._in_tx

    def begin(self) -> _FakeAsyncBegin:
        return _FakeAsyncBegin(self)

    async def execute(
        self, statement: Any, params: dict[str, Any] | None = None
    ) -> _FakeMappingResult:
        sql = str(statement)
        self.executed_sql.append(sql)

        if "FROM cooperatives" in sql:
            return _FakeMappingResult(
                {
                    "coop_id": self._coop_id,
                    "tenant_type": "SACCOS",
                    "primary_capital_paisa": 50_000_000_00,
                    "day_end_closed_date": self._closed_date,
                }
            )
        if "FROM ledger_entries" in sql:
            return _FakeMappingResult(self._head_row)
        if "INSERT INTO ledger_entries" in sql:
            assert params is not None
            self.inserted_params.append(params)
        return _FakeMappingResult(None)


def _make_input(
    coop_id: UUID | None = None,
    *,
    entry_type: str = "DEPOSIT",
    amount_paisa: int = 100_000_00,
    business_date: date = date(2026, 12, 24),
    reverses_entry_id: UUID | None = None,
    maker_user_id: UUID | None = None,
    checker_user_id: UUID | None = None,
) -> LedgerEntryInput:
    maker = maker_user_id or uuid4()
    checker = checker_user_id if checker_user_id is not None else uuid4()
    return LedgerEntryInput(
        coop_id=coop_id or uuid4(),
        business_date=business_date,
        entry_type=entry_type,
        channel="CASH" if entry_type != "AUDIT_DECISION" else "INTERNAL_JOURNAL",
        amount_paisa=amount_paisa,
        maker_user_id=maker,
        checker_user_id=checker,
        member_id=uuid4(),
        reverses_entry_id=reverses_entry_id,
        payload_json={"receipt": "PATAN-TEST"},
    )


# ---------------------------------------------------------------------------
# Part 1: Pure Unit Tests (Zero DB Required)
# ---------------------------------------------------------------------------


def test_signed_effect_all_entry_types() -> None:
    assert signed_effect({"entry_type": "DEPOSIT", "amount_paisa": 50_000}) == 50_000
    assert signed_effect({"entry_type": "LOAN_REPAYMENT", "amount_paisa": 25_000}) == 25_000
    assert signed_effect({"entry_type": "WITHDRAWAL", "amount_paisa": 10_000}) == -10_000
    assert signed_effect({"entry_type": "LOAN_DISBURSEMENT", "amount_paisa": 200_000}) == -200_000
    assert signed_effect({"entry_type": "CORRECTION", "amount_paisa": -5_000}) == -5_000
    assert signed_effect({"entry_type": "CORRECTION", "amount_paisa": 5_000}) == 5_000
    assert signed_effect({"entry_type": "AUDIT_DECISION", "amount_paisa": 0}) == 0


@pytest.mark.parametrize(
    "bad_entry",
    [
        {"entry_type": "DEPOSIT", "amount_paisa": 100.5},
        {"entry_type": "DEPOSIT", "amount_paisa": True},
        {"entry_type": "DEPOSIT", "amount_paisa": 0},
        {"entry_type": "WITHDRAWAL", "amount_paisa": -500},
        {"entry_type": "AUDIT_DECISION", "amount_paisa": 100},
        {"entry_type": "CORRECTION", "amount_paisa": 0},
        {"entry_type": "DHUKUTI_POT", "amount_paisa": 1000},
    ],
)
def test_signed_effect_rejects_invalid_values(bad_entry: dict[str, Any]) -> None:
    with pytest.raises(InvalidLedgerEntryError):
        signed_effect(bad_entry)


@pytest.mark.asyncio
async def test_maker_checker_self_approval_blocked() -> None:
    same_user = uuid4()
    coop_id = uuid4()
    fake_session = _FakeAsyncSession(coop_id=coop_id)
    entry_in = _make_input(coop_id, maker_user_id=same_user, checker_user_id=same_user)

    with pytest.raises(MakerCheckerViolationError):
        await append_entry(fake_session, entry_in)  # type: ignore[arg-type]

    assert not fake_session.committed
    assert fake_session.inserted_params == []


@pytest.mark.asyncio
async def test_day_end_closed_date_blocks_backdating() -> None:
    coop_id = uuid4()
    fake_session = _FakeAsyncSession(
        coop_id=coop_id,
        day_end_closed_date=date(2026, 12, 23),
    )
    entry_in = _make_input(coop_id, business_date=date(2026, 12, 23))

    with pytest.raises(DayEndClosedError):
        await append_entry(fake_session, entry_in)  # type: ignore[arg-type]

    assert fake_session.rolled_back
    assert fake_session.inserted_params == []


@pytest.mark.asyncio
async def test_policy_hard_block_aborts_before_insert() -> None:
    coop_id = uuid4()
    fake_session = _FakeAsyncSession(coop_id=coop_id)
    bg = _FakeBackgroundTasks()

    async def blocking_policy(
        _s: AsyncSession, _c: CooperativeContext, _e: LedgerEntryInput
    ) -> PolicyVerdict:
        return PolicyVerdict(
            verdict="HARD_BLOCK",
            deviations=(
                PolicyDeviation(
                    rule_code="CASH_CAP_5L",
                    flagged_field="amount_paisa",
                    severity="HARD_BLOCK",
                    actual_value=600_000_00,
                    statutory_limit=500_000_00,
                    legal_citation="Nepal Gazette Jan 15, 2026",
                ),
            ),
        )

    with pytest.raises(PolicyHardBlockError) as exc_info:
        await append_entry(
            fake_session,  # type: ignore[arg-type]
            _make_input(coop_id, amount_paisa=600_000_00),
            policy_evaluator=blocking_policy,
            background_tasks=bg,
            tier2_dispatcher=lambda c, l: None,
        )

    assert exc_info.value.verdict.is_blocked
    assert fake_session.rolled_back
    assert fake_session.inserted_params == []
    assert bg.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("entry_type", "amount", "reverses"),
    [
        ("CORRECTION", -50_000_00, uuid4()),
        ("AUDIT_DECISION", 0, None),
    ],
)
async def test_correction_and_audit_decision_bypass_policy_gate(
    entry_type: str, amount: int, reverses: UUID | None
) -> None:
    coop_id = uuid4()
    fake_session = _FakeAsyncSession(coop_id=coop_id)
    policy_called = False

    async def should_not_run(
        _s: AsyncSession, _c: CooperativeContext, _e: LedgerEntryInput
    ) -> PolicyVerdict:
        nonlocal policy_called
        policy_called = True
        return PolicyVerdict(verdict="HARD_BLOCK")

    result = await append_entry(
        fake_session,  # type: ignore[arg-type]
        _make_input(
            coop_id,
            entry_type=entry_type,
            amount_paisa=amount,
            reverses_entry_id=reverses,
        ),
        policy_evaluator=should_not_run,
    )

    assert policy_called is False
    assert fake_session.committed
    assert result.entry.seq_no == 1
    assert result.entry.prev_hash == GENESIS_HASH


@pytest.mark.asyncio
async def test_tier2_background_task_receives_only_primitive_strings() -> None:
    coop_id = uuid4()
    fake_session = _FakeAsyncSession(coop_id=coop_id)
    bg = _FakeBackgroundTasks()

    def dummy_worker(c_id: str, l_id: str) -> None:
        return None

    result = await append_entry(
        fake_session,  # type: ignore[arg-type]
        _make_input(coop_id),
        background_tasks=bg,
        tier2_dispatcher=dummy_worker,
    )

    assert result.tier2_scheduled is True
    assert len(bg.calls) == 1
    func, args, kwargs = bg.calls[0]
    assert func is dummy_worker
    assert kwargs == {}
    assert len(args) == 2
    assert isinstance(args[0], str) and args[0] == str(coop_id)
    assert isinstance(args[1], str) and args[1] == str(result.entry.ledger_id)


# ---------------------------------------------------------------------------
# Part 2: TS-04 Real PostgreSQL 16 Concurrency & Advisory-Lock Gate
# ---------------------------------------------------------------------------


def _resolve_async_db_url() -> str | None:
    raw = os.getenv("TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
    if not raw:
        return None
    if raw.startswith("postgresql://"):
        return raw.replace("postgresql://", "postgresql+asyncpg://", 1)
    if raw.startswith("postgres://"):
        return raw.replace("postgres://", "postgresql+asyncpg://", 1)
    return raw


async def _ensure_minimal_tables(session: AsyncSession) -> None:
    """Create cooperatives + ledger_entries if running against a blank test DB."""
    await session.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS cooperatives (
                coop_id UUID PRIMARY KEY,
                name TEXT NOT NULL DEFAULT 'Test SACCOS',
                tenant_type TEXT NOT NULL DEFAULT 'SACCOS',
                primary_capital_paisa BIGINT NOT NULL DEFAULT 5000000000,
                day_end_closed_date DATE NULL
            );
            """
        )
    )
    await session.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS ledger_entries (
                ledger_id UUID PRIMARY KEY,
                coop_id UUID NOT NULL REFERENCES cooperatives(coop_id),
                seq_no BIGINT NOT NULL,
                business_date DATE NOT NULL,
                entry_type TEXT NOT NULL,
                channel TEXT NOT NULL,
                member_id UUID NULL,
                amount_paisa BIGINT NOT NULL,
                reverses_entry_id UUID NULL,
                maker_user_id UUID NOT NULL,
                checker_user_id UUID NULL,
                payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
                prev_hash CHAR(64) NOT NULL,
                entry_hash CHAR(64) NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                CONSTRAINT uq_ledger_coop_seq UNIQUE (coop_id, seq_no),
                CONSTRAINT uq_ledger_coop_prev UNIQUE (coop_id, prev_hash),
                CONSTRAINT ck_ledger_maker_checker CHECK (
                    checker_user_id IS NULL OR checker_user_id <> maker_user_id
                )
            );
            """
        )
    )


@pytest.mark.asyncio
async def test_ts04_20_concurrent_commits_contiguous_and_fast() -> None:
    """TS-04 Gate: 20 concurrent writes -> seq_no 1..20, zero forks, valid chain, p95 < 100ms."""
    db_url = _resolve_async_db_url()
    if not db_url:
        pytest.skip("Set DATABASE_URL or TEST_DATABASE_URL to run Postgres TS-04 concurrency gate")

    engine = create_async_engine(db_url, pool_size=25, max_overflow=5)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)

    coop_a = uuid4()
    coop_b = uuid4()

    try:
        # Setup two isolated test cooperatives
        async with session_factory() as setup_sess:
            async with setup_sess.begin():
                await _ensure_minimal_tables(setup_sess)
                for cid, cname in ((coop_a, "Patan Concurrency SACCOS"), (coop_b, "Ward-12 Aama")):
                    await setup_sess.execute(
                        text(
                            "INSERT INTO cooperatives (coop_id, name, tenant_type, primary_capital_paisa) "
                            "VALUES (:cid, :cname, :ttype, :cap) "
                            "ON CONFLICT (coop_id) DO NOTHING"
                        ),
                        {
                            "cid": cid,
                            "cname": cname,
                            "ttype": "SACCOS" if cid == coop_a else "AAMA_SAMUHA",
                            "cap": 50_000_000_00,
                        },
                    )

        # Warm up connection pool once so pool-init jitter doesn't skew latency measurement
        async with session_factory() as warm_sess:
            await warm_sess.execute(text("SELECT 1"))

        latencies_ms: list[float] = []

        async def _commit_one(coop_id: UUID, idx: int) -> int:
            entry_in = _make_input(
                coop_id,
                amount_paisa=(idx + 1) * 10_000_00,
                business_date=date(2026, 12, 24),
            )
            t0 = time.perf_counter()
            async with session_factory() as sess:
                res = await append_entry(sess, entry_in)
            latencies_ms.append((time.perf_counter() - t0) * 1000.0)
            return res.entry.seq_no

        # Fire 20 concurrent writes on coop_a + 5 concurrent writes on coop_b simultaneously
        tasks = [_commit_one(coop_a, i) for i in range(20)] + [
            _commit_one(coop_b, i) for i in range(5)
        ]
        results = await asyncio.gather(*tasks)

        seq_a = sorted(results[:20])
        seq_b = sorted(results[20:])
        assert seq_a == list(range(1, 21)), f"Expected contiguous 1..20, got {seq_a}"
        assert seq_b == list(range(1, 6)), f"Expected contiguous 1..5, got {seq_b}"

        # Verify cryptographic hash chain integrity from DB rows via FROZEN hash_chain.verify_chain
        for cid, expected_len in ((coop_a, 20), (coop_b, 5)):
            async with session_factory() as verify_sess:
                async with verify_sess.begin():
                    await verify_sess.execute(
                        text("SELECT set_config('app.current_tenant_id', :cid, true)"),
                        {"cid": str(cid)},
                    )
                    rows = (
                        await verify_sess.execute(
                            text(
                                "SELECT ledger_id, coop_id, seq_no, business_date, entry_type, "
                                "       channel, member_id, amount_paisa, reverses_entry_id, "
                                "       maker_user_id, checker_user_id, payload_json, "
                                "       prev_hash, entry_hash "
                                "FROM ledger_entries "
                                "WHERE coop_id = :cid "
                                "ORDER BY seq_no ASC"
                            ),
                            {"cid": cid},
                        )
                    ).mappings().all()

            assert len(rows) == expected_len
            ok, failed_seq, reason = verify_chain(rows)
            assert ok is True, f"Chain verification failed at seq={failed_seq}: {reason}"

        # Check p95 latency budget (< 100ms per T05 spec)
        p95_ms = statistics.quantiles(latencies_ms, n=20)[18]
        assert p95_ms < 100.0, f"p95 commit latency {p95_ms:.2f}ms exceeded 100ms budget"

    finally:
        await engine.dispose()