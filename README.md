<div align="center">

# SahakariShield
### **Cooperative compliance you can prove, not trust.**

*Tamper-evident audit ledgers, deterministic regulatory guardrails, human-signed anomaly oversight, and one-click transparency for Nepal's SACCOS.*

</div>

---

## 🚨 The Problem: Trust Broke in Three Places

Nepal's cooperative sector is facing a historic crisis of confidence. According to the **Economic Survey 2026** and **NCRA** data, **80,087 depositors** across 20 collapsed cooperatives have claimed **NPR 47.6 Billion**, with only **3,688 refunded**. Meanwhile, **7,850 of 13,096 SACCOS** remain unlicensed ahead of the **December 28 deposit regularisation deadline**.

Across failed cooperatives, trust breaks in three recurring places:

1. **Books Rewritten:** Audit logs are forged and historical database rows are altered after the fact, and nobody outside can tell.
2. **Rules Checked Late:** Split loans and nominee rings dodge the **15% single-obligor legal cap** and are only discovered years later during liquidation.
3. **Bank Cash Unseen:** Funds leave the cooperative's bank account and never reach the internal ledger.

---

## 🧭 Design Philosophy: *"Be Right, to the Paisa"*

Financial compliance cannot rely on probabilistic AI guesses. SahakariShield is built on five principles:

* **Non-Custodial:** We never hold user funds. We are a verifiable compliance, audit and transparency layer alongside licensed banking rails. There is no cryptocurrency or public-blockchain dependency.
* **Integer-Paisa Arithmetic (`BIGINT`):** Every rupee is stored and computed in integer paisa (`NPR 1 = 100 paisa`). Pro-rata splits use the largest-remainder (Hamilton) method, so the parts always sum to the exact paisa. **The LLM never performs arithmetic.**
* **Deterministic Law vs. Probabilistic Watch:** Hard statutory limits are enforced synchronously in code (**zero AI**). Machine learning and graph analysis run asynchronously to surface evasion patterns.
* **Human-in-the-Loop Governance:** SahakariShield **never auto-freezes funds**. Human auditors and the Audit Committee review and cryptographically sign every high-risk verdict.
* **Catch It Before It Runs:** Problems are stopped at the point of entry and listed before a filing deadline, not discovered after a collapse.

---

## 🏗️ System Architecture: Two Lanes + External Proof

```text
                       ┌─────────────────────────────────────────────┐
                       │         SAHAKARISHIELD CORE ENGINE          │
                       └──────────────────────┬──────────────────────┘
                                              │
            ┌─────────────────────────────────┴─────────────────────────────────┐
            ▼                                                                   ▼
┌───────────────────────────────────────┐         ┌───────────────────────────────────────────┐
│      LANE A: THE LAW                  │         │    LANE B: THE WATCH (Async / Human)      │
│      [ZERO AI • DETERMINISTIC]        │         │    [GRAPH • ML • AI AUDIT ASSISTANT]      │
├───────────────────────────────────────┤         ├───────────────────────────────────────────┤
│ • Pre-commit statutory gate           │         │ • Collusion & split-loan ring graph       │
│ • 15% single-obligor cap              │         │ • Off-ledger bank statement reconciliation│
│ • Director-guarantor ban              │         │ • Explainable anomaly scoring             │
│ • Blocks invalid writes BEFORE commit │         │ • AI Audit Assistant & Pre-Deadline Sweep │
│ • Every block cites the exact Act     │         │ • Audit Committee signs every verdict     │
└───────────────────┬───────────────────┘         └─────────────────────┬─────────────────────┘
                    │                                                   │
                    ▼                                                   ▼
┌───────────────────────────────────────┐         ┌───────────────────────────────────────────┐
│      TAMPER-EVIDENT AUDIT LEDGER      │         │      ONE-CLICK OUTPUTS & TRANSPARENCY     │
├───────────────────────────────────────┤         ├───────────────────────────────────────────┤
│ • Append-only SHA-256 hash chain      │         │ • Draft Regulatory Pack (NRB / NCRA)      │
│ • Daily Merkle Root computation       │         │ • Member Capital & Utilization Portal     │
│ • External RFC 3161 Timestamp (.tsr)  │         │ • Verified-Transparent Public Badge       │
└───────────────────────────────────────┘         └───────────────────────────────────────────┘
```

### How the pieces work

1. **The ledger:** Every deposit or loan is a database row that contains the SHA-256 fingerprint of the row before it. Changing one old row breaks every fingerprint after it. The database rejects `UPDATE` and `DELETE` on ledger tables, so mistakes are fixed by appending a correction entry.
2. **The daily seal:** At day end, the day's fingerprints are combined into a Merkle root, signed, and sent to an external RFC 3161 timestamp authority (FreeTSA). A previously obtained timestamp token is kept as an offline fallback so the integrity demo still runs without internet.
3. **The law gate (Lane A):** A plain function checks every transaction before it is saved. It compares the transaction with rules stored in a table (15% single-obligor cap, director-guarantor ban and other limits) and blocks violations with the exact Act citation.
4. **The watch (Lane B):** After a transaction is saved, background jobs run:
   * an explainable anomaly model (IsolationForest) scores each loan;
   * a graph job links members who share a phone, household or collateral, exposing split-loan rings;
   * a bank matcher pairs each bank-statement withdrawal with a ledger entry within a 2-day window, and any unmatched debit over NPR 10,000 raises an alert.

   Alerts are grouped into risk bands to avoid alert fatigue, then sent to the committee, whose signed verdict is written back into the ledger.
5. **The AI Audit Assistant:** See below.

### Cryptographic Tamper Proofing

```text
#0041  9f3a..c2  OK
#0042  41be..07  OK
#0043  7d20..aa  OK
#0044  c5e1..3b  << TAMPERED
#0045  ....      BROKEN
```

Even if a rogue DBA modifies historical rows *and* recomputes the internal hash chain, the live Merkle root mismatches the **externally signed RFC 3161 timestamp token**, exposing the exact corrupted sequence.

---

## 🤖 AI Audit Assistant: Grounded and Accountable

The assistant is deliberately narrow. It speeds up audit work without ever deciding anything.

* **Pre-Deadline Sweep:** Before a filing deadline (for example Dec 28 or the monthly return), one run lists every violation, legacy excess deposit, unmatched bank debit and open alert, so problems are fixed *before* the filing.
* **Plain-language queries:** Auditors can ask questions such as "Why was this loan flagged?" and receive a summary that cites the exact ledger entry and rule code.
* **Guardrails:**
  * It only chooses which deterministic tool to call and phrases the result. **Every number comes from SQL/JSON tools, never from the model.**
  * It is **read-only**: no write access, no raw SQL, no fund actions.
  * Each answer shows the tool calls behind it, so every step can be checked.
  * A human committee still signs every high-risk verdict.

---

## 🏛️ Design Principles We Share with Modern AI-for-Finance Teams

| Principle | How SahakariShield applies it |
| :--- | :--- |
| **Catch it before it runs** | Pre-commit law gate and Pre-Deadline Sweep |
| **Humans gate AI** | Committee auditors sign every high-risk verdict |
| **Right, not just plausible** | Integer paisa, rule-coded law, no AI arithmetic |

---

## 🖥️ Three Role-Based Portals

1. **Manager / Operations Portal (Maker)**
   * Records member deposits, capital fund allocations and loan disbursements through **Lane A**.
   * Uploads periodic bank statements for automated off-ledger cash reconciliation.
2. **Auditor / Committee Console (Oversight + AI Assistant)**
   * Inspects **Lane B** alerts (collusion ring graphs, anomaly explanations, bank mismatches) and verifies **RFC 3161 Merkle integrity**.
   * Uses the **AI Audit Assistant** to query logs and run the Pre-Deadline Sweep, strictly grounded in pre-computed metrics.
   * Signs verdicts and generates a **Certified Audit Report (PDF/JSON)** for regulatory filings and member disclosure.
3. **Member Transparency Portal (Depositor View)**
   * Shows the cooperative's **Total Capital Fund**, **Capital Income vs. Expenses**, **Fund Utilization Breakdown** (liquid cash reserves, productive loans, regular loans, investments) and each depositor's **pro-rata pool exposure**, without exposing private borrower identities.
   * Displays the **Verified-Transparent Compliance Badge** and the latest auditor-signed report hash.

---

## 📊 Reproducible Live Demo Benchmarks

All benchmarks run on a deterministic seeded synthetic dataset (**200-member SACCOS, 466 loans**) with planted attacks:

| Attack / Scenario | Engine Layer | Live Result |
| :--- | :--- | :--- |
| **Rogue DBA Rewrite (25,001 rows)** | Merkle Root + RFC 3161 | Caught via external timestamp root mismatch |
| **Off-Ledger Bank Cash Withdrawal** | Bank-to-Ledger Matcher | **`NPR 18.5L`** unrecorded debit flagged; **`50/50`** legitimate payouts matched (**`0`** false alarms) |
| **Director Split-Loan Nominee Ring** | Graph Traversal (Lane B) | **`13-node`** collusion ring exposed, totaling **`23.04%`** of capital (vs. **`15%`** legal cap) |
| **Fraudulent Loan Anomaly Detection** | Explainable ML (Lane B) | **`16/16`** fraud loans detected at **`0.44%`** false positive rate; every alert explained |

> Benchmarks use synthetic data and are not claims about real cooperatives.

---

## 🧰 Tech Stack

| Layer | Technology |
| :--- | :--- |
| Database | PostgreSQL 15+ (append-only ledger tables, row locks) |
| Backend | Python 3.12, FastAPI |
| ML / Graph | scikit-learn (IsolationForest), graph traversal |
| Frontend | Next.js |
| Integrity | SHA-256 hash chain, Merkle tree, RFC 3161 (FreeTSA) |
| AI Assistant | Any tool-calling LLM via API key (narrative and tool selection only) |

---

## 💼 Business Model & Moat (B2B SaaS)

* **Target Market:** **13,096 SACCOS** across Nepal facing mandatory monthly and quarterly regulatory reporting.
* **Revenue Model:** B2B SaaS subscription of roughly **NPR 5,000 to 25,000 per month**, paid by registered cooperatives for automated audit logging, pre-commit compliance guardrails and one-click regulatory reporting.
* **The Trust Moat:** Honest cooperatives adopt SahakariShield to cut manual audit overhead and earn a **Verified-Transparent Badge** that wins back nervous depositors. **Corrupt cooperatives will refuse transparency, so adoption itself becomes a market signal.**

---

## ⚖️ Scope, Limits and Honest Notes

* The system is **non-custodial** and does not move money or give legal advice.
* Regulatory export packs are **draft adapters**. Final formats must be validated against the regulators' current schemas.
* The ML layer **flags** and **never decides**. Hard limits come only from coded rules.
* Benchmarks come from a seeded synthetic dataset, not from real cooperative data.

### Current implementation status

The current API branch includes organization-isolated PostgreSQL provisioning, role-based authentication, deterministic transaction checks, hash-chained ledger writes, member exposure and credit indicators, Niural proof verification, bank CSV reconciliation, ASC alert/graph services, signed human verdicts, and a read-only pre-deadline review snapshot.

The following README architecture items are **not yet implemented or production-wired**: external RFC 3161 timestamping, scheduled IsolationForest anomaly scoring, the AI Audit Assistant/read-only MCP server, and the Next.js portals. Daily Merkle roots, local hash-only anchors, optional Ed25519-signed anchors, and public receipt proofs are now implemented in the API. The `apps/web` directory remains a frontend integration target. Do not treat the synthetic demo seed or draft regulatory exports as a production compliance certification.

### Roadmap (beyond Hack-A-Week)

* External RFC 3161 timestamp integration and independently verifiable timestamp-token publication.
* Scheduled, explainable anomaly scoring and a read-only MCP server for auditors.
* Next.js manager, auditor, and depositor portals.
* Validated regulator schema adapters and pilot with a real cooperative.

---

## 🚀 Getting Started

### Prerequisites
* Docker Desktop with the WSL 2 backend
* Hardware virtualization enabled in BIOS/UEFI and Windows Virtual Machine Platform enabled
* Python 3.12 (for running backend tests outside Docker)
* Node.js 22+ (when the frontend application is added)

### 1. Clone the Repository
```bash
git clone https://github.com/SahakariShield/SahakariShield.git
cd SahakariShield
```

### 2. Start PostgreSQL and the API
From the repository root:
```bash
docker compose up --build -d
docker compose ps
```

Check the API health endpoint at `http://localhost:8000/health`. The Compose stack currently provisions PostgreSQL and the FastAPI backend. The `apps/web` directory is reserved for the frontend and is not yet a runnable Next.js application.

### 3. Seed the Local Demo Dataset
After the database and API containers are healthy:
```bash
docker compose exec api python /app/scripts/seed_patan_saccos.py
```

The seed utility uses the local PostgreSQL admin connection to populate its two demo tenants while bypassing tenant RLS for fixture creation. Override `DEMO_PASSWORD` before sharing the demo. The seed creates synthetic ledger rows; it does not fabricate an external RFC 3161 timestamp token.

### 4. Run Backend Tests
With Python 3.12 installed:
```bash
cd apps/api
python -m venv .venv
.venv\Scripts\activate
pip install -e ".[dev]"
pytest -q
```

### API Roles and Integration Configuration

The tenant API enforces these role boundaries: `TELLER` can validate transactions;
`MANAGER` can validate and commit transactions, reconcile bank statements, and use
member and export endpoints; `ASC_AUDITOR` can inspect ASC alerts, graphs, digests,
and sign verdicts; `DEPOSITOR` can use member endpoints; `AAMA_ADMIN` has tenant
administration access. Platform organization/settings endpoints use
`X-Platform-Admin-Key`, not a tenant JWT.

Tenant requests use a tenant-scoped session and transaction-local PostgreSQL RLS
context. In isolated mode, send `X-Organization-ID` with the registered tenant
slug or UUID; the JWT cooperative must match that database's tenant. The shared
database fallback is development-only.

Set these secrets through the deployment secret manager before enabling the
related features:

* `JWT_SECRET_KEY`: required outside development.
* `ASC_ED25519_PRIVATE_KEY`: unencrypted PEM Ed25519 private key used to sign
  verdicts. The verdict, signer, tenant, and signature are sealed into the
  append-only ledger.
* `NIURAL_ED25519_PUBLIC_KEY`: PEM Ed25519 public key used to verify incoming
  payroll proofs. The local proof contract signs the RFC 8785 canonical JSON
  object containing `issuer`, `proof_id`, `member_id`, `period_start`,
  `period_end`, `gross_income_paisa`, and `issued_at`; `signature` is base64
  Ed25519 over that object. Proof IDs are replay-protected per tenant.

The member endpoints provide Hamilton largest-remainder capital exposure with a
ledger Merkle inclusion proof, an advisory repayment-and-tenure micro-credit
indicator, and signed payroll-proof verification. `/api/v1/asc/weekly-digest`
returns a rolling seven-day alert summary; outbound email or a scheduled delivery
worker is not configured. The local payroll proof format and policy rules are
integration contracts and must be confirmed with Niural and the compliance
owners before production use.

### 5. Stop the Local Stack
```bash
docker compose down
```

Use `docker compose down -v` only when you intentionally want to delete the local PostgreSQL volume and all seeded database data.

---

## 📜 Originality & Open-Source Disclosure

In accordance with **LOCUS Hack-A-Week 2027** guidelines:

* All application code, schemas, rule engines, synthetic data generators and UI components in this repository were developed **from scratch** during the official Hack-A-Week development period (**December 23–26, 2026**).
* Publicly available open-source libraries, cryptographic standards (SHA-256, RFC 3161) and frameworks are used strictly as dependencies and are credited in `requirements.txt` and `package.json`.

---

## 👥 Team Fourth Dimension

Built for **LOCUS 2027, the 23rd National Technological Festival (Hack-A-Week, powered by Niural AI)**.

| Member | Role | GitHub |
| :--- | :--- | :--- |
| Member 1 | Ledger & Cryptography | `@gautamgg3` |
| Member 2 | Compliance Engine, Graph & ML | `@namit-kharl-ku` |
| Member 3 | Frontend, Dashboards & UX | `@k34130338-crypto` |
| Member 4 | Backend, Database and Integration | `@hellorijwan2007-tech` |

---

<div align="center">
  <sub><strong>SahakariShield</strong>: Trust you can verify.</sub>
</div>


## 🔌 Backend API Handoff (Frontend: `apps/web`)

- API prefix: `/api/v1`; frontend base URL: `NEXT_PUBLIC_API_URL` (default `http://localhost:8000/api/v1`).
- Money is integer paisa only. Monetary request fields use strict integers; PostgreSQL stores them as `BIGINT`. Do not send decimal NPR amounts.
- Login supports phone-first credentials (10-digit Nepal mobile number) and legacy email login. Public registration is restricted to `DEPOSITOR`; staff roles must be provisioned by an administrator.
- Organization provisioning creates a control-plane registry record and a separate PostgreSQL database per organization. Send `X-Organization-ID` to tenant-routed endpoints; never select a tenant from an untrusted body field.
- Transaction validate and commit require `member_id`, `reference_no`, and `purpose`. Duplicate voucher references return HTTP 409. Statutory blocks return HTTP 422 with `error` and `flagged_fields[]`.
- The Tier-1 gate enforces member ownership, NPR 5,00,000 cash cap, withdrawal balance checks under row lock, 15% single-obligor exposure, 6% loan interest spread, positive loan tenure, director/self-guarantor restrictions, and the post-transaction 15% liquidity floor.
- The ledger uses a SHA-256 chain and the application database role has no UPDATE/DELETE permission on `ledger_entries`. Correct errors with compensating entries, never edits.

### Audit and receipt endpoints

| Method | Endpoint | Access |
| :--- | :--- | :--- |
| `POST` | `/audit/day-end-close` | MANAGER / AAMA_ADMIN |
| `GET` | `/audit/verify` | ASC_AUDITOR / AAMA_ADMIN |
| `GET` | `/verify/{leaf_hash}` | Public receipt proof (tenant routing header required) |
| `POST` | `/demo/simulate-dba-tamper` | Development only; simulates detection without mutating ledger rows |
| `POST` | `/demo/reset` | Development only |

For production day-end signing, configure `LEDGER_ED25519_PRIVATE_KEY` as a PEM-encoded Ed25519 private key. Development mode may create a `LOCAL_HASH_ONLY` anchor; that is **not** an external timestamp or production signature.

### Run locally

```powershell
docker compose up -d --build
docker compose ps
docker compose logs -f api
```

The API container applies Alembic migrations on startup. Migration `0003_statutory_gate` adds handoff fields, tenant-level unique indexes, loan tenure, payroll employer metadata, and ledger write restrictions. For a lean Docker build, `apps/api/.dockerignore` excludes the local virtual environment and test caches.

## Backend implementation and setup

The backend architecture, tenant database model, API contracts, migration instructions, verification status and known deployment limitations are documented in [apps/api/README.md](apps/api/README.md).
