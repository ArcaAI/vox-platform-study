cold start: {'status': 200, 'load_seconds': 37.213, 'already_resident': True, 'wall_seconds': 0.027}
|   N | ok | lat p50 ms | lat p95 ms | lat p99 ms | commit p99 ms | audio s/s | final lag s | keeps up | bar | errors |
|---|---|---|---|---|---|---|---|---|---|---|
|   1 | 6/6 | 820.9 | 1109.1 | 1147.2 | 1153.5 | 1.168 | 0.003 | yes | PASS |  |
|  32 | 192/192 | 1044.9 | 1601.3 | 1757.4 | 1758.3 | 31.568 | 0.002 | yes | PASS |  |
|  64 | 384/384 | 6776.9 | 11772.0 | 12668.1 | 17856.2 | 53.131 | 10.619 | NO | fail |  |
wrote bench.json
