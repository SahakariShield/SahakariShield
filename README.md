# SahakariShield

**Non-Custodial Tamper-Evident Audit, Statutory Compliance & Fraud-Intelligence Platform for Nepal's Cooperatives (SACCOS) and Bank-Linked *Aama Samuha***

Built by **Team Fourth Dimension**

---

## Why SahakariShield?

Nepal's 32,325 cooperatives mobilize over **NPR 1.029 trillion** in deposits (~NPR 950B in loans and NPR 143B in share capital), yet more than **NPR 88 billion** in crisis-hit savings remains unreturned. Under the **National Cooperative Regulation Authority (NCRA)** licensing drive (December 2026), **13,096 SACCOS** applied through the FCRS portal while only **5,246** have been licensed—leaving **7,850+** cooperatives under urgent regulatory pressure to modernize compliance and prove ledger integrity.

**SahakariShield** closes this trust gap without ever taking custody of depositor funds:
- **Strictly Non-Custodial:** Never holds cash or pools money; operates purely as a compliance, forensic-audit, and transparency layer over licensed cooperative and commercial bank rails.
- **Zero *Dhukuti* Mechanics:** Fully compliant with Section 14A of Nepal's Banking Offence and Punishment Act, 2064. *Aama Samuha* workspaces support transparent group savings tracking, peer-witnessed micro-loans, and SHA-256 sealed meeting minutes.
- **Deterministic Compliance First:** Hard statutory laws are enforced synchronously in pure Python using **integer `BIGINT` paisa** (`1 NPR = 100 paisa`) and **integer basis points** (`6.00% = 600 bps`)—zero floating-point drift and zero AI guesswork on legal thresholds.

---

## System Architecture (Dual-Lane Modular Monolith)

```text
[Next.js 15 Bilingual Portals (नेपाली / EN)]
  ├── /c/[slug]   White-Label Cooperative Sign-In & Self-Registration
  ├── /manager    EMMA Statutory Gate, Live KPIs, Bank CSV Recon & Exports
  ├── /teller     Maker-Checker Cash Counter (Deposits & Withdrawals Only)
  ├── /auditor    ASC Workbench, React Flow Collusion Graph & Tamper Verifier
  ├── /member     Live Passbook, Pro-Rata Exposure & Offline Receipt Verifier
  ├── /aama       Aama Samuha Roll-Call, Peer Micro-Loans & SHA-256 Minutes
  └── /verify/[h] Public No-Login QR Merkle Receipt Verification
                                    │
                                    ▼
       [FastAPI Gateway: JWT RBAC + Maker-Checker + PostgreSQL 16 RLS]
                  │                                     │
   LANE A (Sync Pre-Commit, Zero AI)     LANE B (Async Post-Commit, Isolated DB)
                  │                                     │
                  ▼                                     ▼
  [Tier-1 EMMA Statutory Policy Gate]    [Tier-2 IsolationForest + Z-Score]
   • NRB NPR 5L Cash Ceiling              [Identity-Overlap Collusion Graph]
   • 15% Single-Obligor Cap (Sec. 125)                  │
   • 6% Interest Spread Cap (Sec. 50(4))                ▼
   • 15% Liquidity Floor (Sec. 73)        [ASC Human-in-the-Loop Workbench]
   • Director Guarantor & Overdraft Bans   • 3-Band Triage (Log / Digest / Queue)
                  │                        • Ed25519 Signed Terminal Verdicts
   HTTP 422 ◄─────┤ PASS                   • Zero Auto-Freezes by AI
   (Deviation     ▼                                     │
    Table)  [Append-Only SHA-256 Chain] ◄───────────────┘ (ASC_VERDICT appended)
            • pg_advisory_xact_lock + RFC 8785 Canonical JSON
            • Daily Ed25519 Merkle Root + RFC 3161 TSA (FreeTSA / Local Fallback)
                  │
     ┌────────────┼──────────────────────────────┐
     ▼            ▼                              ▼
[Bank CSV      [Member Pro-Rata Exposure &     [NCRA Regulatory Exports]
 Reconciler]    Ed25519 Payroll Proof Import]   (Whitepaper PDF, FCRS,
 (±2d Match)                                     COPOMIS, CIC, goAML)
```

---

## Key Capabilities

### 1. Tier-1 EMMA Statutory Policy Gate (Lane A)
Every financial write passes deterministic pre-commit checks backed by versioned PostgreSQL `policy_rules` and returns a structured **Flagged-Fields Deviation Table** (`HTTP 422`) citing the exact Nepali law:
- **Cash Threshold Directive:** Hard-blocks `CASH` transactions above **NPR 5,00,000** (must clear via Bank Transfer or ConnectIPS).
- **Single-Obligor Limit (Cooperatives Act, Sec. 125):** Hard-blocks loans pushing a borrower's exposure above **15% of Primary Capital** (with 10% early-warning logic in the policy registry).
- **Interest Rate Spread Cap (Sec. 50(4)):** Hard-blocks loan spreads exceeding **6.00% (600 bps)**.
- **Statutory Liquidity Floor (Sec. 73):** Blocks outflows that push post-transaction liquid reserves below **15% of total deposits**.
- **Insider & Guarantor Lockouts (Sec. 46 & NCRA Ch. 7):** Blocks Board Directors from acting as loan guarantors, blocks borrower self-guarantees, and includes CEO-household, unsecured cap (`min(5× savings, NPR 3L)`), and Sec. 50(5) anti-evergreening rules.
- **Account Integrity & Maker-Checker:** Enforces row-locked no-overdraft withdrawals (`SELECT ... FOR UPDATE`), unique voucher `reference_no` idempotency (`HTTP 409`), closed-day immutability (`day_end_closed_date`), and strict `checker_user_id != maker_user_id` separation.

### 2. Tamper-Evident Ledger & External Witness
- **Fork-Proof Hash Chain:** Serialized per cooperative using `pg_advisory_xact_lock`, RFC 8785 deterministic canonical JSON, and SHA-256 chaining (`versioned_hash` + legacy compatibility).
- **Daily Merkle Anchoring:** `POST /api/v1/audit/day-end-close` computes the day's binary Merkle root, signs a domain-separated payload with **Ed25519**, and requests an external **RFC 3161** timestamp from FreeTSA (with automatic offline fallback to `LOCAL_DEV_KEY`).
- **End-to-End Tamper Verification:** `GET /api/v1/audit/verify` recomputes every row hash and every anchored Merkle root from scratch—detecting both naive edits and cover-up hash-chain rewrites.
- **Offline Browser Verification:** Depositors verify Merkle inclusion proofs directly inside the browser using the browser's built-in **SHA-256 API**, even with Wi-Fi turned off.

### 3. Bank CSV Reconciliation & Tier-2 Forensic Intelligence (Lane B)
- **Off-Ledger Cash Leak Detection:** `POST /api/v1/recon/upload-csv` parses commercial bank statements into exact integer paisa and matches transfers within ±2 business days. Unmatched bank debits raise `CRITICAL_OFF_LEDGER_CASH_LEAK` alerts straight into the ASC queue.
- **Anomaly & Collusion Detection:** Combines **Isolation Forest** anomaly scoring, **Benford's Law** first-digit screening, and an interactive **React Flow** Collusion Graph uncovering shared phone/household/bank/collateral links and insider guarantor rings.
- **Human-in-the-Loop ASC Verdicts:** Auditors seal digitally signed `CLEARED_WITH_EVIDENCE`, `ESCALATE_BOARD_FREEZE_AND_EGM`, or `CONFIRM_FRAUD_GENERATE_GOAML_STR` decisions directly onto the immutable ledger.

### 4. Bilingual, Accessible Role Portals (नेपाली / English)
- Native **Nepali-first** UI with instant EN toggle, Devanagari numerals (`०–९`), South Asian comma grouping (`NPR 1,00,000.00` / `रु. १,००,०००.००`), and `translate="no"` protection against browser auto-translate DOM drift.
- **1-Click Bilingual Statements & Regulatory Packs:** Downloadable CSV and print/PDF bank-style passbook statements, full cooperative audit dossiers, NCRA Compliance Whitepaper PDF (WeasyPrint), and FCRS / COPOMIS / CIC / goAML filing bundles.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | Next.js 15, React 19, TypeScript, Tailwind CSS, Recharts, React Flow (`@xyflow/react`), Lucide Icons, Browser SHA-256 API |
| **Backend** | FastAPI, Python 3.12, Pydantic v2 (strict integer paisa), SQLAlchemy 2.0 (async), Alembic, PyJWT, Passlib (bcrypt) |
| **Database** | PostgreSQL 16 with Row-Level Security (RLS), `BIGINT` minor-unit currency, JSONB policy rules, append-only triggers |
| **Data Integrity & Signing** | `rfc8785` (JCS), SHA-256 hash chains & Merkle trees, Ed25519 digital signatures, `rfc3161ng` (FreeTSA) |
| **ML & Reporting** | `scikit-learn` (Isolation Forest), `networkx` (Collusion Graph), WeasyPrint (PDF whitepapers) |
| **Infrastructure** | Docker & Docker Compose (3-container stack: `db`, `api`, `web`) |

---

## Quickstart (Docker Compose)

### Prerequisites
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (running)
- Git

### 1. Clone & Start the Full Stack
```bash
git clone https://github.com/SahakariShield/SahakariShield.git
cd SahakariShield
docker compose up -d --build
```
*(After the first build is cached, start the stack anytime in seconds with `docker compose up -d`.)*

### 2. Seed the Deterministic Demo Cooperatives
Populates **Patan Samudayik SACCOS** (200 members, 450 normal loans, 12-loan insider collusion ring, 4 evergreening loans, 50 hash-chained bank deposits, and 1 planted NPR 18.5L unmatched bank debit) plus **Patan Ward-12 Aama Samuha** (25 members):
```bash
docker compose exec api python /app/scripts/seed_patan_saccos.py
```

### 3. Verify Health & Open the Portals
```bash
# Check container health
docker compose ps

# Verify API health
curl http://localhost:8000/health
# Expected: {"status":"ok","service":"sahakari-shield-api"}
```

Open in **Chrome Incognito** (recommended to keep third-party browser extensions and auto-translate off):
- **Patan Samudayik SACCOS Portal:** `http://localhost:3000/c/patan-saccos`
- **Patan Ward-12 Aama Samuha Portal:** `http://localhost:3000/c/patan-aama-12`
- **FastAPI Interactive Docs (Swagger):** `http://localhost:8000/docs`

### 4. Stop Containers (Keeping PostgreSQL Data Intact)
```bash
docker compose down
```
*(Warning: avoid `docker compose down -v` unless you intentionally want to wipe the PostgreSQL volume and re-seed from scratch.)*

---

## Demo Accounts (Local Development)

All seeded demo accounts use password **`123456`** (override via `DEMO_PASSWORD` before sharing) and are also available via the one-click **Quick Demo Switcher** on the sign-in screen.

| Role | Name | Mobile Number | Email | Portal Route |
| :--- | :--- | :--- | :--- | :--- |
| **MANAGER** | Patan SACCOS Manager | `9851098765` | `manager@patansaccos.org.np` | `/manager` |
| **TELLER** | Counter Teller | `9841556677` | `teller@patansaccos.org.np` | `/teller` |
| **ASC_AUDITOR** | Audit Committee Chair | `9851122334` | `auditor@patansaccos.org.np` | `/auditor` |
| **DEPOSITOR** | Sita Tamang (`M0014`) | `9841203040` | `sita.tamang@example.com.np` | `/member` |
| **AAMA_ADMIN** | Aama Samuha Admin | `9841889900` | `admin@patanaama12.org.np` | `/aama` |

*Note:* New accounts created via **Sign Up** save directly to PostgreSQL as `DEPOSITOR` accounts (requires a fresh 10-digit Nepal mobile starting with `98`/`97` and a password of **at least 10 characters**).

---

## Running Tests & Type Checks

```bash
# Backend pytest suite inside the API container
docker compose exec api pytest -q -k "not test_benchmark_b1_single_day_verify_under_2ms"

# Frontend TypeScript check inside the Web container
docker compose exec web npx tsc --noEmit
```

---

## Core API Reference (`/api/v1`)

| Domain | Endpoints |
| :--- | :--- |
| **Auth** | `POST /auth/login`, `POST /auth/register`, `GET /auth/me` |
| **Transactions & Live Ledger** | `GET /transactions/live-state`, `POST /transactions/validate`, `POST /transactions/commit` |
| **Ledger Audit & Demo** | `POST /audit/day-end-close`, `GET /audit/verify`, `GET /verify/{leaf_hash}`, `POST /demo/simulate-dba-tamper`, `POST /demo/reset` |
| **Bank Reconciliation** | `POST /recon/upload-csv` |
| **ASC Auditor Workbench** | `GET /asc/alerts`, `GET /asc/collusion-graph`, `GET /asc/weekly-digest`, `GET /asc/pre-deadline-sweep`, `POST /asc/alerts/{alert_id}/verdict` |
| **Depositor Self-Service** | `GET /member/me/exposure`, `GET /member/me/credit-eligibility`, `POST /member/me/import-niural-proof` |
| **Regulatory Exports** | `GET /exports/whitepaper.pdf`, `GET /exports/{fcrs\|copomis\|cic\|goaml}` |
| **Multi-Tenant Control Plane** | `GET/POST /platform/organizations`, `PUT /platform/organizations/{slug}/settings`, `GET/PUT /platform/settings` |

---

## Repository Structure

```text
SahakariShield/
├── docker-compose.yml                # PostgreSQL 16 + FastAPI + Next.js 15 stack
├── apps/
│   ├── api/
│   │   ├── Dockerfile                # Python 3.12 + WeasyPrint native libs
│   │   ├── alembic/                  # Database migrations (schema, RLS, triggers)
│   │   ├── keys/                     # Local demo Ed25519 keys & pinned FreeTSA cert
│   │   ├── scripts/                  # gen_keys.py & seed_patan_saccos.py
│   │   ├── tests/                    # Hash chain, Merkle, concurrency, policy & API tests
│   │   └── app/
│   │       ├── api/v1/               # Versioned FastAPI routers
│   │       ├── core/                 # Auth/JWT RBAC, async DB, RLS, tenant provisioning
│   │       ├── ledger/               # Canonical JSON, hash chain, Merkle, TSA anchor, recon
│   │       ├── policy/               # Tier-1 statutory engine & NCRA rule modules
│   │       ├── intelligence/         # Tier-2 ML anomaly & collusion graph worker
│   │       ├── asc/                  # Audit committee queue & signed verdict service
│   │       ├── member/               # Pro-rata exposure, credit score & payroll verification
│   │       ├── exports/              # WeasyPrint PDF whitepaper & regulatory packs
│   │       └── models/               # SQLAlchemy 2.0 ORM models
│   └── web/
│       └── src/
│           ├── app/                  # /c/[slug], /manager, /teller, /auditor, /member, /aama, /verify
│           ├── components/           # PortalHeader, DeviationTable, CollusionGraph
│           └── lib/                  # API client, paisa formatter, i18n, fraudEngine, receipt verifier
└── docs/                             # Architecture notes & regulatory references
```

---

## Security & Demo Boundaries

- **Demo Keys & Controls:** Committed Ed25519 keypairs in `apps/api/keys/` and `/api/v1/demo/*` endpoints are strictly for local development (`APP_ENV=development`) and automatically return `404` outside development.
- **External Timestamping Fallback:** If `freetsa.org` is unreachable during an offline demo, daily Merkle anchoring gracefully degrades to `LOCAL_DEV_KEY` and surfaces an explicit warning in `GET /api/v1/audit/verify`.
- **Screening Signals vs. Legal Proof:** Tier-2 Isolation Forest and Collusion Graph risk scores are audit-triage signals routed to human Accounts Supervision Committee members—never automated enforcement decisions.

---

## Team Fourth Dimension

| Member | GitHub | Core Ownership |
| :--- | :--- | :--- |
| **Gautam Adhikari** | `@gautamgg3` | Tamper-Evident Ledger, RFC 8785 Hash Chain, Merkle Trees, RFC 3161 TSA Anchoring & Tamper Verification |
| **Namit Kharel** | `@namit-kharl-ku` | Tier-1 Statutory Compliance Policy Engine, Tier-2 ML Anomaly Detection & Collusion Graph |
| **Omraj Khadka** | `@k34130338-crypto` | Next.js 15 Bilingual Role Portals, Live Dashboards, React Flow / Recharts & Offline Receipt Verifier |
| **Rijwan Miya** | `@hellorijwan2007-tech` | FastAPI Backend, PostgreSQL 16 Multi-Tenant Schema/RLS, Bank Recon, Exports & Integration |
