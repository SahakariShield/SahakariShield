import base64
import hashlib
from uuid import uuid4

import pytest
import rfc8785
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import HTTPException

from app.ledger.service import _verify_signed_verdict


@pytest.fixture
def signed_verdict(monkeypatch):
    private_key = Ed25519PrivateKey.generate()
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode()
    monkeypatch.setenv("ASC_ED25519_PRIVATE_KEY", private_pem)
    coop_id = uuid4()
    user_id = uuid4()
    signed_material = {
        "alert_id": str(uuid4()),
        "coop_id": str(coop_id),
        "verdict": "CLEARED_WITH_EVIDENCE",
        "rationale": "Evidence was independently reviewed.",
        "signed_by": str(user_id),
        "signed_at": "2026-12-25T00:00:00+00:00",
    }
    material = rfc8785.dumps(signed_material)
    payload = {
        **signed_material,
        "signature_algorithm": "Ed25519",
        "signature_b64": base64.b64encode(private_key.sign(material)).decode(),
        "verdict_sha256": hashlib.sha256(material).hexdigest(),
        "maker_user_id": str(user_id),
    }
    return coop_id, payload


def test_signed_verdict_is_verified_before_ledger_append(signed_verdict):
    coop_id, payload = signed_verdict

    _verify_signed_verdict(payload, coop_id)


def test_signed_verdict_rejects_tampered_content(signed_verdict):
    coop_id, payload = signed_verdict
    payload["rationale"] = "Content changed after signing."

    with pytest.raises(HTTPException) as exc:
        _verify_signed_verdict(payload, coop_id)

    assert exc.value.status_code == 422


def test_signed_verdict_rejects_another_tenant(signed_verdict):
    coop_id, payload = signed_verdict

    with pytest.raises(HTTPException) as exc:
        _verify_signed_verdict(payload, uuid4())

    assert exc.value.status_code == 422
