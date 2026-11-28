# Tenant placement and company accounts

A dealer group is one company/tenant; locations stay within it. Identity owns placement profile references, revision
and readiness state. Existing tenants remain shared. Identity, sessions and documents remain shared service-owned
stores. This branch keeps its existing dealer/location query predicates and export exercise; routing does not add
final's RLS, native batches, completed exports or harness files.

Accounts have one required dealer foreign key, a globally unique normalized login name, and non-unique contact email. Contact email may repeat within or across companies. Existing active email logins are preserved; duplicate
contact-email accounts use distinct assigned login names. The sign-in page uses one URL and accepts non-email names.
An optional ?login= link fills the name only. No subdomain or cross-company switcher is required. User/dealer IDs in
signed tokens determine authorization, not contact email, client headers or request bodies.

Aspire supplies matching identity TenantCatalog__ServiceKey and dealership TENANT_CATALOG_KEY. A deployment sets
these to the same 32+ character secret. The internal /internal/tenant-placements endpoint requires that credential;
ordinary bearer tokens cannot enumerate placement. Responses contain dealer IDs, profile IDs, revision and state,
never passwords or connection strings. Deploy every API/consumer/worker with this support before dedicated activation.

ConnectionStrings__dealership defines shared. TENANT_DATABASE_PROFILES optionally supplies a secret JSON mapping of
profile IDs to connection strings. API and worker profiles must match. Restart them after configuration changes.
The pool registry holds at most three active sets, keeps shared resident, and evicts idle profiles only. Its total
business connection allowance stays within this branch's DATABASE_MAX_CONNECTIONS, including all profiles. The
single-profile pool retains its original allowance. Shared health uses this branch's existing pool behavior.

Authenticated HTTP requests check placement before handlers. Missing/inactive tenants, unknown profiles and expired
catalog leases fail closed; there is no default-database fallback. Placement snapshots last at most five seconds
and are never extended on refresh failure. Database work revalidates after delayed registry acquisition. Leases
protect transactions from eviction. Broker messages carry trusted tenant identity; photo maintenance visits
configured databases explicitly. Branches with persisted export workers retain their source profiles. Earlier
in-memory export exercises keep their intentionally simpler lifecycle and request ownership.

Shared receives startup migrations. Provision dedicated PostgreSQL 19 stores and apply this branch's own dealership
migrations explicitly (DATABASE_URL and bun run db:migrate in backend/dealership-api) before activation. Runtime
profiles retain the branch's existing role capabilities. Use separate credentials/CONNECT permissions per database.

A move is an operational migration: set moving and increment revision conditionally, wait five seconds, drain all
requests/detached jobs, then stop affected processes or fence source credentials. Copy and verify this tenant's rows,
document links, jobs/inbox/idempotency state as applicable. Change profile/revision while still moving; validate,
set ready with a new revision, then resume. Keep a tested rollback. Catalog state alone cannot cancel an open
transaction; separate databases on one server still share CPU, memory and I/O. No business rows move automatically.

The identity migration is shared across main/labs, preserving their existing migration history. Before downgrading
to global email uniqueness, resolve any cross-company duplicate emails explicitly; never remove accounts silently.
