# Tenant placement foundation

Status: implementation and authorized publication complete. Stack and tenant architecture upgrades are published on main, final and all 13 lab branches.
Architecture branch: feature/tenant-placement, based on updated final (0380f1d).

## Objective

Introduce tenant placement without changing where existing dealer data lives. Shared application services must be
able to use shared or dedicated dealership databases later. A dealer group is the tenant; locations remain inside it.
IDS is a reference for the separation of platform metadata and client data, not a specification to reproduce.

## First increment

- Keep all current tenants on the existing dealership database through one shared database profile.
- Keep identity, gateway sessions and document storage shared and under their current service ownership.
- Own the tenant catalog in an identity/platform module initially. Use the existing identity database for its first
  persistence implementation; a separate physical SystemDB or deployable service needs a concrete operational reason.
- Store dealer ID, database-profile reference, placement revision and readiness state. Store no database passwords
  or arbitrary client-supplied connection strings in catalog responses.
- Resolve profile references against server-controlled configuration or secret references.
- Preserve current RLS, location authorization, transactions, idempotency, outbox and cancellation guarantees.
- Keep existing dealer data in place. Support configured dedicated profiles and prove them with two real test databases; live data movement remains a controlled operational cutover.

## Checks before implementation

1. Trace HTTP, background jobs, seed/migrations, owner-scoped search and health paths into persistence.
   Verify: distinguish tenant-owned operations from explicitly global maintenance; do not infer tenant identity from
   a URL, selected-location header or an unverified caller-supplied dealer ID.
2. Define the catalog lookup's service-authentication boundary for both HTTP callers and background workers.
   Verify: ordinary user tokens cannot enumerate fleet placement or change it; workers do not depend on a browser's
   expiring access token. Reuse suitable existing authentication primitives before adding another mechanism.

## Implementation sequence and acceptance checks

1. Add typed placement/profile contracts and a catalog-owned persistence migration.
   Verify: backfill the existing dealers to the shared profile; tenant creation and placement creation are consistent;
   missing/inactive placement and unknown profiles fail closed, with no silent default-database fallback.
2. Add a cached placement resolver with an explicit invalidation/versioning contract.
   Verify: cache keys include dealer identity; placement changes invalidate the right entries; no catalog network
   lookup occurs on every cache hit. A last-known route must not bypass a move fence or tenant disablement.
3. Introduce a bounded database-profile pool registry and connect it to unit-of-work creation.
   Verify: Northwind and City sharing a profile reuse the same pools rather than allocating a pool per dealer.
   Retain aggregate connection budgets, release/eviction rules and correct request waits. Route resolution finishes
   before a business transaction starts. Cancellation uses the selected database/server's control connection.
4. Carry explicit tenant placement into tenant-owned background work.
   Verify: exports, message consumers, outbox publishing and idempotency remain bound to the correct tenant and
   source database. Explicit global discovery stays separate from tenant-owned execution. Preserve fair scheduling.
5. Add placement diagnostics and run compatibility/performance checks.
   Verify: trace tenant/profile/revision without credentials; health checks do not require every future tenant
   database to be available to keep the whole API fleet ready. Full gate and browser suite pass. Repeat a seeded,
   warmed HTTP comparison with unchanged pool budgets before claiming performance neutrality or improvement.

## Dedicated database pilot: subsequent increment

After the foundation is verified, automate provisioning, migration version tracking, backup and restore testing,
and database-to-tenant binding checks. Pilot one dealer with a controlled write pause and fenced cutover. Validate
row counts, references, document links, pending jobs, outbox and idempotency before activating its placement.
Keep schema and runtime credentials separate. Retain dealer_id and location policies in dedicated databases.

Databases sharing a PostgreSQL server still share resources. Independent recovery and performance isolation need
explicit operational designs; splitting databases alone does not establish a throughput improvement.

## Non-goals

- Copying IDS farms, configuration tables, credential storage or deployment tooling.
- A separate application instance, worker fleet or PostgreSQL server for every dealer.
- Tenant-specific schemas or runtime migrations across the whole tenant fleet at API startup.
- Changing the default pg driver or treating the native batch experiment as a capacity result.
- Replacing service-owned stores with one database that every service directly queries.

## Runtime rollout evidence

- main: 2e6eff0; final: 0380f1d.
- All 13 lab branches have their own compatibility backport and passed all 23 gate tasks.
- The frozen install check passed for every lab; version and harness-file inventories passed for all 15 branches.
- Old feature and spike branches were left unchanged under the final requested scope.
- All 15 branch updates were published atomically after explicit authorization; remote heads were verified.

## Implementation record

- Added placement columns to the existing identity-owned Dealer aggregate, with atomic defaults for new clients,
  migration backfill, database constraints, and optimistic revision concurrency.
- Added the service-key authenticated internal catalog and a validated five-second snapshot lease. Catalog responses
  contain references only; unknown/non-ready tenants and expired-cache failures refuse business work.
- Routed every unit of work and native batch before transaction checkout. Preserved RLS, owner-scoped searches,
  selected-server cancellation, idempotency commits and detached request contexts.
- Added a registry with at most three active pool sets, pinned shared health, transaction/read-batch leases, idle LRU
  eviction and an aggregate connection budget. Configured tenant count does not multiply live pools.
- Bound broker messages to their tenant. Export workers rotate configured databases, retain source profiles, restrict
  claims to ready placements, and namespace files per profile. Signed downloads bind tenant, job and expiry.
- Routed photo, idempotency and abandoned-export maintenance explicitly across configured databases.
- Documented profile provisioning, explicit dedicated-database migrations and fenced operational cutover. Existing
  dealers remain on shared; no live tenant data was relocated.
- Fast gate passed all 23 tasks. Dealership suite: 359 tests; identity suite: 70 tests. Running API checks returned 200
  for sam, rita/Westgate and tom; a Northside customer returned 404 for rita and tom. Catalog without service key: 401.
- Browser verification: all 55 pass on the final implementation. The initial 54/55 run exposed a sort-test navigation race; added state assertions before its second click.

- A final cache audit found that unit-of-work routing alone could not fence a handler returning cached data. Added an
  authenticated placement guard before handlers, profile/revision cache namespaces, and HTTP regression tests for
  warm-cache suspension, moving state, revision changes, public health and caller-supplied tenant parameters.
- Added registry tests for failed teardown, shared health during slow teardown, request wait-budget exhaustion, late
  lease release and placement revalidation after delayed checkout. Normal requests retain one shared connection wait.
- Five production-mode load runs completed all 90,000 measured requests, zero busy/errors. Final implementation:
  600 requests/s, p95 27 ms. Baseline p95 varied 25–400 ms, so no speedup or throughput ceiling is established.
  Evidence: docs/benchmarks/tenant-placement-comparison.json. Fingerprints match within the documented data-state pairs.

- Final regular development stack restored: all 15 resources running and healthy; error-trace query returned no traces.
- Final evidence: docs/evidence/tenant-placement.md. No tenant business data was moved; no commits or pushes had been performed before the subsequent publication request.

## Authorized publication and branch rollout

The user subsequently requested README updates and publication to main and every lab branch after completion, with
performance preserved. This explicitly authorizes the commits and main/lab pushes needed for this rollout. Preserve
lab harness and export-exercise differences; old feature/spike branches remain outside the requested scope.

- Expand performance verification to paired concurrent control/candidate runs, because sequential unchanged baseline
  p95 varied 25–400 ms. Require matched workloads/budgets, no throughput/error regression, and report p95 variance.
- Port compatible tenant placement to older application variants without copying final's completed export exercise
  or introducing unrelated features. Run each branch's gate and inspect harness inventories.
- Update final/main/labs and the feature branch with validated fast-forwards, then verify remote heads.
- Preserve company-bound accounts: the user explicitly rejected a cross-company dealership chooser. No such chooser
  is implemented. Login remains shared identity with one DealerId per account and globally unique login names; contact email may repeat.

## Company-account clarification

The user clarified that emails can repeat across separate companies, rejected a cross-company switcher, and rejected
subdomains as the primary solution. Official Salesforce/Auth0/Microsoft/Slack documentation was reviewed. The selected
model separates global login names from non-unique contact email: one account/one dealer, one shared login URL,
normalized login-name database constraints, and explicit account authentication. Existing email logins are backfilled unchanged;
non-email login names and optional sign-in-name links handle duplicate contact-email cases. No company URL flow was
implemented. Registration/authorization uses the dealer FK and token IDs, never contact email as authority.

- Company-account implementation passes all 23 fast-gate tasks (75 identity tests) and two focused browser tests.
  English/French sign-in screenshots inspected at 1440/1024 widths with the repository check-in-browser skill.

- All 13 lab gates pass. Preserved harness inventories and existing Drizzle migration SQL; added two-database queued
  export regression tests for the in-memory and persistent worker variants.
- Latest scope clarification supersedes the earlier final-to-main interpretation: preserve main's current workshop
  application and upgrade only stack/tenant architecture. Publish the validated 19dcc55 compatibility backport on
  main; exclude the unpublished full-DMS merge and its schema-upgrade migration. Main compatibility gate passed all
  15 affected tasks; its isolated stack had all 14 resources healthy and served authenticated customer requests.
- Final production-mode browser suite passes all 57 tests after company login changes.

- Repeated production comparison: paired candidate p95 within 2% of baseline across three matched rounds; zero failed responses, 43 busy in a shared third-round spike. Standalone 600/s: 18,000/18,000 successful on both, zero busy/errors; baseline p95 29.3 ms, candidate 27.6 ms. Retained completed overload results and limits in docs/benchmarks/tenant-placement-paired.json.
- Compatibility context is limited to tenant identity and disconnect checks; final-only idempotency/request-budget helpers are excluded from main/labs.

- Publication verified against all 17 remote heads (15 maintained branches and two scoped upgrade branches). Main retains its original workshop features/harness. Regular development stack restored: all 15 resources healthy, no error traces, authenticated customer read 200. Temporary checkouts/clones removed; the user's other worktrees preserved.
