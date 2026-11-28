# Tenant placement verification — 2026-11-29

Branch: `feature/tenant-placement`, based on final `0380f1d`. The initial verification used the uncommitted working tree; publication was subsequently authorized. Main and lab branches are
unchanged by this implementation. Existing Northwind and City dealer data stays on the shared profile.

## Behavior

Identity owns placement profile references, readiness state and optimistic revisions. Existing dealers are backfilled
to shared/ready/revision 1, and new dealers receive placement defaults atomically. A service credential protects the
internal catalog; a user token cannot enumerate it. No connection strings are returned or stored in catalog fields.

Authenticated HTTP requests validate placement before handlers and caches. Cached values are namespaced by placement
revision. Unknown/non-ready tenants, unknown profiles, expired catalog snapshots and changed request revisions refuse
business work. Signed downloads authenticate their tenant before routing. Broker consumers use the envelope's tenant.

At most three pool sets are active, with shared health resident and one aggregate per-process budget. Leases protect
transactions, batches and cancellation cleanup from eviction. Slow teardown does not queue shared health. Request
wait budgets include registry acquisition; late leases are released unused, and delayed routes are revalidated.
Exports retain their source profile, rotate database discovery, and namespace files. Maintenance visits configured
databases explicitly. Dedicated profile provisioning/data cutover is an operational step, not an automatic data move.

## Checks

- Fast gate: all 23 tasks pass (format, lint, type checks and tests).
- Dealership: 359 tests across 70 files pass, including real two-database routing, RLS/location checks, owner searches,
  native read batches, source mismatches, revision fences, cancellation, message inbox/outcomes, idempotency, exports,
  signed downloads, pool lifecycle and cache-fencing HTTP regression tests.
- Identity: all 75 tests pass, including real HTTP service-key enforcement, transactional defaults, concurrency and
  database constraints. .NET solution build: zero warnings and errors.
- Browser: all 55 pass in local production mode. An initial 54/55 run exposed a test racing two sort clicks; waiting
  for ascending navigation/state before the descending click fixed the test. No product UI code changed.
- Running HTTP: sam/Northside, rita/Westgate and tom/Central customer lists returned 200. Sam's Northside customer
  returned 200 for him and 404 for both rita and tom. Catalog without its service credential returned 401.
- Regular development stack restored: all 15 resources running and healthy; error-trace query returned no traces.
- Temporary baseline worktree was removed cleanly. The user's other worktrees were preserved.

## Performance

See [all five measured runs](../benchmarks/tenant-placement-comparison.json). Every run completed all 18,000 requests
at 600/s, zero busy/errors: 90,000 measured requests total. Final runtime: p50 9 ms / p95 27 ms / p99 70 ms.

The unchanged baseline varied from p95 25 to 400 ms. Intermediate feature builds measured 120 and 29 ms, before the
final cache-fencing audit. The JSON distinguishes implementation stages and data-state fingerprints. Fingerprints
match within each documented pair; browser tests changed synthetic data between pairs. Sampled catalog calls were
at most 3 ms; sampled request-to-first-pool-span p95 was 1 ms. The first feature spike included substantial pool waits,
but its cause was not established. There is no demonstrated speedup, throughput ceiling or dedicated-database capacity
result from this shared-laptop experiment.

## Operating limits

Catalog leases expire after five seconds and never survive failed refreshes. Fencing must wait for leases and drain
in-flight work; stopping processes or database-level credentials establishes a hard cutover fence. All API/consumer/
worker binaries must support placement before dedicated activation. Runtime owner paths retain their existing role
capabilities. [The runbook](../tenant-placement.md) covers service keys, profiles, migrations and controlled cutover.

## Company account follow-up

Contact email may repeat across companies. Login names are globally unique, while normalized contact email is unique
within its dealer. The migration preserves active email-based login names and assigns distinct historical aliases to
deleted accounts. Tests cover cross-company shared contact email, globally unique normalized login names, per-company
normalized email constraints, required dealer ownership and migration from the previous schema.

The shared sign-in page now labels the identifier Login name, explains the usual email format, and accepts a `?login=`
prefill that supplies neither password nor permissions. The two focused browser tests pass. English and French were
visually inspected at 1440×900 and 1024×768, including the lower content after scrolling: labels/helper text wrap, the
form controls remain reachable, and no horizontal spill or overlapping controls was observed.
