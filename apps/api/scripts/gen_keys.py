"""Generate DEMO ONLY Ed25519 keypairs for SahakariShield (Module C / T11).

WARNING: Committed keys in `apps/api/keys/` are strictly for local hackathon
demos and automated tests. Never use committed private keys in production.

Generates:
  - demo_checkpoint_ed25519.pem / .pub.pem      (Daily Merkle anchor signer)
  - demo_niural_issuer_ed25519.pem / .pub.pem   (Mock Niural Payroll proof issuer)

Usage:
    python apps/api/scripts/gen_keys.py
    python apps/api/scripts/gen_keys.py --force
"""

from __future__ import annotations

import argparse
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

DEFAULT_KEYS_DIR = Path(__file__).resolve().parents[1] / "keys"

KEYPAIR_NAMES: tuple[str, ...] = (
    "demo_checkpoint_ed25519",
    "demo_niural_issuer_ed25519",
)


def _write_ed25519_pair(
    output_dir: Path,
    base_name: str,
    *,
    force: bool = False,
) -> tuple[Path, Path, bool]:
    priv_path = output_dir / f"{base_name}.pem"
    pub_path = output_dir / f"{base_name}.pub.pem"

    if not force and priv_path.exists() and pub_path.exists():
        return priv_path, pub_path, False

    private_key = Ed25519PrivateKey.generate()
    public_key = private_key.public_key()

    priv_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    pub_pem = public_key.public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )

    priv_path.write_bytes(priv_pem)
    pub_path.write_bytes(pub_pem)
    return priv_path, pub_path, True


def generate_demo_keys(
    output_dir: Path | None = None,
    *,
    force: bool = False,
) -> dict[str, tuple[Path, Path, bool]]:
    """Create DEMO ONLY Ed25519 keypairs in `output_dir` (idempotent unless force=True)."""
    target_dir = Path(output_dir) if output_dir is not None else DEFAULT_KEYS_DIR
    target_dir.mkdir(parents=True, exist_ok=True)

    results: dict[str, tuple[Path, Path, bool]] = {}
    for name in KEYPAIR_NAMES:
        results[name] = _write_ed25519_pair(target_dir, name, force=force)
    return results


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate DEMO ONLY Ed25519 keypairs for SahakariShield."
    )
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=DEFAULT_KEYS_DIR,
        help="Directory to write PEM files (default: apps/api/keys)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Overwrite existing PEM files if present.",
    )
    args = parser.parse_args()

    print("=== SAHAKARISHIELD DEMO ONLY KEY GENERATOR (DO NOT USE IN PRODUCTION) ===")
    results = generate_demo_keys(args.out_dir, force=args.force)
    for name, (priv_path, pub_path, created) in results.items():
        status = "CREATED" if created else "EXISTS (skipped)"
        print(f"  [{status}] {name}")
        print(f"      private: {priv_path}")
        print(f"      public : {pub_path}")


if __name__ == "__main__":
    main()