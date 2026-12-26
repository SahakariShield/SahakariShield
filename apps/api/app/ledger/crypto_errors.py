class LedgerError(Exception):
    """Base error for the cryptographic ledger subsystem."""


class CooperativeNotFoundError(LedgerError):
    """Raised when a cooperative cannot be resolved in the ledger store."""
