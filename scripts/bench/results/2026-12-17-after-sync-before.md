# Benchmark 2026-12-17-after-sync-before

Commit ff71174ec8 (main at #2123), 2026-12-17T12:33:31.152Z. 1265554 measurement rows on the bench account, 10 measured requests per row after 2 warm-up requests, one at a time. Server: production build, web process, heap ceiling 524 MB. Postgres 18.6, 14 cores, load average 116.7,98.6,66.1 at the end. Idle background: 0 statements/s.

| Request | Mode | n | p50 ms | p95 ms | max ms | statements (median) | statements (max) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| dashboard summary | cold | 10 | 124.4 | 198.8 | 198.8 | 40 | 40 |
| dashboard summary | after sync | 10 | 110.9 | 139.6 | 139.6 | 40 | 41 |
| dashboard summary | warm | 10 | 14.6 | 19.8 | 19.8 | 6 | 6 |
| dashboard snapshot | cold | 10 | 390.5 | 439.9 | 439.9 | 86 | 86 |
| dashboard snapshot | after sync | 10 | 413.7 | 598.9 | 598.9 | 86 | 87 |
| dashboard snapshot | warm | 10 | 14.6 | 35.8 | 35.8 | 9 | 9 |
| derived grid | cold | 10 | 70.4 | 116.8 | 116.8 | 64 | 64 |
| derived grid | after sync | 10 | 77.3 | 223.4 | 223.4 | 64 | 64 |
| derived grid | warm | 10 | 24.3 | 44.6 | 44.6 | 7 | 7 |
| batch ingest 5k (per 500) | write | 10 | 324.2 | 645.7 | 645.7 | 36 | 37 |

The cold rows evicted with a flights-climbed row alone, which the derived grid's per-token cells that name other inputs survive, so the grid's cold numbers here are not fully cold. The two runs ran one after the other on a loaded machine; compare statements, not latency.
