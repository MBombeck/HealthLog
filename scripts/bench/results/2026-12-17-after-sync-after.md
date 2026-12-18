# Benchmark 2026-12-17-after-sync-after

Commit ff71174ec8 with the uncommitted change that became #2128, 2026-12-17T12:35:03.289Z. 1265554 measurement rows on the bench account, 10 measured requests per row after 2 warm-up requests, one at a time. Server: production build, web process, heap ceiling 524 MB. Postgres 18.6, 14 cores, load average 58.3,87.6,65.4 at the end. Idle background: 0 statements/s.

| Request | Mode | n | p50 ms | p95 ms | max ms | statements (median) | statements (max) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| dashboard summary | cold | 10 | 170.7 | 249.5 | 249.5 | 40 | 40 |
| dashboard summary | after sync | 10 | 69.1 | 78.7 | 78.7 | 40 | 41 |
| dashboard summary | warm | 10 | 4.8 | 5.6 | 5.6 | 6 | 6 |
| dashboard snapshot | cold | 10 | 234.5 | 260.2 | 260.2 | 86 | 86 |
| dashboard snapshot | after sync | 10 | 232.7 | 267.2 | 267.2 | 86 | 86 |
| dashboard snapshot | warm | 10 | 6.2 | 7.6 | 7.6 | 9 | 9 |
| derived grid | cold | 10 | 15.9 | 21.1 | 21.1 | 26 | 26 |
| derived grid | after sync | 10 | 17.8 | 20.7 | 20.7 | 27 | 30 |
| derived grid | warm | 10 | 8.7 | 14.5 | 14.5 | 7 | 7 |
| batch ingest 5k (per 500) | write | 10 | 132.4 | 171.6 | 171.6 | 38 | 38 |

The cold rows evicted with a flights-climbed row alone, which the derived grid's per-token cells that name other inputs survive, so the grid's cold numbers here are not fully cold. The two runs ran one after the other on a loaded machine; compare statements, not latency.
