# hope-runtime-models — the shared model-lifecycle contract

Shared model-lifecycle contract for the HOPE in-process Python services (`stt`, `text`,
`guardrail`, `nlp`, `harness`, `tts`).

Last verified: 2026-11-30 against hope-v2@9454ba28f.

Before TASK-529 three structurally identical caches existed with zero code sharing
(stt/guardrail/nlp) and two services had no lifecycle management at all (harness held an immortal
module dict, tts loaded eagerly at boot and never unloaded). This package is the single
implementation of that policy.

It is a CONTRACT, not a framework: one policy engine plus the two optional hooks it needs (metrics
sink, VRAM probe). Service-specific concerns — the stt loader map, the tts pipeline handles, the
harness llama handle — stay in their own services and are passed in as `factory`/`unload`
callables.

## Layout

| Path | What it holds |
|---|---|
| `src/hope_runtime_models/cache.py` | `ModelCache` (asyncio) and `SyncModelCache` (threads), `CacheStats`, `ModelUnavailableError`, `clamp_cache_ttl_seconds` |
| `src/hope_runtime_models/metrics.py` | `MetricsSink`, `NullMetricsSink`, `PrometheusMetricsSink`, `EvictionCount` |
| `src/hope_runtime_models/vram.py` | `make_vram_probe`, `make_vram_info_probe`, `DeviceMemory`, `reset_nvml_detection`, `nvml_device_name` / `nvml_device_uuid` (TASK-1055) |
| `src/hope_runtime_models/devices.py` | `Device` (memory + usage probes, load/unload overlap bookkeeping, `LoadReading`), `gpu_device`, `gpu_devices`, `cpu_device`, `default_device`, `visible_gpu_indices` / `nvml_index_for` / `cuda_index_of` |
| `src/hope_runtime_models/accelerator.py` | `release_accelerator_memory`, `torch_module_bytes`, `torch_reserved_bytes` (torch imported lazily, never required) |
| `src/hope_runtime_models/egress.py`, `egress_transport.py` | SSRF egress guard for tenant-authored URLs (MCP connectors, model endpoints) and the async HTTP transports that pin the validated address (TASK-1150) |
| `src/hope_runtime_models/residency.py` | `CacheResidency`, `AdmissionPolicy` — what a cache needs to take part in residency control |
| `src/hope_runtime_models/residency_agent.py` | `ResidencyAgent` — the residency report and the load / unload / policy verbs |
| `src/hope_runtime_models/residency_api.py` | `build_residency_router` — the `/internal/residency/*` FastAPI routes (imports FastAPI; not re-exported) |
| `src/hope_runtime_models/resolvable.py` | `check_resolvable`/`check_resolvable_many` — network-free, filesystem-only readiness probes (see below) |
| `tests/test_cache_contract.py` | The parameterized conformance suite (both cache classes, all clauses) |
| `tests/test_residency_task1005.py` | The residency agent contract (pinned by `tests/contracts/model-residency-agent.fixture.json`) |
| `tests/test_*_task1055.py` | Device placement, the `measure` hook / `bytes_source` / remeasure guard, unload release, device-report extras (pinned by `tests/contracts/model-residency-task1055.fixture.json`) |
| `tests/test_resolvable_probes_task890.py` | Readiness-probe tests |

## Commands

```bash
conda run -n arcaenv pytest packages/py-runtime-models
```

No root `pnpm` alias exists for this package's own suite; each consuming service's own test run
(`pnpm <svc>:test`) exercises it indirectly too.

## How it works

### Two concurrency skins, one policy

`ModelCache` (asyncio) and `SyncModelCache` (threads) both derive from the same private policy
core, so the eviction order, pin semantics, clamp, `CacheStats`, and metric labels are shared code
— not parallel implementations that can drift. Use `SyncModelCache` only when the consumer is
genuinely synchronous and the load is a blocking CPU/GPU call rather than awaited I/O (the
harness MiniCheck entailer, whose sole call site is a plain `def`, is the motivating case).

```
ModelCache generic over T (factory, *, unload=None, max_size, max_bytes_estimate=None,
              ttl_seconds, time_func=time.monotonic, metrics=None,
              vram_probe=None, estimate_bytes=None, name="model_cache")
  .get(key) -> T          # single-flight per key; failure is NOT cached
  .pin(key) / .unpin(key) # refcounts; pins survive reload; last unpin restarts the idle clock
  .pin_many / .unpin_many
  .evict(key) -> bool     # refuses pinned
  .sweep() -> int         # evict all idle-expired unpinned entries (periodic task)
  .clear() -> int         # teardown; ignores pins
  .stats() -> CacheStats
  .configure(...)         # hot re-configuration from an effective-config refresh
clamp_cache_ttl_seconds(v)  # hard product clamp [60, 3600]

SyncModelCache generic over T, same args  # SAME constructor and SAME method names, all sync:
                            # threading.Lock + a per-key Event for single-flight.
                            # `factory` and `unload` are plain callables — an
                            # async unload hook cannot be honoured (no loop to
                            # await on) and is refused with a warning.
                            # No background task: sweeps lazily on get(), plus
                            # sweep() for the host's own periodic sweeper.
```

Clauses (each has a conformance test in `tests/test_cache_contract.py`, parameterized over BOTH
cache classes so the two cannot drift):

1. **Single-flight** — concurrent `get(k)` performs exactly one factory call; waiters share the result; a waiter's cancellation cannot cancel the shared load (`asyncio.shield`).
2. **Eviction order** — `ttl -> lru -> vram`; every eviction is labelled with its reason.
3. **Pinned entries are never evicted** by any path except `clear()`.
4. **Soft ceiling under all-pinned load** — the cache exceeds `max_size` rather than drop a model in use, and warns. Deliberate; matches prior behavior.
5. **Monotonic injectable clock** (`time_func`) — no wall clock, no sleeps in tests.
6. **Periodic sweep** — `sweep()` releases idle models whose key is never re-requested (the pre-TASK-529 caches leaked these forever).
7. **Hot reconfiguration** — `configure()` applies new clamped limits without dropping resident entries.
8. **Min-residency floor** — an entry is never TTL-evicted younger than `_TTL_MIN_SECONDS` (60s) idle, regardless of settings (anti-thrash).
9. **Every eviction path releases the weights, exactly once** — `unload` is called once per evicted key on ALL SIX paths (explicit `evict`, lazy TTL on `get`, TTL `sweep`, LRU overflow, VRAM pressure, `clear`) for BOTH cache classes.
10. **Identical stats surface** — `stats()` returns the same `CacheStats` field-for-field from both classes, so one Grafana dashboard reads both.

### Model residency (TASK-1005)

The gateway residency controller decides; each service executes through one agent
implemented here and mounted by `apps/stt` and `apps/nlp`
(`GET /internal/residency`, `POST …/load`, `POST …/unload`,
`PUT …/models/{model_ref}/policy`; shapes pinned in
`tests/contracts/model-residency-agent.fixture.json`). Clauses, each tested in
`tests/test_residency_task1005.py`:

1. **`in_flight` is the request/session pin refcount**; an explicit `unload` refuses while it is above zero unless forced (409 `IN_FLIGHT`).
2. **The operator pin (`admin_pinned`) is not a request pin**: it survives idle TTL and is never LRU/pressure-evicted, only `unload`/`clear` drop it. A per-model TTL override rides with it (`set_policy`).
3. **Footprints say how far to trust them** (amended by TASK-1055, see below): with `residency=CacheResidency(...)`, a load's `bytes` is the cache's `measure` hook when it answers, else the device usage delta around the factory call (NVML free memory on a GPU — `pynvml` or, without it, the driver's `libnvidia-ml` through `ctypes`; process RSS on the CPU). A missing probe or a non-positive delta makes it `unknown`; an overlapping load or unload on the same device makes it `estimated` (TASK-1005 reported that as `unknown`). Caches on one device must share one `Device`.
4. **Explicit loads are serialised per device** (409 `LOAD_IN_PROGRESS` for a second model); a second load of the SAME model joins the cache's single-flight.
5. **Admission is off by default.** When on, a load that would breach `headroom_percent` evicts idle unpinned models (`pressure`), then waits up to `max_wait_ms`, then raises `AdmissionRejected` (503 + `Retry-After`).
6. **Metrics**: `model_resident{service,model,device,state}`, `model_resident_bytes`, `model_load_seconds`, `model_evictions_total{service,reason=ttl|lru|pressure|admin|policy}`, and (TASK-1019) `model_load_failures_total{service,model,code}` plus `state="failed"` on `model_resident`, emitted by every process that builds the cache. `model_cache_evictions_total` keeps its three legacy reasons.
7. **Failed loads are state, not silence (TASK-1019 D-8)**: a factory call that raises an `Exception` (not a cancellation) is remembered per key as `LoadFailure{code,message(<=500),at}` and reported as residency state `failed` with `error` (`code` = the exception's own `code` or its class name). It is cleared by the next successful load of that key, `unload(key)` (even when nothing was resident; the agent answers `not_loaded`) or `clear()`; it is never persisted, so a restart re-observes.

### Device placement and honest memory (TASK-1055)

Shapes: the `python` block of `tests/contracts/model-residency-task1055.fixture.json` (all new
fields optional; an absent `device` keeps TASK-1005 behaviour).

1. **Device ids are `cuda:<i>` (the i-th GPU THIS process's CUDA sees) or `cpu`.** `gpu_devices()`
   returns every placeable GPU in CUDA order; `visible_gpu_indices()` / `nvml_index_for()` map
   `cuda:<i>` to the NVML index behind it through `CUDA_VISIBLE_DEVICES` (NVML ignores that
   variable, CUDA does not). `load` / `unload` take an optional `device`; the service's `Planner`
   answers with a cache bound to that device or raises `DeviceUnavailable` (400
   `DEVICE_UNAVAILABLE`). The same model on two devices is two report entries.
2. **`devices[]` carries `index` (NVML), `name`, `uuid` and `process_bytes`.** `name` / `uuid` come
   from `nvml_device_name` / `nvml_device_uuid` (None on any failure — a report never fails on
   them); the gateway matches `uuid` against DCGM's `UUID` label. `process_bytes` is
   `torch.cuda.memory_reserved(<cuda index>)`, read ONLY when torch is already in `sys.modules`
   and CUDA is initialised in this process (a report never imports torch); None otherwise and
   always for `cpu`.
3. **`measure=` sizes a loaded instance** (`ModelCache(..., measure=torch_module_bytes)`): a
   positive int it returns is the footprint, `bytes_source` `measured`, and wins over the device
   delta even when loads overlapped. `None`, a non-positive value or a raise falls back to the
   delta. A hook that raises never fails the load (logged at warning).
4. **`bytes_source` ∈ `measured | estimated | unknown`.** `measured` = the hook, or a clean,
   serialised per-device delta; `estimated` = a polluted (overlapping) delta, or a distrusted
   remeasure (5); `unknown` = nothing to report. Only `measured` readings become the admission
   footprint and the `model_resident_bytes` gauge.
5. **Remeasure guard.** A `measured` reading below 50 % of the last trusted footprint for that key
   is logged at warning (`<cache>.measurement_distrusted`), reported `estimated`, and NOT stored:
   admission keeps the larger, trusted value. A reading at or above 50 % replaces it.
6. **Unloads hand the memory back before they close.** Per evicted entry, on every eviction path:
   the service's `unload` hook → the cache drops its own references (and the agent holds none) →
   on a `gpu` device `release_accelerator_memory(device.id)` (gc, then torch `synchronize` /
   `empty_cache` / `ipc_collect` on that device; off the event loop in `ModelCache`) →
   `Device.end_unload`. The next load therefore measures from a clean baseline. A `cpu` device or
   a cache without residency never calls it. The hook still owns dropping the SERVICE's own
   references (weight registries, `shutdown()`): the release cannot free what is still referenced.

### Model readiness probes (`resolvable.py`, TASK-890)

The gateway used to measure a self-hosted model's usability from `AiModel.availability` alone — a
fact about the `hope-models` MinIO bucket. But nothing on the serving path reads that bucket for
rows resolved through `source_uri` (e.g. `apps/stt` through its HuggingFace cache, `apps/nlp`
through `HF_HOME`), so 21 of 33 catalogue rows reported "unusable" while the process serving them
already had the weights on disk. `check_resolvable`/`check_resolvable_many` answer the question the
bucket cannot: the SERVING PROCESS's own verdict, read-only and network-free. Rules it keeps:

- **Never fetch, and never call the hub.** Every branch is a bounded filesystem read; the
  HuggingFace branch resolves the cache layout by hand
  (`models--<org>--<name>/refs/<rev>` to a commit hash, then `snapshots/<sha>/`) rather than
  calling `snapshot_download` — a readiness probe that downloads multi-gigabyte weights is a denial
  of service wearing a health check.
- **Never guess.** An unrecognized scheme is `unsupported`, not "probably fine". A
  package-provided library (`PACKAGE_PROVIDED_LIBRARIES`) is resolvable only if the package
  actually imports.
- **Never walk.** No `scan_cache_dir`, no recursive descent.

The gateway asks each service by `servedBy`; the service answers about ITS OWN filesystem; the
readiness sweep folds the answer in. An unreachable service stays `unknown`, never guessed.

### Consuming it
The package is a `uv` workspace member. Add to a service `pyproject.toml`:

```toml
dependencies = ["hope-runtime-models"]

[tool.uv.sources]
hope-runtime-models = { workspace = true }
```

then run `uv lock` at the repo ROOT.

## Gotchas

- The package is deliberately DEPENDENCY-FREE (`dependencies = []` in `pyproject.toml`) — it is
  imported by every Python service, so any dependency it declared would be forced onto all of them
  and would have to co-resolve inside the single root `uv.lock`. Prometheus metrics and the NVML
  probe are injected by the host service (`metrics.py`/`vram.py`), never imported directly here;
  `pynvml` stays an optional extra, never a base dependency.
- Docker builds copy this package's source in build layer 1 (before `uv sync --no-install-project`)
  because `--no-install-project` skips only the TARGET package, not its workspace path
  dependencies — see `docs/operations/inference/model-retention.md`.
- A readiness-probe branch that calls a library function "just to check" instead of a bounded
  filesystem read reintroduces the exact denial-of-service failure mode TASK-890 fixed.

## Used by

`apps/{stt,text,guardrail,nlp,harness,tts}` (`pyproject.toml` dependency `hope-runtime-models`; `vllm` does not use it).

## Related

- [`06-python-services.md`](../../.claude/rules/06-python-services.md) — the six Python services this package's cache and probes serve
