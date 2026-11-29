# Benchmarks: the busy morning

How many requests a second Acme answers well, how that was measured, and how far it is from where it must go. Every
number here was measured unless it says **projected**.

## Target and where we are

|                                            | Requests a second                | p95          | Status                                   |
| ------------------------------------------ | -------------------------------- | ------------ | ---------------------------------------- |
| ACME-117's busy morning                    | 3,300                            | about 300 ms | the ticket's figure                      |
| **Target**                                 | **20,000 to 100,000**            | under 300 ms | set by Zafar Ali, 9 Nov 2026             |
| Earlier reference (9 Nov), one laptop      | **800**, every request answered  | 42 to 82 ms  | historical reference; current runs below |
| Earlier reference (9 Nov), one laptop      | 1,000, 29,998 of 30,000 answered | 1.9 s        | past the laptop's ceiling                |
| **Projected**, one 16-core database server | about 3,300 to 4,000             | under 300 ms | from CPU per request; not yet run        |

The laptop runs everything at once (Postgres, four API copies, the gateway, Aspire and the load test itself) on four
performance and six efficiency cores, so it stops near 1,000 a second whatever the code does. Proving 3,300 a second, and
anything beyond, needs a database on its own machine and the load sent from another.

## What a request costs (measured, 800 a second, 9 Nov 2026 23:00)

| Part                            | CPU per request   | At 800/s                 |
| ------------------------------- | ----------------- | ------------------------ |
| Postgres                        | about 1.8 ms      | 141% of a core           |
| dealership-api (4 copies, Node) | about 1.5 ms      | about 30% of a core each |
| gateway-api (.NET)              | about 0.8 to 1 ms | 60 to 85% of a core      |
| **All of it**                   | **about 4 ms**    |                          |

From the traces (`bun run trace-breakdown`): a typical request takes 7 ms end to end (session read 1, gateway to API
under 1, API code 1, SQL 2.7, about 5 statements); p95 32 ms, p99 61 ms.

## Through the web server's HTTPS (ACME-130, 10 Nov 2026)

The figures above, and every earlier one, send straight to the gateway, as a load balancer would. Since ACME-130 a
browser on a developer's machine comes in through the web server's HTTPS. `bun run load-test --through-web` measures
that way in; the two are written side by side, never mixed. Every run of the day at 800 a second for 30 s, on mains
power, by the author and the verifier; each answered all 24,000:

| Way in                                                      | Runs | p95 of each run, ms               | p99 of each run, ms        | Postgres (average) |
| ----------------------------------------------------------- | ---- | --------------------------------- | -------------------------- | ------------------ |
| Straight to the gateway (as before)                         | 4    | 37, 40, 49, 67                    | 101–162                    | 134–185%           |
| The web server's HTTPS, behind Aspire's proxy (first build) | 7    | 29, 31, 37, 48, **240, 316, 758** | 43–88, **845, 670, 1,562** | 134–174%           |
| The web server's HTTPS, its own port (now)                  | 7    | 36, 37, 43, 49, 53, 53, 71        | 76–147                     | 141–175%           |

Three runs in seven through Aspire's proxy waited seconds at the tail, with the client's connections piling up past
its 512; none of the seven without it did, and those sit in the gateway's own band. So `start:prod` now serves the web
app on its own port (5100) with no proxy in front, as it already did the .NET services and dealership-api, for the
same reason (AppHost.cs). What HTTPS itself costs is within the laptop's run-to-run swing: not a number to quote from
one machine. Not in the table: the web server's own CPU (TLS, its hop to the gateway) is not in the load watcher's
table; Bun's client speaks HTTP/1.1 to it (its HTTP/2 client is experimental), where a browser uses HTTP/2. Against 9
Nov (p95 42 ms, Postgres 141%) the gateway's runs sit either side: ACME-130 changes nothing Postgres or the gateway is
asked.

## Projections from that cost

At 4 ms of CPU a request, with servers kept at half their CPU so a spike has room:

| Requests a second | Cores busy | 4-vCPU servers at 50% |
| ----------------- | ---------- | --------------------- |
| 3,300             | about 14   | about 7               |
| 20,000            | about 80   | about 40              |
| 100,000           | about 400  | about 200             |

The 20,000 to 100,000 target is not reached by more of the same servers alone. What changes the cost per request:

1. **Reads that never reach Postgres**: a shared cache (Redis) for totals, recent customers, part details, cleared by the
   outbox's events; HTTP caching (ETags, ACME-121) at the edge.
2. **Search out of the main database**: a read replica for searches first (no sync code), a search engine later if
   needed. Searches are about half of Postgres's work.
3. **Sessions without a database read**: the gateway reads the session on every request; Redis, or short-lived signed
   tokens checked locally.
4. **Dealers split across databases**: each dealer's data on one shard, a routing table saying which.
5. **The API's own cost**: OpenTelemetry is about a quarter of the API's CPU, Temporal's polyfill under Node a little
   more; profile before and after each change.

## History (one laptop, same load mix)

`bun run start:prod --load-test`, 4 dealership-api copies, 30 s after a 10 s warm-up, the large sample data (Northside
1.6 million customers).

| When        | Change                                                                           | Clean rate                                  | p95            | Postgres CPU  |
| ----------- | -------------------------------------------------------------------------------- | ------------------------------------------- | -------------- | ------------- |
| 9 Nov 16:00 | before ACME-129                                                                  | 200/s (at 400/s only 108 answered a second) | 97 ms at 200/s | 408% at 200/s |
| 9 Nov 19:00 | ACME-129: cheap totals, keyset pages, search paths, Postgres 2 GB                | 800/s                                       | 166 ms         | 341%          |
| 9 Nov 22:30 | parts search, close names as owner, list columns, one trace in ten, gateway pool | 800/s                                       | 82 ms          | 213%          |
| 9 Nov 23:00 | exact names first (D14)                                                          | 800/s                                       | 42 ms          | 141%          |

Above 1,000 a second on macOS the gateway's process dies when its listen queue overflows (a .NET-on-macOS fault): the
load test keeps at most 512 connections, and 1,200 a second is not a valid run here.

## Dependency refresh (28 Nov 2026)

The refresh moves to .NET 11 (SDK 11.0.100), Aspire 17.0.0, PostgreSQL 19.0, Drizzle ORM and Kit 1.0.0-rc.6,
NestJS 12.6.3, Nx 24.1.0 and Bun 1.4.5, with the other npm and NuGet packages updated to their latest stable releases. Drizzle
stays on the requested release-candidate channel. The user approved a **one-time release-age exception for this
refresh**; `bunfig.toml` still requires seven days for future resolutions.

Both versions ran on the same laptop, **on battery**, with four API replicas and the same bulk seed data. The baseline
had 2,261,097 customers across all locations and 60,125 parts; the final runs had 2,261,107 customers and 60,132 parts
because browser verification had added small synthetic fixtures. The PostgreSQL 18 databases and roles were logically
dumped,
restored into the separate PostgreSQL 19 volume, and analyzed before the final runs. The old volume and logical backup
were retained. Each run sent 800 requests a second for 30 seconds after a 10-second warm-up, straight to the gateway.
The upgrade includes all package and runtime changes together, so these measurements cannot isolate PostgreSQL's,
.NET's or any individual package's contribution.

| Stack                 | Run | Requests | Failed | p95 ms | p99 ms | Postgres average CPU | Gateway average CPU |
| --------------------- | --- | -------- | ------ | ------ | ------ | -------------------- | ------------------- |
| Before refresh        | 1   | 24,000   | 0      | 115    | 603    | 151%                 | 82%                 |
| Before refresh        | 2   | 24,000   | 0      | 594    | 1,079  | 240%                 | 77%                 |
| Final refreshed stack | 1   | 24,000   | 0      | 68     | 216    | 166%                 | 65%                 |
| Final refreshed stack | 2   | 24,000   | 0      | 53     | 169    | 150%                 | 64%                 |

**Observed tail latency improved, but a higher throughput ceiling is not demonstrated.** Both stacks sustained the
offered 800 requests a second with no failures in the measured windows. The final runs had lower p95 and p99 latency
and lower gateway CPU. PostgreSQL CPU varied across the runs. Battery power, thermal state, the small fixture
difference and shared-machine contention prevent attributing the improvement to an individual upgrade or treating
these two runs as a controlled performance proof. These figures do not replace the earlier mains-powered results.
Repeat on mains power with the database and load generator on separate machines before claiming a capacity gain.
Telemetry also recorded sampled 503 responses during the excluded cold warm-up; the zero-failure
figures above apply to the measured windows, not to every request sent during startup.

Updating Drizzle alone does not enable its new batch, pipeline or parallel APIs: those belong to the new
`drizzle-orm/postgres` driver. Acme still uses `drizzle-orm/node-postgres` and its existing request-scoped transactions,
row-level security, separate read/write pools, cancellation and export cursors. A driver migration needs its own
compatibility and performance validation; parallel queries must retain the correct dealer and location context on
every connection. See [Drizzle's batch API](https://orm.drizzle.team/docs/batch-api).

Validation of the refreshed dependencies: all 23 fast-gate tasks passed without cached results, the script/hook tests
passed (37 tests), all 53 browser tests passed on the final Bun 1.4.5 stack, and frozen-lockfile installation succeeded.

## Mains-power baseline and Drizzle rc6 trial (28 Nov 2026)

With AC power connected and low-power mode disabled, the refreshed stack was measured again before trying the new
Drizzle driver. Same laptop, bulk data, four API replicas, direct gateway entry, 10-second warm-up and 30-second
measurement windows. These runs use the production `pg` driver, not the experimental batch path.

| Offered requests/s | Run | Requests | Failed | p95 ms | p99 ms |
| ------------------ | --- | -------- | ------ | ------ | ------ |
| 800                | 1   | 24,000   | 0      | 51     | 184    |
| 800                | 2   | 24,000   | 0      | 35     | 96     |
| 900                | 1   | 27,000   | 0      | 378    | 765    |
| 900                | 2   | 27,000   | 0      | 114    | 331    |
| 1,000              | 1   | 30,000   | 14     | 548    | 831    |
| 1,000              | 2   | 30,000   | 4      | 271    | 427    |

900/s did not consistently meet the 300 ms p95 target, and 1,000/s produced failures. This does not establish a reliable
capacity increase above 800/s. It also cannot isolate the dependency refresh from power and thermal differences.
An additional 800/s repeat overlapped verification startup (p95 324 ms); it is excluded from this table. The second
listed 800/s run was repeated after verification finished, with no concurrent checks.

The reproducible SQL experiment is `bun run --cwd backend/dealership-api benchmark:drizzle`. Start the local Aspire
stack first, with the standard demo credentials and bulk seed. It bundles the real schema with Bun and runs under
Node 26.13.0, matching the service runtime. Do not run an HTTP load test at the same time. It reads existing dealership
data; write/rollback/cursor checks use a uniquely named scratch database that is dropped in `finally`.

Each timed group reads 25 customers and five inventory/part rows under Northside's RLS scope. Four workers use four
connections for every driver; each sample contains 20,000 groups. The second round reverses driver order. This is a
comparison of two independent SQL reads plus transaction/scope setup, **not an HTTP request or an implemented handler
optimization**. The real API's query mix, cancellation, serialization, gateway and telemetry costs are absent.

| Driver / execution     | Groups/s, rounds 1 / 2 | p95 ms, rounds 1 / 2 | Client CPU ms/group, rounds 1 / 2 |
| ---------------------- | ---------------------- | -------------------- | --------------------------------- |
| `pg`, sequential       | 2,288 / 2,308          | 2.41 / 2.34          | 0.166 / 0.156                     |
| Native, sequential     | 2,166 / 2,193          | 2.63 / 2.44          | 0.162 / 0.154                     |
| Native, scoped `batch` | 4,465 / 4,436          | 1.38 / 1.38          | 0.120 / 0.118                     |

Batching delivered about **1.9 times the SQL groups/s**; switching drivers while keeping sequential reads did not
improve throughput. The batch reports one wire round trip, with scope setup and both reads in its own transaction.
This is evidence to pursue suitable independent read groups, not evidence of doubled API capacity.

The trial verifies schema decoding against `pg`, concurrent reuse across three dealer/location scopes, cross-scope
customer lookup isolation, unscoped fail-closed reads, raw-query timeout followed by connection reuse, atomic rollback
for a failed batch, partial commits for `pipeline`, multiple backends for `parallel`, and cursor fetching.

Compatibility findings prevent treating this as a drop-in production driver replacement:

- Set `temporal: "string"`: default native timestamp decoding truncates PostgreSQL microseconds before Acme's custom
  Temporal mapper sees them. The explicit setting preserves exact values in this trial.
- The native prepared-query path rejects the existing combined `BEGIN; SELECT set_config(...)` bootstrap. The trial
  pipelines two separate calls for its sequential comparison.
- Pool-owned `batch` manages its own transaction; it cannot simply be called inside Acme's existing checked-out unit
  of work. Its options do not expose the request's abort signal. The raw-query timeout check does not establish
  request-cancellation parity for batches.
- `parallel` uses multiple connections without a shared transaction or inherited request scope. `pipeline` can commit
  successful writes around a failed statement; it cannot replace an atomic business unit of work.
- Production export streaming, cancellation settlement, pool budgets and `pg` telemetry instrumentation still need
  equivalent behavior before any migration.

At the isolated-trial stage the service kept `pg`; the new APIs were exercised only in the benchmark harness. That
trial alone did not measure an HTTP throughput gain. The service integration below follows that trial. Tenant
architecture is unchanged.
All 18 production-like resources were healthy; live checks as Sam, Rita at Westgate and Tom confirmed customer-list
access and cross-location/cross-dealer 404 responses. Both npm and NuGet audits reported no known
vulnerabilities. A `glob` 14.0.6 override removes the two moderate advisories inherited through Testcontainers' archive
dependencies; archive glob expansion and exclusions were checked against the upgraded dependency. Nx's shared inputs
now include runtime pins, the root package manifest, the .NET SDK, central build/package properties and tool manifest,
so central upgrades invalidate its cache.
The root-wide `bun fmt --check .` still flags the two **unchanged** prototype HTML files under
`docs/prototypes/ACME-129/`; affected-project and changed-file formatting checks pass.

The development startup and individual .NET rebuild were also exercised. A macOS source-watch feedback loop was
found: copying migrations emits rename notifications for the unchanged source directory. The watcher now ignores
those directory notifications unless its modification time changes. A live probe verified that actual source edits
and migration-directory additions/removals each rebuild once, without continuous rebuilds. The development stack then
reported all 15 resources healthy and passed the dealer/location isolation smoke checks.

## How to measure

```bash
bun run start:prod --load-test                              # 4 dealership-api copies; DEALERSHIP_API_INSTANCES=<n> for another count
bun run sql:top --reset                                     # count the database's statements afresh
bun run load-test --rate 800 --seconds 30                   # one rate per run
bun run sql:top                                             # which statements took the database's time
bun run trace-breakdown --seconds 60                        # where requests waited, from the traces
```

- **On mains power, with little else running.** On battery, macOS slows every core; a laptop that is swapping stalls
  every process at once (seen as `pg-pool.connect` waits in `trace-breakdown`). Either makes runs incomparable.
- **Run each rate at least twice:** the first after a restart reads a cold database.
- **Compare CPU per request, not only p95:** the tail on a shared laptop moves with whatever else runs.
- `start:prod --load-test` keeps one request's trace in ten, as production would; the per-address limits are lifted,
  because the test comes from one address.

## Native batches in the real application (28 Nov 2026)

**Follow-up:** the [matched read-pool experiment](#matched-read-pool-follow-up) below did not reproduce the slowdown.
The initial HTTP comparison in this section changed pool allocation as well as driver mode, so it cannot establish
that the native driver itself is slower.

The feature branch now integrates native atomic batches into **customer detail and part detail HTTP handlers**.
Customer detail batches scope setup and its row query; part detail batches scope setup, the stocked part and photos.
Both still require a selected location and use the existing RLS policies. Other handlers, owner-scoped searches,
saves, idempotency and export streaming retain their existing `pg` units of work. This is an optional service path,
not a complete driver migration.

`DATABASE_READ_DRIVER=pg` is the default and rollback switch. To exercise the integrated path:

```sh
bun run stop
DATABASE_READ_DRIVER=native bun run start:prod --load-test
bun run load-test --rate 600 --seconds 30 --target-p95 300
```

Restart with `DATABASE_READ_DRIVER=pg bun run start:prod --load-test` to compare or roll back. Aspire forwards this
setting to every API replica. The total default connection budget stays at 12 business connections plus two controls
per replica: native mode reserves two of the eight read connections for batches, leaving six for legacy reads and
four for saves. With only one read connection configured, the factory retains the legacy path. The batch callback
builds queries without executing them; the factory owns the whole read-only transaction.

The production integration preserves microseconds with `temporal: "string"`, supplies the request's abort signal to
all lazy native pool queries, enforces a cumulative connection wait and returns abandoned late leases unused. The
native pool waits for cancellation settlement before reusing a connection. Database statement timeouts still apply.
It emits a batch span and parameterized SQL spans under the HTTP trace, without logging argument values.

Verified in the running production-mode stack:

- Sam/Northside, Rita/Westgate and Tom/Central received identical parsed JSON values for the same customer and part
  IDs through both driver modes. Another location/dealer's Northside customer ID returned 404.
- All 53 browser tests passed in native mode, including the existing save, photo and export flows.
- A captured telemetry sample contained 217 batch spans and 961 native query spans. Every native query's parent was
  its batch in the same trace; every batch's parent was present in its HTTP request trace.
- Real-Postgres tests cover concurrent scope reuse, deleted-row filtering, exact timestamp precision, read-only
  enforcement, running-batch cancellation, clean reuse after cancellation/error, queued cancellation, exhausted-pool
  backpressure and preservation of the connection budget. The shared handler-test setup enables the native path.

### Initial unmatched HTTP results and decision

Both modes used the same updated handlers, four API replicas, large demo dataset, 30-second measured windows and
10-second warm-ups through the gateway, on AC power. `pg` ran 800, 900, 900, 800/s in that order. Native ran 800 and
900/s, then 600/s after the escalation was stopped. Browser tests ran afterward, separately from the load tests; a final pg control at 600/s ran after those tests and a stack restart. The browser suite adds small synthetic fixtures to the bulk dataset.
The native 900/s run also overlapped diagnostic telemetry collection and is recorded as an overload observation,
not a controlled A/B sample. "Busy" (503 backpressure) is separate from the tool's failed/error/timeout count; neither
is a successful answer.

| Mode   | Offered/s | Run     | Answered well | Busy  | Failed/timeouts | p95 ms |
| ------ | --------- | ------- | ------------- | ----- | --------------- | ------ |
| pg     | 800       | 1       | 24,000        | 0     | 0               | 176    |
| pg     | 900       | 1       | 27,000        | 0     | 0               | 111    |
| pg     | 900       | 2       | 14,636        | 1,264 | 11,100          | 10,157 |
| pg     | 800       | 2       | 7,569         | 1,062 | 15,369          | 10,013 |
| native | 800       | 1       | 14,865        | 1,317 | 7,818           | 10,009 |
| native | 900       | 1       | 13,422        | 741   | 12,837          | 10,020 |
| native | 600       | 1       | 17,430        | 570   | 0               | 1,544  |
| pg     | 600       | control | 18,000        | 0     | 0               | 29     |

**The integration works, but this HTTP experiment does not demonstrate a throughput improvement.** The native
600/s run missed the latency target and refused requests as busy; the final pg control at that rate answered all
18,000 requests without refusals/errors, with p95 29 ms. The native configuration therefore regressed in this mixed
workload comparison. The laptop was using about 18.5 GB of swap, and
both driver modes exhibited overload/recovery swings. That prevents attributing all degradation to either driver;
it also provides no reason to enable native mode by default.

In the captured native overload traces, legacy `pg-pool.connect` waits were p50 501 / p95 1,492 ms, while native
batch spans were p50 10 / p95 40 ms. These are different request populations, not a latency speedup comparison.
They identify remaining legacy-pool contention; the static split of the read budget may contribute and needs to be
assessed before wider adoption. Faster batched SQL alone has not raised the mixed HTTP capacity ceiling. Keep `pg`
as the default; native mode remains available for reproducible service-level evaluation. Tenant architecture is unchanged.

## Matched read-pool follow-up

The earlier comparison changed both driver mode and pool allocation. It did not establish that the native driver
itself was slower. This follow-up adds a `pg-split` benchmark control and repeats the same read-only HTTP workload
with matched allocations. The normal `pg` default is unchanged.

| Mode       | General read connections | Dedicated detail connections | Save connections | Control connections |
| ---------- | ------------------------ | ---------------------------- | ---------------- | ------------------- |
| `pg`       | 8                        | 0 (uses general pool)        | 4                | 2                   |
| `pg-split` | 6                        | 2, `pg` sequential reads     | 4                | 2                   |
| `native`   | 6                        | 2, native atomic batches     | 4                | 2                   |

These are per-replica limits; every mode uses four API replicas and the same 14-connection total per replica. In the
matched modes only customer and part detail reads use the dedicated pool; all other paths and their budgets match.
Both matched paths have batch-level tracing; native acquisition now has an explicit pool-wait span, which
`trace-breakdown` classifies as waiting rather than SQL execution.

Each run restarts the full production-mode stack, waits for healthy resources, warms at 600/s for 30 seconds, then
measures another 30 seconds at 600/s. The order is `pg → pg-split → native → native → pg-split → pg` to include reverse
repeats. All runs use 50 sessions, the existing bulk dataset, AC power, one seed (`1179602`) and the same request mix.
No tests, builds or telemetry exports run during measurement; sampled trace exports are collected afterward.

The load tool's new `--seed` option controls request choices and reports a SHA256 fingerprint of the actual generated
workload, including warm-up. Session cookies and cursor HMAC signatures are excluded; user, location, method, path,
cursor payload and body remain included. **All six fingerprints match:**
`dd06a93a047e3bf5b6d26a1434f304e70fbbdf0244685d99fcb0cc4e4e2fdf05`.
All six runs answered all 18,000 measured requests, with no busy responses, errors or timeouts: **108,000 successful
measured requests**, plus the excluded warm-ups.

| Order | Mode       | Good responses | Busy | Failed/timeouts | HTTP p95 ms | HTTP p99 ms |
| ----- | ---------- | -------------- | ---- | --------------- | ----------- | ----------- |
| 1     | `pg`       | 18,000         | 0    | 0               | 36          | 251         |
| 2     | `pg-split` | 18,000         | 0    | 0               | 24          | 90          |
| 3     | `native`   | 18,000         | 0    | 0               | 23          | 55          |
| 4     | `native`   | 18,000         | 0    | 0               | 23          | 52          |
| 5     | `pg-split` | 18,000         | 0    | 0               | 22          | 62          |
| 6     | `pg`       | 18,000         | 0    | 0               | 23          | 60          |

[Machine-readable results](./drizzle-read-pool-comparison.json) preserve each run's exact measurement window in UTC,
request fingerprint, latency, CPU, swap allocation and sampled pool/batch span summaries. The trace sample shows
native detail batches at p95 **2 / 2 ms**, versus **6 / 4 ms** for `pg-split`. Both matched modes' dedicated-pool and
remaining-pool waits report p95 **0 ms** at the CLI's whole-millisecond resolution. Those sampled batch percentiles
are not whole-HTTP percentiles, and the samples differ because traces are sampled at 10%.

**The earlier native regression did not reproduce.** Native and `pg-split` mixed HTTP latency is essentially the
same in these repeats; native reduces the detail batch's elapsed time. The pool split alone did not reproduce the
earlier 600/s stalls either, so it is not a demonstrated explanation for that incident. The earlier overloaded
runs observed real queueing, but their unmatched allocations, unseeded requests, shorter 10-second warm-up and
shared-machine state prevent attributing the slowdown to the driver. Changing those conditions together also means
this follow-up cannot identify exactly which condition caused the old stalls. Allocated swap is not a measurement
of active paging; no paging-rate evidence was collected to establish that as the cause.

This is evidence for functional native batching with comparable mixed-workload latency at **600 offered requests/s**,
not proof of a higher throughput ceiling. Only the two detail endpoints use it; most request paths still use `pg`.
One laptop, one seed and two repeats per mode do not establish a universal performance ranking. Keep `pg` as the
default while evaluating broader adoption and peak-load pool sizing separately.

Reproduce each arm, replacing the driver with `pg`, `pg-split` or `native` in the order above:

```sh
bun run stop
DATABASE_READ_DRIVER=pg-split bun run start:prod --load-test
# After all resources are healthy, in another terminal:
bun run load-test --rate 600 --people 50 --warm-up 30 --seconds 30 --seed 1179602 --target-p95 300
```

The benchmark control has real-Postgres checks for scoped results and microseconds, independent routing while all
six general read connections are held, dedicated-pool exhaustion and late-lease release. The script tests verify
seed repeatability, cursor-signature normalization and classification of native acquisition as pool wait.

Final validation: all 23 fast-gate tasks passed, all 40 script/hook tests passed, and the root script typecheck and lint passed.

## Tenant placement routing (2026-11-29)

[Recorded runs](tenant-placement-comparison.json): local production mode, four pg API replicas, 12 business plus two
control connections per replica, 50 people, seed 1179602, 30-second warm-up and 30-second measurement at 600 requests/s.
All five runs completed 18,000 requests successfully (90,000 total), with no busy or failed responses.

The final implementation, including HTTP cache fencing, measured p50 9 ms / p95 27 ms / p99 70 ms. Baseline p95 varied
from 25 to 400 ms. Intermediate feature builds measured 120 and 29 ms; those runs preceded the cache-fencing audit.
Browser fixtures changed between pairs: fingerprints match baseline-1/feature-1 and, separately,
feature-2/baseline-2/feature-final. The JSON records each measured window and the final runtime source fingerprint.

This establishes successful operation at the offered rate. It establishes neither a throughput ceiling nor a latency
improvement. The first feature run had checkout-wait spikes; sampled catalog requests were at most 3 ms and sampled
request-to-first-pool-span p95 was 1 ms. The cause of the tail spikes was not established. Dedicated-database and native
driver capacity are outside this comparison; two-database behavior is covered by the correctness suites.

### Repeated comparison after company-login changes

[Paired evidence](tenant-placement-paired.json): three concurrent pairs at 300 requests/s per arm had candidate p95 deltas of -0.6%, -0.4% and +1.9%. All 162,000 requests returned, with zero failures and 43 busy responses in the shared final-round spike. Standalone 600 requests/s runs completed all 18,000 requests each, zero busy/errors: baseline p95 29.3 ms, candidate 27.6 ms. The JSON includes the completed overload attempts and operating limits; there is no demonstrated latency regression, speedup or universal p95 guarantee.

## Lower-cost list reads (29 Nov 2026)

[Complete results](performance-800-comparison.json), [implementation and verification](../evidence/performance-800.md).
Three matched 800/s runs per build completed every request successfully. Pooled median latency improved about 7%;
read-transaction starts dropped about 27% over comparable full runs. The clean optimized 1200/s repeat completed all
36,000 measured requests, zero busy/errors, p95 44.9 ms. Baseline already passed 1000/s and 1200/s: this does not prove
a new throughput ceiling or attribute the higher verified rate solely to these changes. All overloads and tail
spikes are recorded, including the unhealthy 1600/s probe. Main/lab application variants remain in place.

## Dedicated dealer database rollout (29 November 2026)

Northwind and City have separate business databases within PostgreSQL 19. Identity, sessions and documents remain
shared. Cutover verifies each table, rebuilds indexes and vacuums/analyzes before activation. Northwind's customer
indexes shrank from 4.04 GB after incremental copy to 2.78 GB, matching the shared control's working set.

The completed DMS reserves 17 business and five control connections per API process (22 total, previously 14).
Northwind has ten reads/four saves; City two reads/one save. Workshop branches retain their existing single-pool
implementation and budget.

Matched local `start:prod --load-test` runs used four APIs, the pg driver, 10% tracing, the same PostgreSQL volume,
fixed fixture replay, seed 1179602, 50 people, 30 seconds warm-up and 30 seconds measured at 800 requests/second.
Both versions ran on battery with idle sleep inhibited; no builds or tests overlapped measurement.

| Run                  | Shared p95 ms | Dedicated p95 ms | Successful requests per version |
| -------------------- | ------------: | ---------------: | ------------------------------: |
| 1                    |        19.337 |           22.388 |                          24,000 |
| 2                    |        19.272 |           21.398 |                          24,000 |
| 3 / dedicated repeat |        21.639 |           21.516 |                          24,000 |
| Median               |        19.337 |           21.516 |                                 |

The three rate-compliant runs per version had no failures. Throughput was preserved; dedicated median p95 was
2.179 ms higher. One intervening dedicated run fell behind its send schedule by 978 ms and returned 110 busy
responses. It is excluded from the rate-controlled comparison and retained alongside every other trial in the
[comparison data](dedicated-dealer-databases.json). Earlier unsuccessful pool/index trials and the sleep-interrupted
verification attempt are also recorded. These figures describe this local test, not mains-powered server capacity.

Functional validation covered the feature, main/workshop and all 13 lab fast gates; real login and company/location
isolation; concurrent exports from both stores, valid downloads and cross-company 404 responses; and browser checks
for customer/part flows and original-quality photo viewing.
