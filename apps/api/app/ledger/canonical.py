"""RFC 8785 (JCS) canonicalizer for SahakariShield ledger entries.

FROZEN after TS-01 passes. Do not modify without full-team approval.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

import rfc8785

MAX_SAFE_INT: int = (1 << 53) - 1  # 9_007_199_254_740_991 (IEEE-754 / JS safe int bound)

CANONICAL_ENTRY_KEYS: tuple[str, ...] = (
    "ledger_id",
    "coop_id",
    "seq_no",
    "business_date",
    "entry_type",
    "channel",
    "member_id",
    "amount_paisa",
    "reverses_entry_id",
    "maker_user_id",
    "checker_user_id",
    "payload_json",
)


def assert_no_floats(value: Any, *, path: str = "$") -> None:
    """Recursively verify a JSON structure has no floats/Decimals and only safe integers.

    Rules:
    - No `float` or `Decimal` anywhere (all money is BIGINT paisa; rates are integer bps).
    - Every `int` (excluding `bool`) must satisfy `abs(v) < 2**53` for RFC 8785 / browser
      WebCrypto interoperability.
    - Dict keys must be `str`.
    """
    if value is None or isinstance(value, (bool, str)):
        return

    if isinstance(value, (float, Decimal)):
        raise TypeError(
            f"Floating-point or Decimal value forbidden at {path}: {value!r}. "
            "Use integer paisa or basis points."
        )

    if isinstance(value, int):
        if abs(value) > MAX_SAFE_INT:
            raise ValueError(
                f"Integer out of safe range (abs(v) < 2**53) at {path}: {value}"
            )
        return

    if isinstance(value, Mapping):
        for k, v in value.items():
            if not isinstance(k, str):
                raise TypeError(
                    f"JSON object keys must be str at {path}, got {type(k).__name__}"
                )
            assert_no_floats(v, path=f"{path}.{k}")
        return

    if isinstance(value, (list, tuple)):
        for idx, item in enumerate(value):
            assert_no_floats(item, path=f"{path}[{idx}]")
        return

    raise TypeError(
        f"Unsupported non-JSON value at {path}: {type(value).__name__} ({value!r})"
    )


def _extract_field(entry: Mapping[str, Any] | Any, key: str) -> Any:
    if isinstance(entry, Mapping):
        if key not in entry:
            raise KeyError(f"Missing required canonical ledger field: {key!r}")
        return entry[key]
    if not hasattr(entry, key):
        raise AttributeError(f"Ledger entry object missing required field: {key!r}")
    return getattr(entry, key)


def _normalize_uuid(value: Any, *, field: str, required: bool) -> str | None:
    if value is None:
        if required:
            raise ValueError(f"Field {field!r} cannot be None")
        return None
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, str):
        # Validate and normalize casing via UUID()
        return str(UUID(value))
    raise TypeError(f"Field {field!r} must be UUID or str, got {type(value).__name__}")


def _normalize_business_date(value: Any) -> str:
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, str):
        # Validates strict ISO YYYY-MM-DD format
        return date.fromisoformat(value).isoformat()
    raise TypeError(
        f"Field 'business_date' must be date or ISO YYYY-MM-DD str, got {type(value).__name__}"
    )


def _require_strict_int(value: Any, *, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise TypeError(f"Field {field!r} must be int (not bool), got {type(value).__name__}")
    if abs(value) > MAX_SAFE_INT:
        raise ValueError(f"Field {field!r} out of safe range (abs(v) < 2**53): {value}")
    return value


def _require_non_empty_str(value: Any, *, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Field {field!r} must be a non-empty string")
    return value


def build_canonical_entry(entry: Mapping[str, Any] | Any) -> dict[str, Any]:
    """Extract and validate the exact 12-key canonical dictionary for a ledger entry.

    Accepts either a dict/Mapping or a SQLAlchemy ORM model / dataclass instance.
    """
    seq_no = _require_strict_int(_extract_field(entry, "seq_no"), field="seq_no")
    if seq_no < 1:
        raise ValueError(f"Field 'seq_no' must be >= 1, got {seq_no}")

    amount_paisa = _require_strict_int(
        _extract_field(entry, "amount_paisa"), field="amount_paisa"
    )

    payload = _extract_field(entry, "payload_json")
    if payload is None:
        payload = {}
    if not isinstance(payload, Mapping):
        raise TypeError(
            f"Field 'payload_json' must be a JSON object (dict), got {type(payload).__name__}"
        )
    payload_dict = dict(payload)

    canonical: dict[str, Any] = {
        "ledger_id": _normalize_uuid(
            _extract_field(entry, "ledger_id"), field="ledger_id", required=True
        ),
        "coop_id": _normalize_uuid(
            _extract_field(entry, "coop_id"), field="coop_id", required=True
        ),
        "seq_no": seq_no,
        "business_date": _normalize_business_date(_extract_field(entry, "business_date")),
        "entry_type": _require_non_empty_str(
            _extract_field(entry, "entry_type"), field="entry_type"
        ),
        "channel": _require_non_empty_str(
            _extract_field(entry, "channel"), field="channel"
        ),
        "member_id": _normalize_uuid(
            _extract_field(entry, "member_id"), field="member_id", required=False
        ),
        "amount_paisa": amount_paisa,
        "reverses_entry_id": _normalize_uuid(
            _extract_field(entry, "reverses_entry_id"),
            field="reverses_entry_id",
            required=False,
        ),
        "maker_user_id": _normalize_uuid(
            _extract_field(entry, "maker_user_id"), field="maker_user_id", required=True
        ),
        "checker_user_id": _normalize_uuid(
            _extract_field(entry, "checker_user_id"),
            field="checker_user_id",
            required=False,
        ),
        "payload_json": payload_dict,
    }

    assert_no_floats(canonical)
    return canonical


def canonical_dumps(obj: Any) -> bytes:
    """Validate and serialize an arbitrary JSON-compatible object using RFC 8785 (JCS)."""
    assert_no_floats(obj)
    return rfc8785.dumps(obj)


def canonicalize_entry(entry: Mapping[str, Any] | Any) -> bytes:
    """Return deterministic RFC 8785 UTF-8 bytes for the 12-key canonical ledger entry."""
    return canonical_dumps(build_canonical_entry(entry))