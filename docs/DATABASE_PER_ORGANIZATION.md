# SahakariShield database-per-organization architecture

## Database boundaries
- sahakarishield_core is the control plane. It stores organization identity, slug, tenant type, database name, lifecycle status and non-secret settings only.
- Each organization gets its own PostgreSQL database named ss_org_<organization UUID>. The tenant Alembic schema is applied independently.
- The registry stores database names, not passwords or connection secrets. Credentials come from deployment environment/secret management.

## Request routing
Every organization-scoped request sends X-Organization-ID with the registered slug or UUID. The API resolves an active organization in the core registry and opens a session only against that organization's database. The development-only legacy fallback is disabled outside APP_ENV=development.

## Provisioning endpoint
POST /api/v1/platform/organizations
Header: X-Platform-Admin-Key
Body example:
{"slug":"patan-saccos","display_name":"Patan SACCOS","tenant_type":"SACCOS","settings":{"timezone":"Asia/Kathmandu","currency":"NPR"}}

The endpoint creates a dedicated database, applies the tenant migration, creates its cooperative row and activates it in the core registry. Replace PLATFORM_ADMIN_API_KEY and database credentials before deployment.

## Operations and limitations
- This is database isolation on one PostgreSQL server/cluster, not separate physical servers.
- Provisioning currently runs Alembic synchronously in the API process. Production should move it to a durable background job with retries, audit events and cleanup.
- Never store secrets or financial personal data in settings JSON.
- The existing shared sahakarishield database remains the development/bootstrap database. Migrate any existing data explicitly before production cutover.
- Back up each organization database independently and back up the core registry separately.
