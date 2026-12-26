# SahakariShield Backend

Backend implementation for SahakariShield: a multi-organization cooperative compliance and audit service for Nepal's SACCOS and Aama Samuha organizations.

This document describes the backend as implemented in the `feat/backend-db-integration` branch. It is an implementation guide, not a claim of regulatory certification or production readiness.

## 1. Backend responsibilities

The API provides:

- Phone-first authentication with JWT bearer tokens and role-based authorization.
- Organization provisioning with a dedicated PostgreSQL database for each organization.
- A separate control-plane database for organization registration and platform-wide settings.
- Tenant-scoped database sessions with PostgreSQL Row-Level Security (RLS).
- Deterministic transaction validation before ledger writes.
- Integer-paisa accounting (`NPR 1 = 100 paisa`); monetary amounts are represented as integers, not floating-point values.
- Hash-chained ledger entries and append-only database protections.
- Daily Merkle anchors, ledger verification, and receipt inclusion proofs.
- Member capital exposure, credit eligibility indicators, and signed payroll-proof verification.
- Bank statement CSV reconciliation, ASC alerts, collusion graph analysis, and signed auditor verdicts.
- PDF and draft regulatory export endpoints.

The backend does not custody or transfer funds. It records and checks cooperative data supplied by authorized systems and users.

## 2. Maker?checker transaction workflow

Ordinary ledger writes use a persisted two-step approval workflow:

1. `POST /api/v1/transactions/drafts` validates and stores a `PENDING` draft. The maker ID is taken from the authenticated JWT-backed user record; the request body cannot choose it.
2. `GET /api/v1/transactions/drafts` lists pending drafts created by other users in the same cooperative (manager and AAMA admin roles only).
3. `POST /api/v1/transactions/drafts/{draft_id}/approve` locks the draft, verifies the checker differs from the maker, revalidates policy, appends the ledger entry, and marks the draft `COMMITTED` in one database transaction.
4. `POST /api/v1/transactions/drafts/{draft_id}/reject` records a rejection by a different manager.

Direct ordinary writes through `POST /api/v1/transactions/commit` are disabled. ASC verdicts continue through their separate signed verdict endpoint. A pending draft is not a receipt and does not affect balances until approved.


## 3. Technology

| Concern | Implementation |
| --- | --- |
| Runtime | Python 3.12 |
| HTTP API | FastAPI + Uvicorn |
| Database | PostgreSQL 16 in the local Docker Compose stack |
| ORM / async driver | SQLAlchemy async + asyncpg |
| Schema migrations | Alembic |
| Validation | Pydantic |
| Authentication | JWT bearer tokens; password hashing via Passlib |
| Ledger integrity | SHA-256 chain, RFC 8785 canonical JSON |
| Daily integrity proof | Merkle tree; optional Ed25519 signature |
| Analytics | NetworkX and scikit-learn dependencies |
| PDF output | WeasyPrint |

## 4. Repository layout

```text
apps/api/
â”œâ”€â”€ app/
â”‚   â”œâ”€â”€ api/v1/       # FastAPI routers
â”‚   â”œâ”€â”€ asc/          # Alerts, graph, digest and signed verdict services
â”‚   â”œâ”€â”€ core/         # Auth, DB sessions, RLS and tenant provisioning
â”‚   â”œâ”€â”€ exports/      # Regulatory pack and PDF generation
â”‚   â”œâ”€â”€ ledger/       # Hash chain, Merkle proofs and bank reconciliation
â”‚   â”œâ”€â”€ member/       # Exposure, credit and payroll-proof services
â”‚   â”œâ”€â”€ models/       # SQLAlchemy models
â”‚   â””â”€â”€ policy/       # Deterministic transaction policy engine
â”œâ”€â”€ alembic/
â”‚   â””â”€â”€ versions/     # Database schema revisions
â”œâ”€â”€ scripts/          # Demo seed and sample bank CSV
â”œâ”€â”€ tests/            # API, ledger, policy and signature tests
â”œâ”€â”€ Dockerfile
â””â”€â”€ pyproject.toml
```

## 5. Database architecture

### Control plane

The control-plane database is named `sahakarishield_core`. It contains:

- `organizations`: organization UUID, slug, display name, tenant type, database name, lifecycle status and non-secret settings.
- `platform_settings`: platform-wide JSON settings.

It stores database names and organization metadata, not tenant passwords or connection secrets.

### Organization databases

Each provisioned organization receives its own PostgreSQL database named:

```text
ss_org_<organization UUID without hyphens>
```

The provisioning workflow:

1. Validates the organization slug and tenant type.
2. Checks that the slug is not already registered.
3. Creates a new PostgreSQL database.
4. Applies the tenant Alembic schema.
5. Creates the cooperative record in that database.
6. Registers the organization as active in the control plane.

This is logical database isolation on one PostgreSQL server/cluster. It is not physical server isolation.

### Request routing and RLS

Organization-scoped requests should include:

```http
X-Organization-ID: <registered slug or organization UUID>
Authorization: Bearer <access token>
```

The API resolves the active organization, opens a session against its database, and sets the transaction-local `app.current_tenant_id` context used by RLS policies. The cooperative in the JWT must correspond to the selected tenant.

A shared-database fallback is available only when `APP_ENV=development` and the organization header is omitted. Do not enable that fallback in production.

See [DATABASE_PER_ORGANIZATION.md](../../docs/DATABASE_PER_ORGANIZATION.md) for the control-plane and tenant lifecycle details.

## 6. Local setup

### Prerequisites

- Docker Desktop with the WSL 2 backend.
- Windows virtualization / WSL 2 enabled where running on Windows.
- Python 3.12 if running tests outside Docker.

### Start the stack

From the repository root:

```powershell
docker compose up --build -d
docker compose ps
docker compose logs -f api
```

The API container runs the Alembic upgrade before starting Uvicorn. PostgreSQL data is stored in the named `postgres_data` volume.

Health endpoint:

```text
GET http://localhost:8000/health
```

Interactive API documentation (when the API is running):

```text
http://localhost:8000/docs
```

After changing Python source or the Dockerfile, rebuild the API image:

```powershell
docker compose up -d --build --force-recreate --no-deps api
```

This command recreates only the API service. It does not delete the PostgreSQL volume.

### Run tests locally

```powershell
cd apps/api
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
pytest -q
ruff check --select F401,F821 app alembic scripts tests
python -m compileall -q app alembic scripts tests
```

## 6. Configuration

The local Compose file provides development defaults. Replace all development credentials and keys before any shared, staging, or production deployment.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Default/shared application database connection |
| `CORE_DATABASE_URL` | Control-plane database connection |
| `TENANT_DATABASE_URL` | Base URL used to construct organization database URLs |
| `POSTGRES_ADMIN_URL` | Privileged connection used for database creation and grants |
| `MIGRATION_DATABASE_URL` | Migration administrator connection configured by Compose |
| `PLATFORM_ADMIN_API_KEY` | Protects platform organization and settings endpoints |
| `JWT_SECRET_KEY` | JWT signing secret; must be set outside development |
| `APP_ENV` | Environment mode; use a non-development value in production |
| `ASC_ED25519_PRIVATE_KEY` | PEM Ed25519 key used to sign auditor verdicts |
| `LEDGER_ED25519_PRIVATE_KEY` | Optional PEM Ed25519 key for daily Merkle anchors |
| `NIURAL_ED25519_PUBLIC_KEY` | PEM Ed25519 public key for verifying payroll proofs |
| `CORS_ORIGINS` | Comma-separated allowed frontend origins |

Never commit real `.env` files, database passwords, JWT secrets, private keys, or API keys. Use a secret manager in deployed environments. The values in `docker-compose.yml` are development-only examples and are not suitable for deployment.

### Password and URL handling

When deriving a new SQLAlchemy database URL from an existing URL, preserve its password using SQLAlchemy's URL rendering with `hide_password=False`. Calling `str(url)` masks the password as `***` and must not be used to construct a connection string.

## 7. API surface

All routes use the `/api/v1` prefix. The table below lists the main implemented routes; the generated OpenAPI document at `/docs` is the runtime source of truth.

| Area | Method and route | Access |
| --- | --- | --- |
| Authentication | `POST /auth/register` | Public; self-registration only creates DEPOSITOR |
| Authentication | `POST /auth/login` | Public |
| Authentication | `GET /auth/me` | Authenticated |
| Transactions | `POST /transactions/validate` | TELLER, MANAGER, AAMA_ADMIN |
| Transactions | `POST /transactions/commit` | TELLER, MANAGER, AAMA_ADMIN; additional commit restrictions apply |
| Member | `GET /member/me/exposure` | DEPOSITOR, MANAGER, AAMA_ADMIN |
| Member | `GET /member/me/credit-eligibility` | DEPOSITOR, MANAGER, AAMA_ADMIN |
| Member | `POST /member/me/import-niural-proof` | DEPOSITOR, MANAGER, AAMA_ADMIN |
| Reconciliation | `POST /recon/upload-csv` | MANAGER |
| ASC | `GET /asc/alerts` | ASC_AUDITOR, AAMA_ADMIN |
| ASC | `GET /asc/collusion-graph` | ASC_AUDITOR, AAMA_ADMIN |
| ASC | `GET /asc/weekly-digest` | ASC_AUDITOR, AAMA_ADMIN |
| ASC | `GET /asc/pre-deadline-sweep` | ASC_AUDITOR, AAMA_ADMIN |
| ASC | `POST /asc/alerts/{alert_id}/verdict` | ASC_AUDITOR, AAMA_ADMIN |
| Ledger audit | `POST /audit/day-end-close` | MANAGER |
| Ledger audit | `GET /audit/verify` | ASC_AUDITOR, AAMA_ADMIN |
| Receipt proof | `GET /verify/{leaf_hash}` | Tenant-scoped request |
| Demo controls | `POST /demo/simulate-dba-tamper`, `POST /demo/reset` | MANAGER, AAMA_ADMIN; development only |
| Exports | `GET /exports/whitepaper.pdf` | MANAGER |
| Exports | `GET /exports/{portal}` | MANAGER; supported portals: fcrs, copomis, cic, goaml |
| Platform | `POST /platform/organizations` | `X-Platform-Admin-Key` |
| Platform | `GET /platform/organizations` | `X-Platform-Admin-Key` |
| Platform settings | `GET /platform/settings`, `PUT /platform/settings/{setting_key}` | `X-Platform-Admin-Key` |
| Organization settings | `PUT /platform/organizations/{slug}/settings` | `X-Platform-Admin-Key` |

### Authentication

Login accepts a cooperative UUID and either a Nepal mobile phone number or a legacy email address, plus a password. Successful login returns a JWT access token. Send it as a bearer token on protected routes.

Public registration is restricted to the `DEPOSITOR` role. Privileged accounts must be provisioned through an authorized administrative process; clients cannot self-register as staff.

### Transaction validation

The policy engine applies deterministic checks before commit. It includes checks for member eligibility, duplicate voucher references, withdrawal balance, transaction cash limits, guarantor restrictions, obligor exposure, interest spread and cooperative liquidity. Violations are returned as HTTP 422 with `error` and `flagged_fields`; duplicate voucher references return HTTP 409.

Use integer paisa in request payloads. Never send rupee amounts as floating-point values.

### Ledger and daily verification

Ledger entries are chained using canonical JSON and SHA-256. Database triggers reject ledger UPDATE and DELETE operations; corrections should be represented by a new compensating entry. Daily close creates a Merkle anchor for that business date. An optional Ed25519 private key signs the root. The receipt endpoint returns an inclusion proof for an anchored entry.

The local demo tamper endpoint changes an in-memory simulation flag only. It does not mutate or corrupt ledger rows.

## 8. Integrations and proof contracts

### Niural payroll proof

The payroll import endpoint expects a signed proof envelope. The verifier checks the Ed25519 signature against `NIURAL_ED25519_PUBLIC_KEY`, validates the canonical proof fields, and protects against replay of proof IDs per tenant.

The proof contract includes issuer, proof ID, member ID, period start/end, gross income in paisa, issue time and signature. Confirm this contract with the integration owner before production use. Do not treat unsigned JSON as proof.

### Bank reconciliation

The CSV endpoint accepts bank statement rows, parses and reconciles them against ledger entries, and records unmatched items for review. Uploads are limited to CSV files up to 10 MB. The exact column contract is defined in `app/ledger/recon.py` and the sample file in `scripts/sample_bank_statement.csv`.

### Regulatory exports

The FCRS, COPOMIS, CIC and GOAML outputs are draft adapters. Validate current regulator schemas, field mappings, signing requirements and submission procedures before relying on them for statutory filings.

## 9. Migrations and database safety

Migrations are under `alembic/versions` and are applied in revision order. Do not manually edit the production database schema to bypass Alembic.

Useful commands from the repository root:

```powershell
docker compose exec api alembic -c /app/alembic.ini current
docker compose exec api alembic -c /app/alembic.ini history
docker compose exec api alembic -c /app/alembic.ini upgrade head
```

For local development, stop services without deleting data:

```powershell
docker compose down
```

**Warning:** `docker compose down -v` deletes the named PostgreSQL volume and all local database data. Use it only when intentionally resetting the development database.

## 10. Current implementation boundaries

- Organization databases are separate logical databases on one PostgreSQL cluster; separate physical infrastructure and per-tenant secret rotation are deployment concerns.
- Tenant provisioning currently performs database creation and migration synchronously in the API process. Production should move this to a durable background worker with retries, audit events, idempotency and cleanup for failed provisioning.
- External RFC 3161 timestamp publication is not currently wired into the API. Merkle roots and optional Ed25519 signatures are local integrity mechanisms, not an independent timestamp authority.
- ASC endpoints expose alert, graph, digest and pre-deadline review services. A production scheduler, outbound notification worker and a read-only AI/MCP assistant are not included in this API implementation.
- The frontend is a separate integration target under `apps/web`; this backend README does not imply that a complete frontend is deployed.
- Seed data is synthetic and for local demonstration only.
- Regulatory adapters and integration proof contracts require external validation before production use.

## 11. Verification status

The backend test suite has been run locally on this branch with:

- `44 passed` in pytest.
- Ruff critical checks (`F401`, `F821`) passing.
- Python `compileall` passing.

These checks validate the local Python test suite and static checks. They do not replace a successful Docker startup, database migration, end-to-end API test, security review, backup/restore test, or regulator acceptance test. Verify the running services and current Alembic revision in the target environment before using the system.

**Current local Docker status:** the latest API image build completed successfully, including dependency installation; the earlier `tzdata` hash mismatch did not recur. The PostgreSQL container is healthy, but the existing API container still restarts because PostgreSQL rejects the configured `sahakari_admin` password. The persistent database volume has not been reset. The database is currently at Alembic revision `0003_statutory_gate`; the new `0004` and `0005` migrations have been validated in offline SQL generation but are not yet applied to the live database. `/health` is therefore not yet available. Do not treat the deployment as operational until the local role password is reconciled, migrations are applied, the API starts, and `/health` succeeds.

---

For the overall product concept, team information and frontend handoff, see the repository-level [README](../../README.md).

## Integration from feature branches

The backend branch incorporates the ledger-crypto and compliance-ML feature work without replacing the existing tenant-aware financial write path.

- **Versioned ledger hashing:** existing rows are tagged `legacy-v1` by migration `0005_versioned_ledger_hash`; new rows use `v2-expanded`, a domain-separated SHA-256 hash over the full expanded financial material. Historical hashes are not rewritten. The audit verifier dispatches by `hash_version`.
- **Day-end anchoring:** `/audit/day-end-close` now uses the Ed25519 + RFC 3161 service while persisting to the repository's actual `merkle_anchors` schema. It uses the same Merkle algorithm as the existing receipt-proof endpoint. Financial appends and day-end sealing share a PostgreSQL advisory transaction lock.
- **Cryptographic safeguards:** production day-end requires explicitly configured checkpoint private/public key paths and a verified external RFC 3161 timestamp. The bundled keys are demo-only; local fallback is accepted only outside production.
- **Tier-2 intelligence:** the auditor collusion-graph endpoint uses the graph builder against the active tenant session. Loan disbursement/repayment commits enqueue the isolation-forest and collusion scan after the financial transaction commits. The worker resolves the tenant database through the control-plane organization registry in production; a shared-database fallback is permitted only in development for legacy seed data.
- **Feature-branch crypto primitives:** the imported RFC 8785 canonical 12-field contract and its `merkle_v1.py` proof implementation remain isolated compatibility/test primitives. The production ledger uses the expanded v2 contract and existing receipt Merkle format; do not substitute the feature-branch 12-field hash format for financial writes.
- **Policy registry:** the new deterministic policy rule registry and rule tests are present. The existing database-backed statutory gate remains the enforced transaction path until a fully populated tenant snapshot adapter is validated against live cooperative data; this avoids silently applying incomplete member/loan snapshots.

The source Alembic configuration (`alembic.ini` and `alembic/env.py`) is now versioned with the repository, and tenant provisioning explicitly preserves its per-tenant admin database URL instead of inheriting the process-wide migration URL.

The frontend branch's `apiFetch` currently does not send `X-Organization-ID`. Production API requests must send the cooperative slug (or organization UUID) in that header; login and registration calls must pass the selected cooperative identifier explicitly. Until that frontend change is integrated, multi-tenant routing from the frontend is incomplete.
