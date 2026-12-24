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