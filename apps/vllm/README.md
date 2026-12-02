# apps/vllm — HOPE inference shell on vLLM

Purpose: ASR-only (pool `acceptedKinds: ["asr"]`; model families `whisper` and `transcription`) inference tier on vLLM. Package `hope_vllm` (a package named `vllm` would shadow the engine), settings prefix `VLLM_`.

Last verified: 2026-11-30 against hope-v2@9454ba28f.

## Port & entry point

| | |
|---|---|
| Port | `8867` (`HOPE_VLLM_PORT` in `scripts/dev-service.sh`; never `VLLM_PORT`, which vLLM itself reads) |
| Entry | `src/hope_vllm/main.py` (`create_app`, `uvicorn --factory hope_vllm.main:create_app`); `pnpm vllm:dev` |

An OpenAI-compatible, pool-managed inference tier. A client names a registered model
(`model=<slug>`); the shell resolves the slug through the gateway **for the calling tenant**
(tenant row first, then SYSTEM — never another customer), builds one vLLM engine per
resolved row, and serves every request through vLLM's continuous batching. STT keeps
sessions, segmentation, lexicon and metering and sends each ~7 s window here.

Nothing ties a request to a replica: a pool scales out as N identical replicas behind one
k8s Service.

## Run (dev / test / lint)

| Where | How | What you get |
|---|---|---|
| Mac (`arcaenv`) | `pnpm vllm:dev` | the HTTP shell only — `/health/ready` is **503** "vllm is not installed". vLLM is Linux + CUDA only and must **never** be installed into `arcaenv`. |
| Linux + NVIDIA | `docker build -f apps/vllm/Dockerfile -t hope-vllm .` then `docker run --gpus all -p 8867:8867 -e INTERNAL_ACCESS_TOKEN=… -e VLLM_API_GATEWAY_URL=http://<gateway>:8868/api/v1 -e VLLM_POOL=default -v <models>:/mnt/models-bucket:ro hope-vllm` | the real engine |
| Bare GPU VM, no Docker | `cd apps/vllm && uv sync --extra vllm` (Python 3.11, this service's own `uv.lock`), then `uvicorn --factory hope_vllm.main:create_app --port 8867` | the real engine |

Root scripts (no `vllm:setup`: vLLM is never installed into `arcaenv`): `pnpm vllm:dev` / `vllm:dev:watch`, `vllm:test` / `:test:unit` / `:test:cov`, `vllm:lint` / `:lint:fix`, `vllm:typecheck`, `vllm:format` / `:format:check`. None needs a GPU — the vLLM adapter is exercised against a stand-in module. The launcher's port
override is `HOPE_VLLM_PORT` — never `VLLM_PORT`, which vLLM itself reads.

## API surface (C-3)

Summary: `POST /v1/audio/transcriptions`, `GET /v1/models` (OpenAI wire), `POST /api/v1/engines/warm|unload`, `GET /api/v1/engines`, health under `/api/v1/health*`, `/metrics`. Dependencies: the gateway (serving spec, effective config, model-registry credential), Redis (invalidation + residency heartbeat), the published models bucket. Caller: `apps/stt`.

Every non-probe route needs the shared `INTERNAL_ACCESS_TOKEN` as `X-Service-Token` **or**
`Authorization: Bearer <token>` (what a stock OpenAI client sends as its `api_key`). Empty
token = dev bypass only when running locally; fail closed when deployed. `/v1/*` also needs
**`X-Tenant-Id`** (400 `tenant_id_required`).

### `POST /v1/audio/transcriptions` — multipart

| Field | |
|---|---|
| `file` | WAV, PCM16, mono, any rate ≤ 48 kHz (resampled to 16 kHz), no longer than the model's clip (Whisper 30 s; a `transcription` model its own `max_audio_clip_s`); an upload over 25 MB is refused `audio_too_long` unread |
| `model` | registered slug, required |
| `language` | ISO-639-1. **Required for a `whisper`-family model** (deviates from OpenAI: Whisper-on-vLLM needs the language token); optional for a `transcription`-family model (Cohere-Transcribe defaults to `en`); a code outside the model class's `supported_languages` is `400 unsupported_language` — vLLM's `validate_language` only warns for a valid ISO code the model does not speak |
| `prompt` | optional previous text → `<|startofprev|>` (TASK-994: omit it for the ml-en fine-tune) |
| `temperature` | 0–1, default 0 |
| `response_format` | `json` (default) · `text` · `verbose_json` |

```jsonc
// json
{"text":"..."}
// verbose_json
{"task":"transcribe","language":"ml","duration":12.48,"text":"...","segments":[],
 "x_hope":{"finish_reason":"stop","decode_ms":812.4,"engine_queue_ms":3.1,
           "truncation":{"suspected":false,"reason":null,"voiced_seconds":9.7,"chars":142}}}
```

This is a THIN HOPE implementation of the OpenAI schema over this service's own
`VllmWhisperEngine`, **not** vLLM's upstream transcription handler (D-8): vLLM's handler
(still in 0.33.0; upstream #53206 and #53144 open) prefixes prior text with `<|prev|>` (not a Whisper token) and leaves
`SamplingParams.max_tokens` at 16. Here the budget is always the whole remaining decoder
context. A stock `openai.AsyncOpenAI(base_url=…/v1, api_key=<token>,
default_headers={"X-Tenant-Id": …}).audio.transcriptions.create(...)` works unchanged
(pinned by `tests/unit/test_openai_sdk_contract.py`).

A client that disconnects mid-decode is noticed; the request is aborted inside vLLM and its
lease released.

Errors are OpenAI-shaped — `{"error":{"message","type","param","code"}}`:

| Status | `type` | `code` |
|---|---|---|
| 400 | `invalid_request_error` | `audio_too_long` (over the resident model's own clip, or an upload over 25 MB) · `unsupported_audio` · `language_required` · `unsupported_language` (not in the model class's `supported_languages`, or not ISO) · `tenant_id_required` · `invalid_value` · `missing_required_parameter` · `prompt_too_long` |
| 401 | `authentication_error` | `invalid_service_token` |
| 404 | `invalid_request_error` | `model_not_found` |
| 409 | `invalid_request_error` | `model_not_servable` (reason in the message: `FORMAT_UNSUPPORTED` · `SERVING_FACTS_MISSING` · `FAMILY_UNSUPPORTED` · `DISABLED` · `KIND_NOT_ACCEPTED` · `RUNTIME_KEY_SPEC_MISMATCH` · `SAMPLE_RATE_UNSUPPORTED`) |
| 429 + `Retry-After` | `rate_limit_error` | `engine_saturated` — more than `maxNumSeqs × inflightFactor` leases on one engine |
| 503 | `server_error` | `engine_capacity` (+ `Retry-After`) · `engine_load_failed` · a named build refusal (`MODEL_NOT_PUBLISHED`, `VRAM_BUDGET_EXCEEDED`, `QUANTIZATION_UNSUPPORTED[_ON_GPU]`, `MODEL_CHECKSUM_MISMATCH`, `MODEL_CREDENTIAL_*`, `MODEL_DOWNLOAD_FAILED`, …) · `ENGINE_BACKEND_UNAVAILABLE` · `serving_spec_unavailable` (+ `Retry-After`) · `draining` (+ `Retry-After`) |

Build failures are never cached — the next request re-evaluates.

### `GET /v1/models`

`{"object":"list","data":[{"id":<slug>,"object":"model","owned_by":"hope","x_hope":{"kind":"asr","resident":true,"pinned":false}}]}`
— resident engines and the pool's pins (a pin still loading shows `resident: false`). A
resident engine owned by ANOTHER tenant (a BYO row) is never listed.

### House routes (house error shape `{"detail":{"code","message"}}`)

* `POST /api/v1/engines/warm` — `{"model": <slug>}` + `X-Tenant-Id` → `{runtime_key, already_resident, load_seconds}`.
  The scale-out contract: warm a new replica, then route to it.
* `POST /api/v1/engines/unload` — `{"model": <slug>, "force"?: bool}` + `X-Tenant-Id` →
  `{model, unloaded: [runtime_key…], drained}` (TASK-1164 AC-4). The IMPERATIVE,
  single-replica form for a dev box or a bare VM: through a k8s Service it reaches one random
  pod, so on a cluster use the pool's `evict` (below). Resolves the slug for the tenant like
  `warm`, then unloads every resident version of that row: refuse new leases, drain held
  ones up to 25 s (then drop them, `drained: false`), shut down, free the GPU memory.
  404 `ENGINE_NOT_RESIDENT`; 409 `ENGINE_PINNED` for a pin unless `force` (a forced pin
  comes back on the next control-plane refresh — drop it from `pins` to keep it out).
* `GET /api/v1/engines` — the pool snapshot (budget, resident GiB, engines, loading,
  unloading). Also the value of the residency heartbeat (below).
* While a model is unloading or evicted: `/v1/*` → 503 `model_unloading` + `Retry-After`;
  `/engines/warm` → 503 `MODEL_UNLOADING` + `Retry-After`.
* Health (HOPE four-route contract): `/api/v1/health` (always 200) · `/health/live` (reads
  nothing — never fails because the replica is busy or loading) · `/health/ready` (503 when
  vLLM is absent or while draining; no engine yet = `degraded` but ready) ·
  `/health/startup` (503 until every pin is resident).
* `/metrics` — see below.

## Model selection — the `AiModel` row

The gateway route `GET /api/v1/internal/models/:slug/serving-spec?service=vllm` (C-2;
`X-Service-Token` + `X-Tenant-Id`) returns a `ResolvedServingSpec`
(`packages/types/src/serving-spec.ts`; the pydantic mirror is `hope_vllm/spec.py`, strict,
pinned to `tests/contracts/resolved-serving-spec.fixture.json`). 404 → `model_not_found`,
409 → `model_not_servable`. `core/serving_spec_client.py` caches it per `(tenant, slug)` —
the tenant is always in the key, so tenant A's BYO row is never served to tenant B under
the same slug — 60 s positive, 10 s negative, single-flight; a gateway fault is never cached.

`runtimeKey = "<aiModel.id>:<checksum ?? v<version>>"` (D-13) is the engine's identity.
One runtime key must mean one set of weights (path, source, checksum, format, dtype,
quantization, context length, owner, family); a sizing-only edit that keeps the key is served
by the resident engine until it is evicted.

### Model families (TASK-1164 AC-5, contract C-1)

`ResolvedServingSpec.family` says how the decode prompt is built. The gateway derives it from
`AiModel._metadata.serving.family`: absent → `whisper`; any value other than the two below →
409 `model_not_servable` / `FAMILY_UNSUPPORTED`, before anything loads.

| `family` | Engine | Prompt | Clip limit |
|---|---|---|---|
| `whisper` (default) | `VllmWhisperEngine` (`engine/vllm_backend.py`) | HOPE's own decoder prompt: `<\|startofprev\|>` (not upstream's `<\|prev\|>`), explicit token budget. Kept because upstream still has the early-EOS bug (#53144). | 30 s |
| `transcription` | `VllmTranscriptionEngine` (`engine/transcription_adapter.py`) | the checkpoint's vLLM class builds it: `SupportsTranscription.get_generation_prompt(SpeechToTextParams(language, task="transcribe", request_prompt))`, then `post_process_output` on the text. `max_tokens=None` → vLLM fills `max_model_len − prompt length` | the class's `get_speech_to_text_config().max_audio_clip_s` |

At build, a `transcription` row's class is resolved from the checkpoint's `config.json`
(`get_model_cls`) and checked BEFORE the weights load onto the GPU:

* not `SupportsTranscription` → `FAMILY_UNSUPPORTED`. vLLM 0.33.0 implements it for Whisper,
  Voxtral, Gemma3n, Granite Speech, Qwen3-ASR, Cohere-Transcribe, Canary, GLM-ASR, FunASR,
  FireRedASR2 and others; NeMo-only models (Parakeet, Nemotron RNNT) and MedASR are out.
* a `sample_rate` other than 16 kHz → `SAMPLE_RATE_UNSUPPORTED` (this service feeds every
  window at 16 kHz).

Both answer 409 `model_not_servable` on `/v1/audio/transcriptions`, because they are facts
about the row, not transient faults to retry. Setting `family` is a seed or DB write for now:
the admin model PATCH (`serving` field) keeps a stored `family` but does not accept one.

## Pools and admission (C-4)

This process serves ONE entry of the platform setting `vllm.pools`, named by `VLLM_POOL`
(default `default`); an undeclared name refuses to start. Default:
`{"default":{"acceptedKinds":["asr"],"pins":[],"vramBudgetGiB":6,"maxResidentEngines":1,"inflightFactor":2}}`
(`evict` absent = `[]`).

* **Kinds** — a model whose kind the pool does not accept → 409 `KIND_NOT_ACCEPTED`, before any load.
* **GiB admission** — `Σ vramGiB (resident + loading) + new ≤ vramBudgetGiB` and the count
  ≤ `maxResidentEngines`; otherwise the least-recently-used idle, unpinned engines are
  evicted, and only if that makes room; else 503 `engine_capacity`. A model bigger than the
  whole budget → 503 `VRAM_BUDGET_EXCEEDED`.
* **Pins are SLUGS** — resolved against the SYSTEM tenant and loaded in the background at
  startup; never evicted; `/health/startup` stays 503 until they are resident. A row edit
  changes its runtime key, so every control-plane refresh (a real fetch, ~60 s, or an
  `arca:config:invalidate`) re-resolves each pinned slug: the new key is warmed and pinned,
  the old key becomes an ordinary evictable engine. A change to `pins` applies the same way.
* **Release before build** — an evicted engine is shut down before the next one builds
  (vLLM checks free GPU memory at startup), and counts against the budget until it has.
* **Evict (TASK-1164 C-2, OD-2)** — `evict: [slug…]` (optional, default `[]`) lists slugs
  the platform admin wants OUT of the pool. On each control-plane refresh every replica
  unloads every resident engine of the SYSTEM row of such a slug (any version — matched by
  slug and owner, no gateway call), BEFORE re-warming pins, and refuses to load it while it
  is listed (503 `model_unloading`). A tenant's own row of the same slug is not touched. A
  slug in both `pins` and `evict` refuses the whole map. Unloading drains held leases up to
  25 s, then drops them (`hope_vllm_engine_unloads_total{reason="evict"|"admin",
  result="drained"|"forced"}`); the engine counts against the budget until its shutdown
  returns and is never an LRU victim meanwhile.
* **Convergence** — the residency tick (every 10 s) schedules a control-plane pull when the
  snapshot is stale, so an IDLE replica also picks up a `pins` / `evict` change within one
  tick of the 60 s TTL or an `arca:config:invalidate`.
* **Residency heartbeat** — each replica writes its `GET /api/v1/engines` snapshot as JSON
  to Redis key `vllm:residency:<pool>:<pod>` (`<pod>` = the host name, i.e. the pod name)
  with TTL 30 s, every 10 s and right after any load or unload; a draining replica deletes
  its key. Heartbeat v2 (TASK-1165 C-3, pinned by
  `tests/contracts/vllm-residency-heartbeat.v2.fixture.json`; v1 readers keep working) is the
  snapshot plus `schema_version: 2`, `gpu: {index, uuid, name, total_mib, used_mib, free_mib}`
  (NVML, `null` when unavailable; `index` is the PHYSICAL index, mapped from ordinal 0 via
  `CUDA_VISIBLE_DEVICES` / `CUDA_DEVICE_ORDER`, both read-only process facts, no setting;
  used/free read fresh each tick) and `reloading: []` (passed through from the pool snapshot).
  v1 shape (`tests/contracts/vllm-residency-heartbeat.fixture.json`):
  `{accepted_kinds: string[], max_resident: number, vram_budget_gib: number,
  resident_gib: number, loaded: [{runtime_key, slug, kind, vram_gib, pinned, inflight,
  load_seconds}], loading: string[], unloading: string[]}`. Uses the existing `REDIS_URL`;
  blank — or the `redis` package missing (the image installs it from `pyproject.toml`) — disables it (logged once
  at startup) while the tick keeps running.
* **Engine sizing** comes from the MODEL ROW (`AiModel._metadata.serving`, D-11):
  `gpu_memory_utilization = round(vramGiB / device total GiB, 3)` (device total from NVML,
  no CUDA context), `max_num_seqs = maxNumSeqs ?? 64`, `enforce_eager = enforceEager ?? false`.
  Serving facts `computeType` → `dtype`, `quantization` (fp8 refused below sm_89 — OD-5 /
  TASK-1010 OD-11; `int8` refused by name), `maxModelLen` → `max_model_len`.

## Loading — registry first

vLLM is only ever handed a **local directory**, never a repo id.

1. `localPath` set and existing → loaded in place (the published models bucket). A file is refused.
2. **`HF_HUB_OFFLINE=1` (every cluster pod)**: anything not on the mount is a named 503
   `MODEL_NOT_PUBLISHED` — never an HF call. Publish the model to the bucket.
3. Otherwise an HF `sourceUri` is pulled with the **model owner's** `model-registry:huggingface`
   credential (`GET {gateway}/internal/model-registry-credential?service=vllm&…`); `ABSENT` →
   anonymous (`token=False`), `DENIED` / `UNAVAILABLE` → 503, never retried anonymously.
4. Any other scheme is refused by name.

`HF_HUB_DISABLE_IMPLICIT_TOKEN=1` is forced; `HF_TOKEN` is never read. The row's `checksum`
is verified against the published manifest's primary object where one exists.

## Configuration

**Env is the bootstrap floor only:**

| Variable | Default | Note |
|---|---|---|
| `INTERNAL_ACCESS_TOKEN` | "" | vault-kv; inbound credential AND the token presented to the gateway |
| `VLLM_API_GATEWAY_URL` | `http://localhost:8868/api/v1` | blank ⇒ no control plane, every `model=` is 503 `serving_spec_unavailable` |
| `VLLM_POOL` | `default` | which entry of `vllm.pools` this pod is |
| `HF_HUB_OFFLINE` | unset | `1` on the cluster: bucket-only loading |
| `REDIS_URL` | "" | `arca:config:invalidate` push; blank ⇒ TTL-only |
| `VLLM_WEIGHTS_CACHE_DIR` | unset ⇒ `$HF_HOME/hub` | where an HF pull lands |
| `HOPE_VLLM_PORT` | 8867 | `scripts/dev-service.sh` only |

vLLM itself warns about any unknown `VLLM_*` variable in its environment (`VLLM_POOL`,
`VLLM_API_GATEWAY_URL`, …) — harmless. A k8s **Service named `vllm`** would inject
`VLLM_PORT=tcp://…` into pods of the namespace, which vLLM reads as its own port and
fails on; name the Services otherwise.

**Platform settings** (`global-kv`, platform-only, `failMode: 'open-to-default'`, pulled from
`GET /internal/effective-config?service=vllm`, TTL 60 s ± 10 %, negative-cached, evicted by
`arca:config:invalidate`): `vllm.pools` (read at every admission; a malformed map, or one
that drops this pod's pool, is refused whole), `vllm.truncation.minCharsPerVoicedSecond`
(3.0) and `vllm.truncation.voicedDbfs` (−40), read per request. A build awaits the pull; a
request never does.

## Runbook — a pin that fails to load at startup

A failed pin warm-up (the gateway could not resolve the slug, the model is not published,
the build failed) is **not retried in-process**: `/health/startup` stays 503 and the
kubelet's startup probe restarting the pod is the recovery. Fix the row or the pool, then
let the restart happen (or delete the pod). Once started, a pin that fails to re-resolve on
a refresh keeps the engine in force and is retried on the next refresh
(`vllm.pins.refresh_failed` in the log).

## Metrics

`hope_vllm_requests_total{route,kind,model,status}`, `hope_vllm_request_seconds{route,kind}`,
`hope_vllm_asr_rtf{model}`, `hope_vllm_inflight{model}`, `hope_vllm_inflight_limit{model}`
(the lease cap, `maxNumSeqs × inflight_factor`, summed over the model's engines that can take
a lease or still hold one — the same population `hope_vllm_inflight` counts; 0 once none is
left. In-flight ÷ limit is an AGGREGATE per model: the 429 is decided per engine, so one
engine of a model can refuse leases while the ratio is below 1, and a warm-up lease or a
lowered `inflightFactor` can put it briefly above 1), `hope_vllm_queue_depth{model}` (requests waiting for their engine to be
LOADED, not a decode queue),
`hope_vllm_rejections_total{reason}`, `hope_vllm_engine_loads_total{result}`,
`hope_vllm_engine_evictions_total`, `hope_vllm_resident_gib`, `hope_vllm_vram_budget_gib`,
`hope_vllm_engine_queue_seconds`, `hope_vllm_truncation_suspected_total{reason}`; the
model-residency contract `model_resident_bytes{service="vllm",model,device}` and
`model_load_seconds{service="vllm",model}`; and vLLM's own `vllm:*` series
(`disable_log_stats=False`, default registry). `model` is always a gateway-resolved slug;
no series carries a tenant. vLLM request logging is off — no transcript is ever logged.

### Decode kind (TASK-1176)

A caller may send `X-Hope-Decode-Kind` on `POST /v1/audio/transcriptions`: `partial` marks an
interim (streaming) window, `batch` marks a window of a file/batch transcription sent by the
speech service's batch path (so it is not counted as a live final); absent, empty or any other
value means `final` (live finals). Case and surrounding whitespace are ignored. The kind is only
recorded in metrics — it never reaches the engine, a log, or the response. Three series carry it,
with `decode` exactly `partial`, `final` or `batch` (the raw header is never a label):
`hope_vllm_decode_requests_total{model,decode,status}`,
`hope_vllm_decode_request_seconds{model,decode}` (same elapsed time as `hope_vllm_request_seconds`)
and `hope_vllm_audio_seconds_total{model,decode}` (the clip's seconds, counted only for a 200).
The existing series are unchanged; `kind="asr"` still covers every decode kind alike.

## Drain

SIGTERM → `draining`: new `/v1/*` requests get 503 `draining` + `Retry-After`,
`/health/ready` 503; uvicorn's graceful window (`--timeout-graceful-shutdown 20` in the
image) lets in-flight decodes finish, then the lifespan waits for every lease before
closing the pool.

## Limits

* **25 MB per upload at the door** — a memory bound, refused unread before the slug
  resolves. It is the OpenAI schema's file limit and vLLM's own route's
  (`VLLM_MAX_AUDIO_CLIP_FILESIZE_MB`), not a model limit.
* **The resident model's own clip, under the lease** — `WhisperEngine.max_audio_seconds`:
  Whisper 30 s (its encoder input; vLLM does not split audio for the engine API,
  vllm-project/vllm#15012), a `transcription` model its `max_audio_clip_s` (Cohere-Transcribe
  35 s; `None` = no limit of its own). A longer window is `400 audio_too_long` naming that
  model and its limit, before any decode. Refused by name, never split or cut (TASK-1164 AC-5).
* **Early-EOS audio drop** (vllm-project/vllm#53144) — `x_hope.truncation` flags
  `token_budget_exhausted` (certain) or `short_output_for_voiced_audio` (heuristic —
  calibrate on the TASK-994 fixtures before acting on it). **Whisper only**: on a
  `transcription` row `x_hope.truncation` is `null`, because both signals are Whisper facts.
* Greedy/temperature only; no beam search, no segments.

## Dependency isolation

vLLM 0.33.0 pins `torch==2.14.0` (CUDA 13.0 only) and its own `fastapi` and `transformers`; the root uv
workspace cannot hold that (every member needs `fastapi>=0.141.1`). So `apps/vllm` has its
own `pyproject.toml` + `uv.lock` (path sources for `hope-env` / `hope-obs`); the image is
`vllm/vllm-openai:v0.33.0` (digest-pinned; TASK-1165 upgrade from 0.30.0) with the shell installed on top, constrained to
the image's versions. `redis` (push invalidation and the residency heartbeat) is declared in
`pyproject.toml`, so the image installs it. Lazily imported and undeclared on purpose:
`huggingface_hub` (the HF pull) and `pynvml` (vLLM's `nvidia-ml-py`; the image build asserts it).

## Bench

```bash
export VLLM_BENCH_TOKEN=…   # never on argv
python apps/vllm/scripts/bench_concurrency.py --base-url https://<replica> \
  --tenant-id <uuid> --model arcaai-whisper-large-ml-en-vllm --language ml --output results.json \
  --wav <path-to-ml-en-fixture>.wav
```

Posts each window as a WAV to `/v1/audio/transcriptions`; the slug is resolved by the shell
for `--tenant-id`. The WAV is a TASK-994 ml-en fixture held **outside git**.
`--hop-s` < `--window-s` adds sliding partial decodes on top of finals.

## Tests

`pnpm vllm:test` — `src/hope_vllm/tests/` (contracts under `tests/contracts/`). No GPU required.
