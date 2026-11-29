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
- Browser: all 57 pass in local production mode after the login-name changes. An initial 54/55 run exposed a test racing two sort clicks; waiting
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

Contact email may repeat across companies. Login names are globally unique, while contact email is non-unique communication data. The migration preserves active email-based login names and assigns distinct historical aliases to
deleted accounts. Tests cover cross-company shared contact email, globally unique normalized login names, shared contact-email handling, required dealer ownership and migration from the previous schema.

The shared sign-in page now labels the identifier Login name, explains the usual email format, and accepts a `?login=`
prefill that supplies neither password nor permissions. The two focused browser tests pass. English and French were
visually inspected at 1440×900 and 1024×768, including the lower content after scrolling: labels/helper text wrap, the
form controls remain reachable, and no horizontal spill or overlapping controls was observed.

## Maintained branch rollout

All 13 lab branches passed their fast gates. Their harness inventories and pre-existing Drizzle SQL migrations were
preserved. In-memory export labs capture the company and database before queueing and clear the completed request
context before execution. The persistent worker lab rotates profiles and keeps source database/file namespaces.
Both implementations have real two-database export regression tests.

The user clarified that main must retain its current workshop application and receive only the stack/architecture
refresh. Main therefore uses the compatibility backport, with its original query predicates, pool behavior, feature
set and tooling boundary. Its affected-project gate passed all 15 tasks. An isolated running compatibility stack
served authenticated customer requests successfully, with all 14 resources healthy. The original main application and tooling remain in place.

## Repeated production-mode comparison

[Complete paired and standalone results](../benchmarks/tenant-placement-paired.json) compare baseline `0380f1d` with
candidate `7fd1ea8`, using the same shared PostgreSQL 19 dataset and `pg` connection budgets. Each arm has four built
API processes and 50 browser sessions, .NET Release services and 10% trace sampling. No builds/tests ran during measurement.
Sleep prevention was verified for the acceptance runs. Workload fingerprints match within every comparison.

| Round | Baseline p95 | Candidate p95 | Candidate delta | Busy, baseline/candidate |
| ----- | -----------: | ------------: | --------------: | -----------------------: |
| 1     |      45.9 ms |       45.6 ms |           -0.6% |                    0 / 0 |
| 2     |      73.2 ms |       72.9 ms |           -0.4% |                    0 / 0 |
| 3     |     365.4 ms |      372.4 ms |           +1.9% |                  18 / 25 |

Each concurrent arm received 300 requests/s for 90 seconds after 30 seconds of warm-up: 162,000 measured requests
across the three pairs, zero failed responses, 43 busy responses in the last pair. Absolute tail latency varied, but
the two implementations tracked each other, with candidate p95 within 2% of baseline in every round.

Standalone runs at 600 requests/s each completed all 18,000 requests successfully, zero busy/errors: baseline p95
29.3 ms, candidate p95 27.6 ms. These standalone runs use 15-second warm-up and 30-second measurement and have matching
fingerprints. This is no material regression on the measured workload; it is not proof of a speedup or exact p95 equality.

The JSON also retains two completed 1,200/s combined stress attempts: one had widespread timeouts before sleep
prevention was verified, and the awake attempt returned busy responses in both arms (p95 3.21 s versus 3.24 s).
Their cause/capacity implications are not attributed to tenant routing. Interrupted setup/warm-up attempts were not
accepted as comparisons. Main and labs keep their existing application variants, so these final-application results
do not establish their absolute latency or dedicated-database capacity.
