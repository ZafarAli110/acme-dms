# Lower-cost list reads at 800 requests/s

The customer and parts lists opened an extra request-scoped transaction after their first reads. Customer lists now
read their bounded page IDs and rows using one unit of work. Parts lists read rows and thumbnails using one unit of
work; owner-scoped searches still find IDs separately, then reread rows and thumbnails under the request role.
Thumbnail queries fetch only part/document IDs, avoiding unused photo audit/timestamp mapping.

No response caching, freshness trade-off, data-size reduction, driver switch, connection-budget increase or tenant
filter relaxation is used. The patch applies to final's existing query paths and does not copy final features into main/labs.

## Measurement

[All 12 completed runs](../benchmarks/performance-800-comparison.json): existing bulk data, four API processes, the pg
driver, .NET Release, 10% tracing, seed 1179602, 30-second warm-up and 30-second measurement. No tests/builds overlapped
measurement. Workload fingerprints match for each offered rate. More sessions at higher rates retain the 20/s per-user
limit. The reverse controls temporarily ran the unchanged 8d356f1 source; optimized source was restored afterward.

| Variant/run           | Offered/s | Sessions |  Good | Busy | p50 ms | p95 ms |
| --------------------- | --------: | -------: | ----: | ---: | -----: | -----: |
| baseline-1            |       800 |       50 | 24000 |    0 |    9.4 |  223.6 |
| baseline-2            |       800 |       50 | 24000 |    0 |    9.1 |   20.4 |
| optimized-1           |       800 |       50 | 24000 |    0 |    8.6 |   27.0 |
| optimized-2           |       800 |       50 | 24000 |    0 |    8.5 |   21.0 |
| probe-1000            |      1000 |       75 | 30000 |    0 |    9.7 |   29.5 |
| baseline-3            |       800 |       50 | 24000 |    0 |    9.3 |   24.4 |
| baseline-1000         |      1000 |       75 | 30000 |    0 |   10.9 |   31.0 |
| optimized-3           |       800 |       50 | 24000 |    0 |    8.7 |   21.8 |
| optimized-1600        |      1600 |      120 | 47878 |  122 | 3082.1 | 3843.2 |
| optimized-1200        |      1200 |       90 | 35998 |    2 |   12.7 |  233.5 |
| baseline-1200         |      1200 |       90 | 36000 |    0 |   16.6 |  208.1 |
| optimized-1200-repeat |      1200 |       90 | 36000 |    0 |   11.8 |   44.9 |

Across all three 800/s repeats per variant (72,000 requests each), pooled median latency fell from 9.25 to
8.61 ms (7.0%). Every 800/s request succeeded. Ordinary customer/parts lists use one scoped
transaction instead of two, verified by integration tests. Comparable full-run PostgreSQL read-transaction starts fell
from 81,113 to 59,277 (26.9%); counters include setup and warm-up, not just the measured window.

The updated build also completed the clean 1200/s repeat with all 36,000 requests successful and p95 44.9 ms. The baseline
already completed 1000/s and 1200/s, so these rates do not establish a new throughput ceiling or a capacity gain caused
by this patch. Tail latency varied on the shared laptop: the first baseline 800/s run had a pool-wait burst, the first
optimized 1200/s probe had two busy responses after overload, and 1600/s had busy responses and multi-second tails.
All results are retained. The demonstrated gain is lower per-request work and lower median latency, not a blanket p95 claim.

## Verification

- Two new tests failed against the baseline's extra checkouts, then passed with the implementation. The parts test also
  checks that owner-search IDs remain separate from request-role row/thumbnail reads.
- All 23 affected gate tasks passed, including 361 dealership tests. Existing query-plan, keyset/null ordering,
  dealer/location/deleted-row isolation, cancellation, tenant routing and photo-selection regressions pass.
- All 16 targeted browser tests passed: customers, parts and photo layout, including paging, sorting, editing,
  thumbnail display and stock-value refresh. No screens or wire DTOs changed.

- Normal development mode restored: all 15 resources healthy; sam, rita/Westgate and tom read requests returned 200, and sam's customer returned 404 for both other locations/company contexts. No error traces appeared after restore. The temporary load harness was removed.
