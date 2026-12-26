"""TS-07 (Close Part): Acceptance tests for Module C (gen_keys, Ed25519, TSA fallback, day-end-close)."""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import os
from datetime import date
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.audit import AuditActor, get_audit_actor, get_db_session, router as audit_router
from app.ledger.anchor import (
    DEFAULT_FREETSA_CACERT_PATH,
    PROVIDER_LOCAL_DEV_KEY,
    PROVIDER_RFC3161_TSA,
    AnchorAlreadyClosedError,
    EmptyBusinessDayError,
    TSAResult,
    build_anchor_message,
    close_business_day,
    load_ed25519_private_key,
    load_ed25519_public_key,
    request_tsa_timestamp,
    sign_ed25519,
    sign_niural_attestation,
    verify_ed25519,
    verify_niural_attestation,
)
from app.ledger.merkle import merkle_root


# ---------------------------------------------------------------------------
# Helpers & Session Double (Zero-DB Unit Tests)
# ---------------------------------------------------------------------------


def _load_gen_keys_module() -> Any:
    script_path = Path(__file__).resolve().parents[1] / "scripts" / "gen_keys.py"
    spec = importlib.util.spec_from_file_location("gen_keys", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _fake_hashes(n: int) -> list[str]:
    return [hashlib.sha256(f"anchor-entry-{i}".encode()).hexdigest() for i in range(n)]


class _FakeResult:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    def mappings(self) -> "_FakeResult":
        return self

    def first(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    def all(self) -> list[dict[str, Any]]:
        return list(self._rows)


class _FakeBegin:
    def __init__(self, session: "_FakeAnchorSession") -> None:
        self._session = session

    async def __aenter__(self) -> "_FakeBegin":
        self._session._in_tx = True
        return self

    async def __aexit__(self, exc_type: Any, _exc: Any, _tb: Any) -> None:
        self._session._in_tx = False
        if exc_type is None:
            self._session.committed = True
        else:
            self._session.rolled_back = True


class _FakeAnchorSession:
    def __init__(
        self,
        *,
        coop_id: UUID,
        day_end_closed_date: date | None = None,
        entries: list[dict[str, Any]] | None = None,
    ) -> None:
        self._coop_id = coop_id
        self.day_end_closed_date = day_end_closed_date
        self._entries = entries if entries is not None else []
        self._in_tx = False
        self.committed = False
        self.rolled_back = False
        self.inserted_anchors: list[dict[str, Any]] = []
        self.updated_closed_dates: list[date] = []

    def in_transaction(self) -> bool:
        return self._in_tx

    def begin(self) -> _FakeBegin:
        return _FakeBegin(self)

    async def execute(self, statement: Any, params: dict[str, Any] | None = None) -> _FakeResult:
        sql = str(statement)
        if "FROM cooperatives" in sql:
            return _FakeResult(
                [{"coop_id": self._coop_id, "day_end_closed_date": self.day_end_closed_date}]
            )
        if "FROM ledger_entries" in sql:
            return _FakeResult(self._entries)
        if "INSERT INTO merkle_anchors" in sql:
            assert params is not None
            self.inserted_anchors.append(dict(params))
        if "UPDATE cooperatives" in sql:
            assert params is not None
            self.day_end_closed_date = params["batch_date"]
            self.updated_closed_dates.append(params["batch_date"])
        return _FakeResult([])


# ---------------------------------------------------------------------------
# 1. Key Generation, Ed25519 & Niural Attestation Tests
# ---------------------------------------------------------------------------


def test_gen_keys_idempotent_and_ed25519_roundtrip(tmp_path: Path) -> None:
    gen_keys = _load_gen_keys_module()

    first = gen_keys.generate_demo_keys(tmp_path, force=False)
    assert first["demo_checkpoint_ed25519"][2] is True
    assert first["demo_niural_issuer_ed25519"][2] is True

    priv_path, pub_path, _ = first["demo_checkpoint_ed25519"]
    orig_priv_bytes = priv_path.read_bytes()

    # Second run without --force must NOT overwrite keys
    second = gen_keys.generate_demo_keys(tmp_path, force=False)
    assert second["demo_checkpoint_ed25519"][2] is False
    assert priv_path.read_bytes() == orig_priv_bytes

    priv = load_ed25519_private_key(priv_path)
    pub = load_ed25519_public_key(pub_path)
    msg = b"sahakarishield-ed25519-test"
    sig = sign_ed25519(priv, msg)

    assert len(sig) == 64
    assert verify_ed25519(pub, msg, sig) is True
    assert verify_ed25519(pub, msg + b"!", sig) is False
    assert verify_ed25519(pub, msg, b"short") is False


def test_niural_payroll_attestation_sign_and_verify(tmp_path: Path) -> None:
    gen_keys = _load_gen_keys_module()
    res = gen_keys.generate_demo_keys(tmp_path)
    niural_priv, niural_pub, _ = res["demo_niural_issuer_ed25519"]

    attestation = {
        "issuer": "NIURAL_GLOBAL_PAYROLL",
        "worker_name": "Sita Tamang",
        "monthly_net_paisa": 185_000_00,
        "consecutive_months": 14,
        "issued_date": "2026-12-22",
    }
    sig_b64 = sign_niural_attestation(attestation, private_key_path=niural_priv)

    # Reordered keys must verify identically (RFC 8785 canonicalization)
    reordered = {k: attestation[k] for k in reversed(list(attestation.keys()))}
    assert verify_niural_attestation(reordered, sig_b64, public_key_path=niural_pub) is True

    # Tampered salary must fail verification
    tampered = dict(attestation)
    tampered["monthly_net_paisa"] = 985_000_00
    assert verify_niural_attestation(tampered, sig_b64, public_key_path=niural_pub) is False


def test_build_anchor_message_deterministic() -> None:
    cid = uuid4()
    root = _fake_hashes(1)[0]
    m1 = build_anchor_message(
        coop_id=cid,
        batch_date=date(2026, 12, 22),
        from_seq=1,
        to_seq=15,
        entry_count=15,
        merkle_root_hex=root,
    )
    m2 = build_anchor_message(
        coop_id=str(cid),
        batch_date="2026-12-22",
        from_seq=1,
        to_seq=15,
        entry_count=15,
        merkle_root_hex=root,
    )
    assert m1 == m2


# ---------------------------------------------------------------------------
# 2. Day-End Close Service Tests (Online TSA + Offline Fallback + Guards)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_close_business_day_online_tsa_success(tmp_path: Path) -> None:
    gen_keys = _load_gen_keys_module()
    priv_path, pub_path, _ = gen_keys.generate_demo_keys(tmp_path)["demo_checkpoint_ed25519"]

    coop_id = uuid4()
    manager_id = uuid4()
    hashes = _fake_hashes(5)
    entries = [{"seq_no": i + 1, "entry_hash": h} for i, h in enumerate(hashes)]
    session = _FakeAnchorSession(coop_id=coop_id, entries=entries)

    fake_der = b"\x30\x82\x01\x00FAKE_FREETSA_DER_TOKEN"

    def mock_online_tsa(_msg: bytes) -> TSAResult:
        return TSAResult(
            provider=PROVIDER_RFC3161_TSA,
            tsa_token_der=fake_der,
            tsa_url="https://freetsa.org/tsr",
        )

    result = await close_business_day(
        session,  # type: ignore[arg-type]
        coop_id,
        date(2026, 12, 22),
        closed_by_user_id=manager_id,
        private_key_path=priv_path,
        tsa_client=mock_online_tsa,
    )

    assert session.committed is True
    assert result.anchor_provider == PROVIDER_RFC3161_TSA
    assert result.merkle_root_hex == merkle_root(hashes)
    assert result.from_seq == 1 and result.to_seq == 5 and result.entry_count == 5
    assert result.tsa_token_b64 == base64.b64encode(fake_der).decode("ascii")
    assert result.tsa_fallback_reason is None
    assert session.updated_closed_dates == [date(2026, 12, 22)]

    # Verify stored Ed25519 signature against the canonical anchor message
    expected_msg = build_anchor_message(
        coop_id=coop_id,
        batch_date=date(2026, 12, 22),
        from_seq=1,
        to_seq=5,
        entry_count=5,
        merkle_root_hex=result.merkle_root_hex,
    )
    pub = load_ed25519_public_key(pub_path)
    assert verify_ed25519(pub, expected_msg, base64.b64decode(result.ed25519_sig_b64)) is True


@pytest.mark.asyncio
async def test_close_business_day_tsa_outage_falls_back_to_local_dev_key(tmp_path: Path) -> None:
    gen_keys = _load_gen_keys_module()
    priv_path, _, _ = gen_keys.generate_demo_keys(tmp_path)["demo_checkpoint_ed25519"]

    coop_id = uuid4()
    hashes = _fake_hashes(3)
    entries = [{"seq_no": i + 10, "entry_hash": h} for i, h in enumerate(hashes)]
    session = _FakeAnchorSession(coop_id=coop_id, entries=entries)

    def broken_tsa(_msg: bytes) -> TSAResult:
        raise TimeoutError("FreeTSA timed out after 5.0s")

    result = await close_business_day(
        session,  # type: ignore[arg-type]
        coop_id,
        date(2026, 12, 23),
        private_key_path=priv_path,
        tsa_client=broken_tsa,
    )

    assert session.committed is True
    assert result.anchor_provider == PROVIDER_LOCAL_DEV_KEY
    assert result.tsa_token_b64 is None
    assert result.tsa_fallback_reason is not None and "TimeoutError" in result.tsa_fallback_reason
    assert len(session.inserted_anchors) == 1
    assert session.inserted_anchors[0]["anchor_provider"] == PROVIDER_LOCAL_DEV_KEY


@pytest.mark.asyncio
async def test_close_business_day_rejects_already_closed_and_empty_days(tmp_path: Path) -> None:
    gen_keys = _load_gen_keys_module()
    priv_path, _, _ = gen_keys.generate_demo_keys(tmp_path)["demo_checkpoint_ed25519"]

    coop_id = uuid4()

    # Already closed date -> 409 AnchorAlreadyClosedError
    closed_sess = _FakeAnchorSession(
        coop_id=coop_id,
        day_end_closed_date=date(2026, 12, 22),
        entries=[{"seq_no": 1, "entry_hash": _fake_hashes(1)[0]}],
    )
    with pytest.raises(AnchorAlreadyClosedError):
        await close_business_day(
            closed_sess,  # type: ignore[arg-type]
            coop_id,
            date(2026, 12, 22),
            private_key_path=priv_path,
            allow_external_tsa=False,
        )
    assert closed_sess.rolled_back is True

    # Empty business day -> 422 EmptyBusinessDayError
    empty_sess = _FakeAnchorSession(coop_id=coop_id, entries=[])
    with pytest.raises(EmptyBusinessDayError):
        await close_business_day(
            empty_sess,  # type: ignore[arg-type]
            coop_id,
            date(2026, 12, 24),
            private_key_path=priv_path,
            allow_external_tsa=False,
        )
    assert empty_sess.rolled_back is True


# ---------------------------------------------------------------------------
# 3. FastAPI Endpoint Contract Tests (POST /api/v1/audit/day-end-close)
# ---------------------------------------------------------------------------


def test_day_end_close_api_route_rbac_and_status_codes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gen_keys = _load_gen_keys_module()
    priv_path, _, _ = gen_keys.generate_demo_keys(tmp_path)["demo_checkpoint_ed25519"]
    monkeypatch.setenv("SAHAKARI_CHECKPOINT_PRIVKEY_PATH", str(priv_path))

    coop_id = uuid4()
    user_id = uuid4()
    fake_session = _FakeAnchorSession(
        coop_id=coop_id,
        entries=[{"seq_no": 1, "entry_hash": _fake_hashes(1)[0]}],
    )
    current_role = {"role": "DEPOSITOR"}

    app = FastAPI()
    app.include_router(audit_router)

    async def _override_db() -> Any:
        yield fake_session

    async def _override_actor() -> AuditActor:
        return AuditActor(user_id=user_id, coop_id=coop_id, role=current_role["role"])

    app.dependency_overrides[get_db_session] = _override_db
    app.dependency_overrides[get_audit_actor] = _override_actor
    client = TestClient(app)

    # 1. DEPOSITOR -> 403 Forbidden
    resp_forbidden = client.post(
        "/api/v1/audit/day-end-close",
        json={"batch_date": "2026-12-22", "allow_external_tsa": False},
    )
    assert resp_forbidden.status_code == 403

    # 2. MANAGER -> 201 Created
    current_role["role"] = "MANAGER"
    resp_ok = client.post(
        "/api/v1/audit/day-end-close",
        json={"batch_date": "2026-12-22", "allow_external_tsa": False},
    )
    assert resp_ok.status_code == 201
    body = resp_ok.json()
    assert body["anchor_provider"] == PROVIDER_LOCAL_DEV_KEY
    assert body["entry_count"] == 1
    assert len(body["merkle_root_hex"]) == 64

    # 3. Re-closing the same date -> 409 Conflict
    resp_dup = client.post(
        "/api/v1/audit/day-end-close",
        json={"batch_date": "2026-12-22", "allow_external_tsa": False},
    )
    assert resp_dup.status_code == 409


# ---------------------------------------------------------------------------
# 4. Optional Live FreeTSA Online Smoke Test (Gated by RUN_ONLINE_TSA_TEST=1)
# ---------------------------------------------------------------------------


def test_live_freetsa_rfc3161_timestamp_when_enabled() -> None:
    if os.getenv("RUN_ONLINE_TSA_TEST") != "1":
        pytest.skip("Set RUN_ONLINE_TSA_TEST=1 to run live FreeTSA RFC 3161 network smoke test")
    if not DEFAULT_FREETSA_CACERT_PATH.exists():
        pytest.skip(f"Download FreeTSA CA cert to {DEFAULT_FREETSA_CACERT_PATH} first")

    msg = build_anchor_message(
        coop_id=uuid4(),
        batch_date=date(2026, 12, 22),
        from_seq=1,
        to_seq=10,
        entry_count=10,
        merkle_root_hex=_fake_hashes(1)[0],
    )
    res = request_tsa_timestamp(msg, timeout_s=5.0, allow_external_tsa=True)
    assert res.provider == PROVIDER_RFC3161_TSA, f"FreeTSA fell back: {res.fallback_reason}"
    assert res.tsa_token_der is not None and len(res.tsa_token_der) > 100