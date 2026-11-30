# apps/stt — Speech-to-Text service

Purpose: Python/FastAPI service (package `stt`) providing live streaming
transcription, batch transcription, voice activity detection and speaker
diarization for the HOPE platform. The gateway (`apps/api`) fronts every route;
browsers reach transcription and streaming only through it. Batch jobs run on a
separate Dramatiq worker process (`pnpm stt:worker:dev`); a Temporal batch worker
(`stt.temporal_batch_worker`) also exists.

Last verified: 2026-11-30 against hope-v2@9454ba28f.

## Port & entry point

| | |
|---|---|
| Port | `8861` (`STT_PORT`, alias `PORT`) |
| API entry | `src/stt/main.py` (`stt.main:app`); `pnpm stt:dev` |
| Batch worker | `src/stt/worker.py` (Dramatiq, `pnpm stt:worker:dev`); `src/stt/temporal_batch_worker.py` (Temporal, polls `stt-batch-<pool>`, `STT_BATCH_TEMPORAL_POOL`) |

## Layout

```
apps/stt/
|-- src/stt/
|   |-- main.py                # create_app() + lifespan (FastAPI entrypoint, `stt.main:app`)
|   |-- worker.py               # Dramatiq worker entrypoint (`stt.worker`)
|   |-- temporal_batch_worker.py # Temporal batch-STT worker entrypoint
|   |-- core/
|   |   |-- config/settings.py  # Settings (pydantic-settings, no env_prefix)
|   |   |-- control_plane.py    # Settings field -> control-plane registry key map
|   |   |-- middleware/auth.py  # ServiceAuthMiddleware (X-Service-Token)
|   |   |-- messaging/           # Dramatiq broker setup
|   |   `-- storage/            # MinIO / S3 / Azure Blob client
|   |-- pipeline/spec.py        # ResolvedAsrSpec — the gateway-resolved runtime contract
|   |-- processors/             # (kind, name) engine registry (registry.py, asr_capabilities.py, asr_engines.py)
|   |-- vad/                    # Silero VAD v5 (ONNX), streaming + batch
|   |-- diarization/            # Pluggable speaker embedding + in-memory, session-scoped tracking
|   |-- punctuation/             # Cadence-Fast punctuation restoration (direct transformers loader)
|   |-- streaming/               # Session manager, engine switch (fallback), Redis Streams transport
|   |-- transcription/          # Batch service, Dramatiq actor, temporal/ (workflow + activities)
|   |-- health/ postprocessing/ residency/ storage/ # health routes; disfluency/overlap/lexicon; model residency; blob paths
|   |-- voice_profile/           # Voice-profile embedding extraction (enrollment, gateway-driven)
|   `-- models/                 # Model loaders (HF, ONNX, Azure Speech, NeMo, ggml, Azure Foundry)
|-- tests/{unit,integration,e2e,live,helpers}/
|-- docker/{Dockerfile,Dockerfile.apple,cuda-preflight.py}
|-- Makefile                    # local conda-based setup/test/lint targets
`-- pyproject.toml
```

> **Speaker identity & persistence.** Diarization is **in-memory and
> session-scoped**: within a consultation a `SpeakerTracker` assigns and
> matches speakers with no external vector store. **Cross-session** speaker
> identity lives in the gateway's voice profiles: the gateway resolves the
> user's ENROLLED profiles for the agent's embedding model and pushes them on
> the session-create body (`voice_profiles`) or the batch message, and
> `diarization.preseed.seed_voice_profiles()` registers them. This service has
> no database connection (TASK-1006) and no Qdrant-backed speaker store.

## Run (dev / test / lint)

| Command | Effect |
|---|---|
| `pnpm stt:setup` / `:cpu` / `:apple` / `:gpu` | Install this service into conda env `arcaenv` for the given platform |
| `pnpm stt:dev` | `scripts/dev-service.sh stt` — uvicorn on `:8861` |
| `pnpm stt:dev:watch` | Same, with reload |
| `pnpm stt:worker:dev` | `scripts/dev-service.sh stt-worker` — the Dramatiq worker process |
| `pnpm stt:test` | `pytest apps/stt/tests/` |
| `pnpm stt:test:unit` / `:integration` / `:e2e` | Scoped pytest runs |
| `pnpm stt:test:cov` | With coverage |
| `pnpm stt:lint` / `:lint:fix` | ruff |
| `pnpm stt:typecheck` | mypy |
| `pnpm stt:format` / `:format:check` | black |

Local alternatives (from `apps/stt/`, conda env `arcaenv` active): `make lint`,
`make format`, `make type-check`, `make quality` (all read `src/` and `tests/`
directly). The Makefile's `docker-test-*` and `dev-up`/`dev-down` targets
reference `docker/docker-compose.dev.yml` / `docker/docker-compose.test.yml`,
neither of which exists in this directory — do not use them. For local
infrastructure use the monorepo root's `pnpm infra:dev:up` / `pnpm
infra:test:up` (`09-infrastructure-devops.md`).

Installing ML dependencies: `pip install -e ".[ml,dev,test]"` (CPU/Apple
Silicon) or `".[ml-gpu,dev,test]"` (NVIDIA CUDA) from `apps/stt/`, inside
`arcaenv`. `pyannote.audio` 4.x hard-pins `torch==2.8.0`/`torchaudio==2.8.0` —
do not upgrade torch past 2.8.x while it is installed.

## Configuration

Bootstrap env only: `REDIS_URL`, `MINIO_*`, `API_GATEWAY_URL`, `API_GATEWAY_KEY`, `INTERNAL_ACCESS_TOKEN`, `HUGGINGFACE_CACHE_DIR`. Everything else is control-plane / `AiProviderConnection` owned (see "How it works"). `.env.sample` is generated by `pnpm env:sync`.

## How it works

Dependencies: the gateway (spec resolution, effective config, `/internal/stt/*`), Redis (streams, broker, config invalidation), MinIO/S3 (audio), Temporal (batch workflow, optional), vLLM ASR pool (`apps/vllm`, via a `vllm` connection entry).

**Selection arrives from the gateway, and nothing else selects (TASK-861,
TASK-1006).** Every streaming session and every batch job carries a
`ResolvedAsrSpec` (`src/stt/pipeline/spec.py`, the pydantic mirror of
`packages/types/src/asr-spec.ts`, parity-pinned against the committed fixture
`tests/contracts/resolved-asr-spec.fixture.json`) with the ASR/VAD/denoise/
diarization/embedding models already resolved to a local path, format and
compute type, plus decoding parameters and the fallback chain
(`AsrSpecFallback`). `session_manager` and the batch worker build their
callables from the spec; the session is keyed on the spec's `runtimeKey` (the
ASR Agent version id). A session create or a batch job WITHOUT a spec is refused
by name (`RESOLVED_SPEC_REQUIRED`): the pre-agent `pipeline_id` path, its
`PipelineConfigReader` and the optional read-only Postgres connection behind it
were removed by TASK-1006, so this service has no database connection at all.
The Dramatiq `transcribe_file` actor keeps its positional arity — the old
`pipeline_id` / `fallback_pipeline_id` slots are dead and ignored — so a message
queued before the change still binds and is failed by name.

**`Settings` carries no `env_prefix`.** Every field resolves to its bare
uppercased name (`PORT`, `HOST`, `DEBUG`, `LOG_LEVEL`, `REDIS_URL`, ...);
several fields also accept an `STT_`-prefixed alias first (e.g. `STT_PORT`
before `PORT`). Default port is `8861`.

**Most tuning knobs are control-plane-owned, not real env vars.** VAD
thresholds, worker thread/retry counts, diarization device, punctuation
device/cache-dir/max-length, and the model-cache size/TTL are declared as
`Settings` fields with a `moved_alias(...)` validation alias — a dead name
like `VAD_THRESHOLD__MOVED_TO_CONTROL_PLANE` — so the bare env var no longer
binds. Their real value is pulled once at boot from the gateway's
effective-config route (`refresh_settings_from_control_plane`,
`core/runtime_limits.py`) and kept fresh by a Redis pub/sub invalidation
listener (`arca:config:invalidate`), not by polling. Bootstrap-only real env
vars still worth setting locally: `REDIS_URL`, `MINIO_*`,
`API_GATEWAY_URL`, `API_GATEWAY_KEY`, `INTERNAL_ACCESS_TOKEN`,
`HUGGINGFACE_CACHE_DIR`.

**No cloud ASR engine has an env var.** Azure Speech, Azure AI Foundry, Sarvam
and OpenAI are BYOK: the key, region/endpoint/base URL, and whether the engine
is available at all come from the tenant's `AiProviderConnection` row (or the
SYSTEM row as the platform default). `HUGGINGFACE_TOKEN` moved the same way,
to the `model-registry:huggingface` connection — its `Settings` field carries
a dead validation alias and `populate_by_name` off, so no env var can
re-open it.

**Inbound auth.** `ServiceAuthMiddleware` (`core/middleware/auth.py`) requires
`X-Service-Token` on every route except `/metrics`, `/api/v1/docs`,
`/api/v1/redoc`, `/api/v1/openapi.json`, `/api/v1/health(/live|/ready)` and
`/api/v1/live`, `/api/v1/ready`. The accepted token is the single shared
`INTERNAL_ACCESS_TOKEN`; empty => auth bypassed, but only in a local/dev
environment. A deployed process with no token configured logs an error at
boot and rejects everything non-exempt.

**Engine registry.** Registry name -> runtime, from
`processors/asr_capabilities.py`. Engine names are `AiModelFormat` values
lowercased, so YAML/spec engine strings and registry keys are one vocabulary:

| Registry name | Runtime | Notes |
|---|---|---|
| `faster_whisper` | CTranslate2 | Fast CPU/CUDA Whisper, batch + stream |
| `onnx` / `onnx_optimum` | ONNX Runtime | Offline CPU/GPU (`optimum` adds streaming) |
| `whisper_cpp` | ggml (pywhispercpp) | GGUF, CPU/Metal/CUDA offline |
| `safetensor` | PyTorch/Transformers | CUDA/MPS/CPU HF models |
| `nemo` | PyTorch (NeMo) | Parakeet, CUDA GPUs |
| `parakeet_cpp` | ggml quantized | CPU/Metal/CUDA Parakeet |
| `azure_speech` | REST/WebSocket | Cloud, BYOK |
| `azure_foundry` | Cloud (batch) | Azure AI Foundry (MAI), BYOK |
| `sarvam` | REST | Indic languages + English, BYOK |
| `openai` | REST | `gpt-4o-transcribe` family, BYOK |

**Per-tenant BYOK + fallback.** `azure_speech`, `sarvam` and `openai` accept a
per-tenant credential override (`provider_overrides`, keyed by
`azure-speech`/`sarvam`/`openai`): the streaming session-create request
carries it in-memory (never persisted/logged), and the Dramatiq batch worker
pulls it via the gateway's `GET /internal/stt/provider-overrides`
(`core/effective_config.py`). A tenant's `ResolvedAsrSpec.fallback` names a
one-way fallback engine; `streaming/engine_switch.py`'s `EngineSwitchController`
swaps a live session onto it on a classified outage (auth/quota immediately,
transient after N consecutive failures) or a manual
`POST /internal/streaming/sessions/{id}/switch`, publishing a `status`/
`provider_switched` result on the session's result stream. `transcribe_file`
re-dispatches once onto the fallback within the same Dramatiq attempt.

**Diarization backend.** Embedding + in-memory clustering
(`pyannote/wespeaker-voxceleb-resnet34-LM`, 256-dim, or SpeechBrain
ECAPA-TDNN, 192-dim, selected by a `speechbrain/*` model id) is the only
backend: `ResolvedAsrSpec.audioFrontEnd.diarization.backend` accepts `embedding`
alone, and a spec naming anything else is refused, never coerced. The self-hosted NeMo Streaming Sortformer backend was retired by
TASK-980 — its checkpoint was a code literal no agent could select, and the
production image carries no NeMo to run it.

**Punctuation restoration (Cadence).** `punctuation/cadence_fast.py` loads
`ai4bharat/Cadence-Fast` directly via `transformers` under the exact model
name `cadence-fast` — the `cadence-punctuation` wrapper package (selected by
the legacy names `Cadence` / `Cadence-Fast`) cannot load under the pinned
transformers 5.x, so a session whose agent binds a punctuation model under
any name other than the exact `cadence-fast` string silently gets no
punctuation restoration rather than an error. Enable/placement/cache-dir are
control-plane- or agent-owned, not a single global env flag.

**vLLM pool: finals first (TASK-1176).** Every request `streaming/vllm_asr.py` sends to
`POST {base_url}/audio/transcriptions` carries `X-Hope-Decode-Kind`: `partial` for a
live partial decode, `batch` for every window of a batch (file) transcription, `final`
for everything else (live finals, every window of a split final). Any other value is
sent as `final`. The streaming worker marks its engine call with `decode_kind_scope`;
an unmarked call is a final. Two optional fields on the `vllm` connection entry bound
the caller, per pool: `max_concurrent` (M, a number whose integer part is at least 1;
anything else means unbounded) and `reserved_for_finals` (R, integer >= 0, anything
else is 0, clamped to M - 1).

- **M unset** (every environment today): no limiter, nothing skipped, whatever R says.
- **M set**: at most M requests in flight to the pool. A partial goes out only if a slot
  is free right now, no final is waiting for one, and partials hold fewer than M - R
  slots; otherwise it is **skipped**: not sent on this attempt (a partial is never
  queued for a slot), not an engine failure (no `CloudASRError`, no engine-switch count,
  nothing published, debug log only). The next partial tick may succeed. A final waits
  for the next free slot, in arrival order, and is never skipped; a batch window is
  admitted exactly like a final (its own slot set or the lowest priority is a later
  lane). A retrying request still frees its slot while it backs off; a partial that
  finds no room when it re-enters after the backoff was sent once, and is counted as
  `reason="retry_no_slot"`.
- **While any final waits for a slot, every partial on that process and pool is
  skipped.** That is the intended "finals first": under steady final queueing, live
  tentative text stops until the queue clears.
- The bound is **per speech-service process and event loop**, so it multiplies with
  replicas: N replicas may hold N x M requests on the pool.
- Series: `stt_streaming_partials_skipped_total{pool,reason}` (`no_slot`,
  `retry_no_slot`) and `stt_vllm_slot_wait_seconds{pool,decode}` (`partial`, `final`,
  `batch`). The slot wait is sampled once per ATTEMPT and per WINDOW, after the slot is
  taken (about 0 when unbounded), so its `_count` is not a number of decodes, and a wait
  ended by cancellation is not recorded. A partial split into several windows would
  count one skip per window; that is not reachable today (a partial is one window).
  `pool` is the connection host up to its first dot (`hope-vllm-asr`), never a URL or
  port. Do not set M or R on an environment before the TASK-1174 scale and capacity
  rules read these two series (ticket README §13.3).
- **Span per engine attempt (W-35).** Each HTTP attempt to the pool runs inside a
  `stt.vllm.transcribe` span (CLIENT) with exactly `stt.vllm.pool`, `stt.vllm.decode`,
  `stt.vllm.attempt` (0-based), `stt.vllm.model`, `stt.vllm.audio_seconds` and, when a
  response arrived, `http.response.status_code`. Never text, audio, prompt, tenant,
  session or URL among THIS span's attributes; the exception is not recorded on it (a
  transport failure is an ERROR status carrying the exception class; a cancellation leaves
  it unset). The slot wait is outside it and a skipped partial creates none. The
  `traceparent` is taken inside the span, so it is an ancestor of the pool's span; with
  `hope_obs`' httpx auto-instrumentation on, httpx's own client span (with its own
  attributes) sits in between. Tracing off: the no-op tracer forwards a caller's
  `traceparent` unchanged and sends none otherwise.
- **Late audio (W-36).** `stt_streaming_stream_clock_lag_seconds` (no labels) measures
  lateness that DEVELOPS during a session: with `offset = (wall now - wall at the first
  frame) - (audio seconds fed)`, it records `offset` minus the smallest `offset` seen over
  the last 30 s of AUDIO (`STREAM_CLOCK_WINDOW_S`), clamped at 0, sampled about once a
  second per session from the frame handler. A 10 s stall (finding U-1) reads about 10 s on
  the first frame after it and decays as the burst is consumed; a stall of any length is
  seen, because the window advances only with audio. It cannot see a constant offset
  (frames late from the first one), and a permanent step (audio the client dropped for
  good, no seq gap) or a slow client-clock drift stops counting within the window instead
  of being carried for the rest of the session. The anchor and window are reset on capture
  pause and on resume (the gateway drops paused audio itself), on a seq gap, and for a
  recovered session. `stt_ingest_lag_seconds` only covers gateway to STT.
- **Temperature (F-1).** The form field `temperature` is the agent's resolved
  `decoding.temperature` (the base rung of `InferenceConfig.temperature`), clamped to the
  route's [0, 1] (an infinity clamps, NaN sends `0`); a spec without one sends `0`, as
  before. Live and batch paths alike.

### API surface
Health lives under `/api/v1`; internal, streaming and voice-profile routers
mount their own prefixes. There is no direct transcription route: batch
transcription is the gateway's agent path onto the Dramatiq worker (TASK-1006
removed `POST /api/v1/transcribe` and `POST /api/v1/pipelines/validate`).

| Method | Path | Notes |
|---|---|---|
| `GET` | `/api/v1/health` `/health/live` `/health/startup` `/health/ready` | Health / liveness / startup / readiness |
| `GET` | `/api/v1/ready` `/api/v1/live` | Aliases |
| `GET` | `/metrics` | Prometheus metrics |
| `GET`/`POST` | `/internal/cache/*` | Model cache stats / clear / per-model entry |
| `GET`/`POST` | `/internal/sessions*`, `/internal/streaming/status` | Runtime inventory (service-token gated) |
| `GET`/`POST` | `/api/v1/internal/models/resolvable` | Runtime resolvability probe for the gateway readiness sweep |
| — | `/internal/streaming/*` | Session create / switch / list / delete and related (gateway-only) |
| — | `/internal/voice-profile/*` | Voice profile enrollment (gateway-only) |

## Test-only synthetic ASR engine (TASK-1184, lab only)

`stt.streaming.synthetic_asr` is a stand-in engine for the CPU-only multi-node lab: no model, no GPU,
deterministic text at a configured realtime factor. It exists so resilience experiments (E-2, E-4 to
E-6, E-8, E-13 to E-15) can run live streaming sessions before a GPU is attached.

**It is not a catalogue entry.** It is not an `AiModel` row, not a Prisma `AiModelFormat`, not in any
seed, and no spec can name it (`ModelRef.from_value` does not know it). The only switch is one
deployment variable, set by a lab overlay and by nothing a tenant or admin can reach:

```bash
STT_SYNTHETIC_ASR='{"realtime_factor": 0.1, "jitter_ms": 30, "error_rate": 0.0, "stall_rate": 0.0, "stall_ms": 0, "seed": 0}'
NODE_ENV=development            # the dev overlay's value; the base manifest's "production" refuses
DEPLOYMENT_ENVIRONMENT=lab      # dev | development | test | local | lab
```

| Key | Meaning |
|---|---|
| `realtime_factor` | **Required.** Decode seconds per audio second (`0.1` decodes 4 s of audio in 0.4 s). |
| `jitter_ms` | Uniform extra latency per decode, drawn from `[0, jitter_ms]`. Default 0. |
| `error_rate` | Probability a decode raises `SyntheticAsrInjectedError` (the session sees an engine failure). Default 0. |
| `stall_rate`, `stall_ms` | Probability a decode first stalls for `stall_ms`. A rate above 0 needs a `stall_ms` above 0. |
| `seed` | Makes jitter, error and stall draws reproducible. Default 0. |

With the variable set, EVERY live session on the pod decodes with the synthetic engine, whatever ASR
model the agent's resolved spec names, so the lab runs the real agents and specs. VAD, denoise and
diarization models in the spec still load as usual: give the lab agent a spec without them, or provide
them. Batch is refused by name.

**Refused in production, in four places.** (1) startup (`lifespan`) raises when the variable is set and
`NODE_ENV` or `DEPLOYMENT_ENVIRONMENT` names anything outside dev/development/test/local/lab, so the pod
never comes up; (2) the session load raises instead of quietly using a real engine; (3) building the
engine callable re-checks; (4) the processor-registry spec exists only when the variable is set at import,
so a production `/health` never lists it. An unrecognised environment name counts as deployed. Proof:
`apps/stt/tests/unit/test_task1184_synthetic_asr.py::TestProductionRefusal`.

For a gateway-side load run, point `pnpm load:stt-concurrency` at the lab gateway
([README](../../scripts/load/stt-concurrency/README.md)). Nothing in the driver changes: the engine
selection is entirely on the STT pod.

## Tests

`pnpm stt:test` (`apps/stt/tests/`: `unit/`, `integration/`, `e2e/`, `live/`). Gate ② runs the modules importing the changed file.

## Gotchas

- `pyannote.audio` 4.x hard-pins `torch==2.8.0`/`torchaudio==2.8.0`; do not let
  pip drift either package past 2.8.x while it is installed.
- FFmpeg must be `>=6,<7` — `torchcodec` (a `pyannote.audio` dependency) links
  against `libavutil.58`; FFmpeg 7/8 breaks it. On Apple Silicon the conda
  activation script sets `DYLD_LIBRARY_PATH`; if `torchcodec: Could not load
  libtorchcodec` appears, re-run `conda activate arcaenv` or export it by hand.
- A punctuation model bound under `Cadence` or `Cadence-Fast` (rather than the
  exact string `cadence-fast`) loads the `cadence-punctuation` wrapper, which
  cannot load under the pinned transformers 5.x — text passes through
  unpunctuated with no error surfaced per request.
- `DATABASE_ENABLED` / `DATABASE_URL` / `DATABASE_POOL_SIZE` /
  `DATABASE_MAX_OVERFLOW` are GONE (TASK-1006) — this service reads no database;
  setting them has no effect.
- `HUGGINGFACE_TOKEN` and `DIARIZATION_HF_MODEL_ID`-style env vars are GONE —
  setting them has no effect; the values now come from the resolved spec's
  models and the `model-registry:huggingface` `AiProviderConnection`.
- The legacy Qdrant collection `stt_speaker_embeddings`, if still provisioned
  in an environment, is unused by this service — its absence is not a defect.

## Further docs

- [`06-python-services.md`](../../.claude/rules/06-python-services.md) — FastAPI service conventions, env loading, gateway integration
- [`01-development-workflow.md`](../../.claude/rules/01-development-workflow.md) — layer gates, test placement
- [`apps/api` README](../api/README.md) — the gateway that resolves and injects the spec
- [`apps/vllm` README](../vllm/README.md) — the vLLM ASR pool this service can call
