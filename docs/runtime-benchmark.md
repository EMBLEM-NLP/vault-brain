# Runtime baseline for issue #14

After installing dependencies with `npm ci`, run the benchmark from the repository root.

```sh
node scripts/benchmark-runtime.mjs
```

The command prints one environment record followed by six JSON lines, three per size.
Each trial starts a new Node process and creates a temporary synthetic vault with
one outgoing wikilink and a Setup heading per page. The script removes each
vault after its trial. Use a machine with available temporary disk space.

## What each trial checks

- Cold load measures the first `loadVault` in a fresh process. It includes parsing
  and graph construction. Imports, fixture creation and Node startup are outside
  that interval. The OS may cache the newly written files.
- Open covers loading the SQLite binding, opening the database and creating the
  schema. Full measures `indexVault` against that empty database.
- Every hundredth page gains a unique revision marker. Reload measures the next
  `loadVault`. Incremental measures only the subsequent `indexVault`.
  Add reload and incremental for the combined cost with the database already open.
- Assertions check database row counts, exact numbers updated, zero removals,
  and retrieval of the first edit. Each of 100 deterministic post-update queries
  checks both expected IDs in BM25 order. Percentiles use nearest rank and include
  statement preparation. The narrow two-match queries do not represent broad
  searches, concurrent sessions or MCP latency.
- Peak RSS is process-wide, including fixture generation, both loads and both
  index operations. Shared-host scheduling can affect the times.

## Medians of three trials per size

| Notes | Cold load (ms) | Full index (ms) | Reload (ms) | 1% index (ms) | Peak RSS (MiB) | Query p50 (ms) | Query p95 (ms) |
| ----: | -------------: | --------------: | ----------: | ------------: | -------------: | -------------: | -------------: |
|  1000 |         1031.8 |           613.3 |       839.2 |          33.2 |          110.2 |         0.0736 |         0.3131 |
| 10000 |         6073.7 |         44015.4 |      3380.7 |        1230.9 |          157.1 |         0.0865 |         0.4118 |

## Raw results

Engine revision `70e0c47`. Elapsed times are in milliseconds and peak RSS is in KiB.

```jsonl
{"node":"v22.24.0","sqliteBinding":"9.6.0","tsx":"4.22.4","platform":"linux 6.18.64 x64","cpu":"AMD EPYC 9V74 80-Core Processor","parallelism":9,"memoryMiB":9967}
{"count":1000,"run":1,"sqlite":"3.45.3","coldLoadMs":1000.4716,"openMs":15.9288,"fullMs":471.9246,"reloadMs":550.0112,"incrementalMs":32.5815,"p50Ms":0.0736,"p95Ms":0.3073,"peakKiB":114744}
{"count":1000,"run":2,"sqlite":"3.45.3","coldLoadMs":1413.175,"openMs":19.9553,"fullMs":613.3376,"reloadMs":1154.4554,"incrementalMs":78.9792,"p50Ms":0.1069,"p95Ms":0.4395,"peakKiB":112844}
{"count":1000,"run":3,"sqlite":"3.45.3","coldLoadMs":1031.7816,"openMs":10.1464,"fullMs":652.4249,"reloadMs":839.1794,"incrementalMs":33.1948,"p50Ms":0.0736,"p95Ms":0.3131,"peakKiB":112288}
{"count":10000,"run":1,"sqlite":"3.45.3","coldLoadMs":9143.8668,"openMs":12.8365,"fullMs":47520.4835,"reloadMs":3380.674,"incrementalMs":929.8895,"p50Ms":0.1208,"p95Ms":0.4171,"peakKiB":162228}
{"count":10000,"run":2,"sqlite":"3.45.3","coldLoadMs":4395.2394,"openMs":9.6621,"fullMs":44015.3986,"reloadMs":6603.0267,"incrementalMs":1644.7507,"p50Ms":0.0865,"p95Ms":0.4118,"peakKiB":156248}
{"count":10000,"run":3,"sqlite":"3.45.3","coldLoadMs":6073.6898,"openMs":8.8239,"fullMs":37937.5606,"reloadMs":2846.5716,"incrementalMs":1230.9482,"p50Ms":0.0731,"p95Ms":0.1964,"peakKiB":160868}
```
