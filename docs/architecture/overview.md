# HOPE Architecture Overview

High-level design of the HOPE platform: what it does, which services run, how the core flows move, and where each deeper topic is documented.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [data-and-domain-model.md](./data-and-domain-model.md) · [model-and-config-plane.md](./model-and-config-plane.md) · [api-request-pipeline.md](./api-request-pipeline.md) · [../traceability/index.md](../traceability/index.md)

Contents: [1. System Context](#1-system-context) · [2. Service Topology](#2-service-topology) · [3. Core Data Flows](#3-core-data-flows) · [4. API Gateway Structure](#4-api-gateway-structure) · [5. DDD Layering](#5-ddd-layering) · [6. Model & Configuration Plane](#6-model--configuration-plane) · [7. Deployment Topologies](#7-deployment-topologies) · [8. Observability & Security Summary](#8-observability--security-summary)

Ports, the monorepo map and the tenancy model are owned by [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md); this page repeats ports only where a diagram needs them.

---

## 1. System Context

HOPE is a multi-tenant healthcare AI platform for clinical consultations. It provides:

- **Live consultation transcription** — real-time speech-to-text of doctor–patient conversations with VAD, noise filtering, and speaker diarization.
- **Medical NLP** — medical named-entity recognition (NER), text/token classification, diagnosis suggestion, ontology coding (UMLS/SNOMED/RxNorm/ICD/LOINC).
- **Summarization** — LLM-generated pre-summaries, final summaries, and comprehensive summaries of consultations (SOAP-style clinical notes), including a live "running note" during recording.
- **Guardrails** — content-safety, PII, and medical-validation checks on LLM output.
- **Clinical documentation harness** — a bounded `guides → generate → sensors → gate` loop, run as a durable Temporal workflow, that produces grounded, cited, sensor-scored clinical drafts and gates them through clinician attestation into immutable signed notes.
- **Text-to-speech** — realtime multi-provider synthesis (Azure Speech cloud + self-hosted Kokoro / Indic Parler-TTS), English + Malayalam, per-tenant configurable.
- **Agents and workflows** — tenant-owned agents and workflow definitions (cloned from the SYSTEM reference set, then edited by the tenant) that the harness runs for each consultation.
- **Governance & administration** — a Next.js admin console for tenant, RBAC, agent, workflow, prompt, guardrail, AI-provider, model and platform governance across super-admin and tenant-admin tiers.

### Actors and tenants

| Actor                             | Description                                                                                                                                | Entry point                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Clinician (doctor)                | Records consultations, reviews/edits/attests AI-generated documentation                                                                    | Host application embedding the `@arcaai/vox` SDK                   |
| Tenant admin                      | Manages a tenant's users, departments, agents, workflows, prompt templates, guardrail rules, storage and identity-provider config          | `apps/admin-console` → `/api/v1/admin/*` routes (tenant-scoped)    |
| Platform super admin              | Cross-tenant platform operations: tenants, entitlements, global settings, rate limits, harness policy, AI/model config, platform metrics   | `apps/admin-console` → `/api/v1/admin/*` routes (super-admin tier) |
| Host application / SDK integrator | Third-party EMR/clinic software embedding the consultation SDK; server-to-server via API keys                                              | `@arcaai/vox` SDK + REST/WS/SSE                                    |
| Patient                           | External subject of a consultation. Referenced by `patientId` (external system identifier, no FK) — patient records are NOT stored in HOPE | —                                                                  |

Tenancy: every business row carries a `tenantId`. The reserved SYSTEM tenant (`00000000-0000-0000-0000-000000000000`) is the platform configuration tier; "Global" (`50000000-…`) is a customer tenant used as a playground, never a fallback tier. Configuration cascades tenant → SYSTEM; content (agents, prompts, workflows, context schemas) is cloned into each tenant ([`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#content-is-cloned-configuration-cascades-owner-rule-2026-09-06-task-890-od-m)). See [data-and-domain-model.md](./data-and-domain-model.md#3-multi-tenancy-mechanics).

### Context diagram

```mermaid
graph TB
    subgraph actors[Actors]
        DOC[Clinician]
        TADM[Tenant admin]
        SADM[Platform super admin]
    end

    subgraph client[Client side]
        HOST["Host application<br/>embeds @arcaai/vox SDK"]
        ADMIN["apps/admin-console<br/>Next.js 16 BFF"]
    end

    subgraph hope[HOPE Platform]
        API["API Gateway - NestJS"]
        PY["Python AI services<br/>stt / text / guardrail / nlp / harness / tts / vllm"]
        DATA[("PostgreSQL / Redis / MinIO / Qdrant / Vault / Temporal")]
    end

    subgraph external[External systems]
        LLM["LLM engines<br/>LM Studio / Azure OpenAI / Bedrock / Ollama"]
        AZSPEECH["Azure Speech - optional ASR engine"]
        HF["HuggingFace Hub - model downloads"]
        MSG["MS Graph - password-reset email"]
    end

    DOC --> HOST
    TADM --> ADMIN
    SADM --> ADMIN
    ADMIN -->|BFF proxy REST| API
    HOST -->|REST + WebSocket + SSE| API
    API --> PY
    API --> DATA
    PY --> DATA
    PY --> LLM
    PY --> AZSPEECH
    PY --> HF
    API --> MSG
```

---

## 2. Service Topology

### Applications (`apps/`)

| App             | Role                                                                                                                                                                                                                         | Port       | Protocols                                                           | Key dependencies                                                                                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `api`           | NestJS 11 API gateway — auth, multi-tenancy, all client-facing REST/WS/SSE, system of record                                                                                                                                 | 8868       | REST (`/api/v1`), WS (`/ws/stt/stream`, `/ws/tts/stream`, `/ws/workflows`), SSE | PostgreSQL (Prisma), Redis (BullMQ + cache + streams), MinIO, Vault (secrets/transit), Text, NLP, Harness, STT                                |
| `stt`           | Speech-to-text — processor-registry pipeline (schema v2): multi-model ASR, VAD (Silero), embedding + diarization, streaming + batch                                                                                          | 8861       | REST (`/api/v1`, `/internal/*`)                                     | PostgreSQL, Redis (streams + Dramatiq), MinIO (`recordings`), Qdrant (speaker embeddings), HuggingFace / NeMo models, Azure Speech (optional) |
| `text`          | Text — multi-provider LLM text generation / summarization                                                                                                                                                                     | 8862       | REST (`/api/v1`), SSE streaming                                     | Redis (task manager), LLM providers (LM Studio default, Azure OpenAI, Bedrock, vLLM, llama.cpp), Guardrail (external client)                  |
| `guardrail`     | Safety engine — content-safety / PII / prompt-injection analysis, medical validation                                                                                                                                         | 8863       | REST (`/api/v1`)                                                    | Redis (job queue), LLM engines (LM Studio / Azure / Bedrock / Ollama), PostgreSQL (optional per-tenant config via SQLAlchemy)                 |
| `nlp`           | Medical NLP — extraction, text/token classification, correction, diagnosis suggestions                                                                                                                                       | 8864       | REST (`/api/v1`), WS (`/api/v1/classify/{token,text}/{session_id}`) | HuggingFace transformer models (emotion classifier, Medical-NER, symptom/disease BERT)                                                        |
| `harness`       | Clinical Documentation Harness — FastAPI HTTP surface + Temporal durable workflows (`HarnessDocWorkflow`)                                                                                                                    | 8866       | REST (`/api/v1`)                                                    | Temporal (gRPC 7233), NLP, Text, API gateway internal endpoints, Qdrant + reranker (hybrid RAG), Granite Guardian judge                       |
| `tts`           | Text-to-speech — realtime multi-provider synthesis (Azure Speech cloud + self-hosted Kokoro / Indic Parler-TTS), English + Malayalam, OpenAI-compatible                                                                      | 8865       | REST (`/api/v1`), chunked audio + SSE                               | Azure Speech (cloud), local ONNX/Torch models (GPU), reached via gateway `/api/v1/speech/*`                                                   |
| `vllm`          | vLLM inference shell ([TASK-1021](../archive/TASK-1021-vLLM-General-Inference-Service/README.md) Phase 1, Whisper ASR; renamed from the [TASK-1010](../archive/TASK-1010-vLLM-Whisper-Concurrent-ASR/README.md) `asr-vllm` spike) — OpenAI-compatible, pool-managed, model resolved from the `AiModel` row                                                  | 8867       | OpenAI wire (`/v1/audio/transcriptions`, `/v1/models`) + `/api/v1` health/engines | Reached only by `stt` (`vllm` engine, SYSTEM `AiProviderConnection(stt, vllm)`); serving spec from gateway `internal/models/:slug/serving-spec`; GPU, cluster pool `hope-vllm-asr` |
| `admin-console` | Governance & administration console — Next.js 16 App Router, React 19, BFF auth (encrypted httpOnly session, catch-all `/api/hope/*` proxy, stream tickets); tier-mirrored route groups `(global)` / `(shared)` / `(tenant)` | 5176 (dev) | HTTP (BFF)                                                          | API gateway (via server-side proxy)                                                                                                           |
| `mcp`           | `@arcaai/mcp` — MCP server an agent uses to call the gateway; its tool list is `apps/api/route-manifest.json` filtered by actor and credential ([`apps/mcp/README.md`](../../apps/mcp/README.md)) | 8870 (`MCP_PORT`, Streamable HTTP) or stdio | MCP | API gateway |

Two additional long-running processes are not HTTP services:

| Process                 | Started by                                                                                                                                        | Role                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| STT Dramatiq worker     | `pnpm stt:worker:dev` (`dramatiq stt.worker`), or as part of `pnpm stack:dev`; in the cluster, the `worker` stage of `apps/stt/docker/Dockerfile` | Consumes batch transcription jobs from Redis (Dramatiq broker, DB 5); loads VAD/ASR/diarization models per worker process. A SEPARATE process from `pnpm stt:dev` — without it batch jobs stay `QUEUED` |
| Harness Temporal worker | `pnpm worker:dev` (`harness.temporal.worker`)                                                                                                     | Executes the harness workflows (`ConsultationLoopWorkflow`, `SpecialistWorkflow`, the legacy `HarnessDocWorkflow`, `HarnessPingWorkflow`) on task queue `harness-task-queue`                              |

The API gateway also runs in-process BullMQ workers (queues from the `JobQueue` enum in [`JobQueue.enum.ts`](../../packages/domains/src/enums/JobQueue.enum.ts): `AuditLog`, `SysEvent`, `GeneratePreSummary`, `GenerateSummary`, `GenerateDnaReport`, `IngestKnowledgeDocument`, etc.).

### Backing infrastructure

| Service                                                          | Port(s)                            | Used by                                                                                                                                       | Dev provisioning                                             |
| ---------------------------------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| PostgreSQL 18 (TimescaleDB image, pgvector extension available)  | 5432                               | api (Prisma 7), stt, guardrail (optional), Temporal (dedicated `temporal` + `temporal_visibility` DBs)                                        | `infrastructure/docker/docker-compose.yml` (`hope-postgres`) |
| Redis 8                                                          | 6379                               | BullMQ (DB 0), cache/rate-limit (DB 1), STT streams (DB 2), Text streams (`text:stream:` prefix, DB 3), Celery (DB 4, legacy), Dramatiq (DB 5) | base compose (`hope-redis`)                                  |
| MinIO                                                            | 9000 (API), 9001 (console)         | Media/recordings object storage. Buckets: `recordings`, `generated-audio`, `documents`, `backups`, `mlflow` (legacy)                          | base compose (`hope-minio` + `minio-setup`; `pgsty/silo` community fork) |
| Qdrant                                                           | 6333                               | Institutional-RAG knowledge chunks (`knowledge_chunks`), prompt/DNA collections. **Not** speaker embeddings — see below                       | dev compose (`qdrant`, opt-in)                               |
| Vault                                                            | 8200                               | Secrets (KV v2 `secret/hope/*`), Transit encryption (`hope-globalsetting`, PHI key), dynamic PG credentials                                   | dev compose (`vault` + `vault-init`, opt-in `vault` profile) |
| Temporal                                                         | 7233 (gRPC), 8233 (UI)             | Harness durable workflows                                                                                                                     | dev compose (`temporal` profile; base tier via `infra:up`)   |
| Reranker (HF text-embeddings-inference, BAAI/bge-reranker-v2-m3) | 8870                               | Harness hybrid-RAG reranking (shares host port 8870 with the `mcp` default; override `HOPE_RERANKER_PORT` or `MCP_PORT`)                       | dev compose (`rag` profile; base tier via `infra:up`)        |
| Prometheus / Grafana                                             | 9090 / 3001 (host; container 3000) | Platform metrics + dashboards                                                                                                                 | dev compose (`prometheus` profile; `-o` tier)                |
| LM Studio (OpenAI-compatible) / Ollama                           | 1234 / 11434 (typical)             | Default local LLM engines for Text, Guardrail, Harness judges                                                                                 | host-run (dev); cluster deploys (see §7.2)                   |

### Container diagram

```mermaid
graph TB
    subgraph browser[Browser - host application]
        SDK["@arcaai/vox SDK<br/>room + stt (capture + streaming transport)"]
    end

    subgraph adminc[apps/admin-console - Next.js :5176]
        ADMINUI["React 19 App Router UI"]
        BFF["BFF proxy /api/hope/*<br/>encrypted httpOnly session"]
    end

    subgraph gateway[apps/api - NestJS :8868]
        REST["REST /api/v1/*"]
        WS["WS gateways /ws/stt/stream, /ws/tts/stream, /ws/workflows"]
        SSE[SSE streams]
        BULL[BullMQ workers]
        LIVEDOC[LiveDocumentationService]
    end

    subgraph pysvc[Python services]
        STT["stt :8861<br/>+ Dramatiq worker"]
        TEXT["text :8862"]
        GUARD["guardrail :8863"]
        NLP["nlp :8864"]
        HARN["harness :8866<br/>+ Temporal worker"]
        TTS["tts :8865"]
    end

    subgraph stores[Data plane]
        PG[("PostgreSQL 5432")]
        RD[("Redis 6379")]
        MINIO[("MinIO 9000")]
        QD[("Qdrant 6333")]
        VAULT[("Vault 8200")]
        TMPRL[("Temporal 7233")]
        RERANK["Reranker 8870"]
    end

    LLME["LLM engines<br/>LM Studio / Ollama / Azure / Bedrock"]

    SDK -->|REST session + tickets| REST
    SDK -->|PCM frames| WS
    SDK -->|live summary, progress| SSE
    ADMINUI --> BFF
    BFF -->|Bearer + X-Tenant-Id, If-Match| REST

    WS <-->|"XADD stt:audio / XREAD stt:result"| RD
    STT <-->|streams| RD
    LIVEDOC -->|generate| TEXT
    LIVEDOC -->|classify tokens| NLP
    BULL -->|summaries| TEXT
    TEXT -->|validate| GUARD
    HARN -->|NER| NLP
    HARN -->|generate + judges| TEXT
    HARN -->|"internal REST (X-Service-Token)"| REST
    HARN <--> TMPRL
    HARN --> QD
    HARN --> RERANK
    STT -->|internal callbacks| REST
    REST --> PG
    REST --> MINIO
    REST --> VAULT
    STT --> PG
    STT --> MINIO
    STT --> QD
    TEXT --> LLME
    GUARD --> LLME
```

---

## 3. Core Data Flows

### 3.1 Live consultation transcription + live documentation

Verified against `apps/api/src/modules/streaming/` (gateway, controllers), `packages/applications/src/services/stt/streaming/` (Redis bridge), `packages/applications/src/services/consultation/live-documentation/`, and `apps/stt/src/stt/streaming/`.

```mermaid
sequenceDiagram
    participant SDK as Browser SDK (@arcaai/vox)
    participant API as apps/api :8868
    participant R as Redis Streams
    participant STT as stt :8861
    participant TEXT as text :8862
    participant NLP as nlp :8864

    SDK->>API: POST /api/v1/consultations/open
    SDK->>API: POST /api/v1/consultations/:id/recording/start
    SDK->>API: POST /api/v1/audio/transcription-jobs/stream/session
    API->>STT: POST /internal/streaming/sessions
    API-->>SDK: sessionId + one-time stream ticket
    SDK->>API: WS connect /ws/stt/stream?sessionId&ticket
    loop while recording
        SDK->>API: binary PCM frames (room capture → stt transport)
        API->>R: XADD stt:audio:{sessionId}
        STT->>R: XREAD stt:audio → VAD/ASR/diarization
        STT->>R: XADD stt:result:{sessionId}
        R-->>API: XREAD stt:result
        API-->>SDK: partial/final transcripts over WS (seq + resume buffer)
    end
    Note over API: LiveDocumentationService also subscribes to stt:result
    API->>TEXT: POST /api/v1/generate (debounced running SOAP note)
    API->>NLP: POST /api/v1/classify/tokens (entities)
    API-->>SDK: SSE GET /api/v1/consultations/:id/live-summary/stream
    SDK->>API: POST /api/v1/consultations/:id/recording/stop
    API->>STT: end session; persist TRANSCRIPT ContextItem + AudioRecording
```

Key mechanics:

- WS handshake auth uses one-time stream tickets minted by `POST /api/v1/auth/stream-ticket` (or bundled by the session-create endpoint); all handshake failures close with generic code `4401`.
- Audio/control/result travel via Redis Streams: `stt:audio:{sessionId}`, `stt:control:{sessionId}`, `stt:result:{sessionId}` (`StreamingAudioBridgeService`).
- The gateway keeps a 200-message resume buffer per session for reconnect replay, and applies egress backpressure (drops partials, queues finals) above a 512 KiB WS buffer watermark.
- `LiveDocumentationService` debounces final segments (default: 3 segments or 5 s idle), calls Text for a bounded running note and NLP for entities, and republishes over the consultation live-summary SSE stream. Kill switch: `LIVE_DOC_ENABLED`.
- STT calls back into the gateway's internal surface (`/api/v1/internal/stt/*`: transcripts, job lifecycle, audio-records, media) authenticated by service token.
- ASR fallback ([TASK-1006](../archive/TASK-1006-Legacy-And-Compat-Removal-Agents-Workflows-Only/README.md): the resolved ASR agent's own fallback chain now supplies this — there is no client-supplied `fallbackPipelineId` or `provider_overrides` field, and no `TenantSttConfig` row): on a classified ASR outage (or a user-triggered `POST stream/session/:sessionId/switch-to-fallback`, which trusts the runtime rather than pre-checking a config row), `SessionManager`'s `EngineSwitchController` swaps the session's ASR engine one-way (auto) or bidirectionally (manual, debounced) and publishes a `status`/`provider_switched` result over `stt:result:{sessionId}` — the gateway relays it on the existing WS `status` frame with zero protocol change. Batch jobs re-dispatch once on the fallback within the same Dramatiq attempt.

### 3.2 Batch transcription

`POST /api/v1/audio/transcription-jobs` (single/batch/streaming variants) creates `TranscriptionJob` rows; STT's Dramatiq worker consumes jobs via Redis (broker DB 5), pulls audio from MinIO (`recordings` bucket), transcribes, and reports lifecycle transitions back through `/api/v1/internal/stt/jobs/:id/{start,progress,complete,fail}`. Job status streams to clients via SSE `GET /api/v1/audio/transcription-jobs/:id/stream`.

### 3.3 Summary generation (BullMQ jobs)

`POST /api/v1/consultations/:id/summary/async`, `/summary/pre-summary/async` or `/summary/comprehensive` (no summary is generated inline in a synchronous request) → `ConsultationJob` (BullMQ `GeneratePreSummary` / `GenerateSummary` / `ComprehensiveSummary` queues) → `SummaryService` resolves the prompt (preferred → department → default tier), calls Text `POST /api/v1/generate`, Text validates output through Guardrail, and the result persists as a `ContextItem` (`PRE_SUMMARY` / `RAW_SUMMARY`) with `SummaryMeta` provenance (model, tokens, prompt tier, scores). Job progress streams via SSE `GET /api/v1/consultations/jobs/:jobId/stream`.

**What a note is built from, and the text-only sequence ([TASK-1127](../archive/TASK-1127-Consultation-Summary-Contract/README.md)).** `POST :id/summary/async` reads no transcript from its body: a body carrying `transcription` is a 400 `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED` (the field used to be accepted and never read). The note is written from what the consultation holds for its current encounter: transcript segments, `TRANSCRIPT` context items, work and case notes, attachments. A consultation with no audio runs `POST consultations/open` → `POST :id/start` (no `sessionId`; the `AI_DOCUMENTATION` consent checkpoint still runs) → `POST :id/context` `{ type: TRANSCRIPT, kindKey: transcript, content }` → `POST :id/stop` → `POST :id/summary/async`. `stop` on an `OPEN` consultation stays a 409 `CONSULTATION_TRANSITION_ILLEGAL` (the matrix has no `OPEN → STOPPED` edge) and its message says to start first. In `manual` summary-trigger mode the request is refused with 409 `CONSULTATION_NOT_STOPPED` while capture is live (the `OPEN` message says capture was never started) and with 409 `CONSULTATION_NO_ENCOUNTER_INPUT` when a `STOPPED` consultation holds nothing for its current encounter.

### 3.4 Clinical documentation harness (Temporal)

The sequence below is the document workflow (`HarnessDocWorkflow`, started by `document:start` in [`internal.py`](../../apps/harness/src/harness/api/endpoints/internal.py)). A consultation whose tenant has an assigned workflow definition runs it through the harness interpreter ([`interpreter.py`](../../apps/harness/src/harness/api/endpoints/interpreter.py)) and `ConsultationLoopWorkflow`; see [agentic-workflow-platform/design.md](./agentic-workflow-platform/design.md). Gateway side: `HarnessInternalController` ([`harness-internal.controller.ts`](../../apps/api/src/modules/consultation/harness-internal.controller.ts)).

```mermaid
sequenceDiagram
    participant CL as Clinician (SDK/UI)
    participant API as apps/api
    participant H as harness :8866
    participant T as Temporal
    participant W as Harness worker
    participant NLP as nlp
    participant TEXT as text
    participant QD as Qdrant + reranker

    CL->>API: generate documentation (consultation)
    API->>H: POST /api/v1/internal/consultations/{id}/document:start (X-Service-Token)
    H->>T: start HarnessDocWorkflow (queue harness-task-queue)
    T->>W: dispatch activities
    W->>API: GET /api/v1/internal/harness/policy (fetch_policy)
    W->>NLP: POST /api/v1/classify/tokens (extract_entities)
    W->>API: POST .../consultations/:id/entities (persist_entities)
    W->>QD: hybrid retrieve + rerank (retrieve_context)
    W->>API: POST .../consultations/:id/assemble (assemble_prompt)
    W->>TEXT: POST /api/v1/generate (generate)
    W->>W: run_sensors (computational) → gate aggregate
    W->>API: POST .../consultations/:id/draft (persist_draft, early visible)
    W->>W: run_inferential_sensors (groundedness, citation verify, safety judge)
    W->>API: POST .../consultations/:id/assurance + gate-decision (finalize)
    W->>API: POST .../consultations/:id/progress (SSE feed)
    API-->>CL: SSE harness-progress + harness-assurance streams
    CL->>API: POST /api/v1/consultations/:id/summary/:itemId/approve
    API->>H: POST /api/v1/internal/workflows/{id}/signal/approve
    T->>W: approval signal → attestation
    W->>API: SIGNED_NOTE version + attestation hash + WORM HarnessAuditEvent
```

Key mechanics:

- The loop body (`guides → generate → sensors → gate`) is a deterministic Temporal workflow; all I/O happens in activities with bounded retry policies. Gate decisions: `PASS | REGEN | FLAG`.
- Two-phase assurance: the draft persists early while the inferential sensor pass (groundedness, per-claim citation verification, safety screen — LLM-judge based, concurrency-governed) completes; sign-off is blocked until `assuranceCompletedAt` is set and safety did not FLAG. Background work is tracked by `ConsultationProcessing`, separate from the lifecycle status.
- Consultation lifecycle (`ConsultationStatus` in [`enums.prisma`](../../packages/database/src/prisma/db_main/enums.prisma)): `OPEN → RECORDING ⇄ PAUSED → STOPPED → APPROVED → CLOSED_COMPLETE`, or `CLOSED_INCOMPLETE` (closed without approval; reopenable).
- Attestation writes an immutable `SIGNED_NOTE` context item version with `attestationHash` anchored to an append-only `HarnessAuditEvent` (WORM audit).
- Institutional-RAG ingestion: gateway BullMQ processor (`IngestKnowledgeDocument`) → harness `POST /api/v1/knowledge/ingest` (chunk → dense+sparse embed → Qdrant upsert), tracked by `KnowledgeDocument`/`KnowledgeChunk` rows.
- Admin/observability: `/api/v1/admin/harness/*` in the gateway (policy, observe, workflow ops) proxied to harness `/api/v1/admin/harness/workflows*`. Auto-summary is the assigned workflow's generation node `enabled` flag; DNA style is the `agent.dna_style` node plus the doctor's own `UserSettings` preference; the sensor toggles live on `HarnessPolicy`.

### 3.5 Speaker diarization & voice-profile enrollment

Verified against `apps/stt/src/stt/diarization/`, `.../voice_profile/`, `.../processors/base.py`, and `.../core/config/settings.py`.

STT is built on a **processor registry** (`processors/base.py`): a closed set of pipeline stage kinds (`normalize`, `denoise`, `resample`, `vad`, `embedding`, `asr`, `diarization`, `stabilizer`, `punctuation`, `disfluency`, `merge`) with open implementations. Pipeline YAML (schema v2, `pipeline/yaml_parser.py`) references stages by **registry key only** — never import paths — so tenant-editable configs cannot execute arbitrary code, and each processor self-declares its device/compute support so the resolver fails fast at pipeline-load time.

Two diarization strategies exist behind the per-pipeline `DiarizationConfig.backend` selector:

- **Embedding + clustering (default path).** Speaker embeddings are extracted (`create_embedding_service()` picks the backend by HuggingFace model-id prefix — `SpeechBrainEmbeddingService` for ECAPA models, `PyannoteEmbeddingService` otherwise) and matched by cosine similarity. The **deployed default embedding model is `pyannote/wespeaker-voxceleb-resnet34-LM` (256-dim)**; the `UserVoiceProfile.embedding` `vector(N)` column must match that dimension. An **ECAPA-TDNN backend** (`speechbrain/spkrec-ecapa-voxceleb`, 192-dim) is implemented as an alternative; cutting over to it is a config + `vector(192)` migration + re-enroll step and is **not yet applied**.
- **Embedding diarization is the only supported backend.** A stored agent version that enables the removed `sortformer` backend is refused with 409 `ASR_AGENT_DIARIZATION_BACKEND_UNSUPPORTED`, never silently switched.

Voice-profile enrollment: `POST /api/v1/voice-profiles/enroll` (gateway) → STT `POST /internal/voice-profile` → the speaker embedding is stored on the `UserVoiceProfile` row, which also tracks enrollment state. **Qdrant is not involved**: diarization is in-memory and session-scoped, and cross-session identity comes from the PostgreSQL voice profile via `diarization.preseed.preseed_speaker()`. The legacy `stt_speaker_embeddings` Qdrant collection is not read or written. During live sessions the embedding path matches segment speakers against enrolled profiles.

Transcript results persist as a `TRANSCRIPT` `ContextItem` plus ordered `TranscriptSegment` rows (time span, speaker label, character offsets used to anchor NER grounding).

---

## 4. API Gateway Structure

Global prefix `/api/v1` (only `/metrics` is excluded, so internal controllers are at `/api/v1/internal/*`). Swagger at `/api/v1/docs` (non-production). WebSockets use `BoundedWsAdapter`.

- Every controller, its prefix, route count and credential surface: [api-controller-inventory.md](./api-controller-inventory.md); grouped by capability and plane: [api-controller-groupings.md](./api-controller-groupings.md). Per-route truth is the committed [`apps/api/route-manifest.json`](../../apps/api/route-manifest.json).
- The request pipeline (eight global guards, interceptors, pipe, four exception filters, boot audits) in execution order: [api-request-pipeline.md](./api-request-pipeline.md).
- The Text proxy is `TextProxyController` (prefix `text-generations`: generate, assembled generate, task polling/cancel/stream, provider listings). `GET /api/v1/internal/effective-config?service=<name>` is the service-token read side of the config plane.

Authorization is policy-based RBAC (CASL `PolicyEngine` in `@arcaai/applications`): `@Authorize()` / `@CanManage()` decorators at controllers; roles and policies persisted in `Role` / `Policy` / `RolePolicy` and assigned through `UserRoleAssignment`. Three credential classes reach the gateway — JWT (or a single-use stream ticket), API key, service account; see [api-request-pipeline.md](./api-request-pipeline.md#unifiedauthguard-branches--three-credential-classes).

---

## 5. DDD Layering

```
packages/database   → Prisma 7 schema (packages/database/src/prisma/db_main/*.prisma),
                      generated client (src/generated/core-prisma-client),
                      extensions (tenant-scope), migration URL resolution
packages/domains    → entities / factories / mappers / models / repositories
                      (generated per-model under src/*/generated/core/ + handwritten)
packages/applications → application services, DTOs, NestJS service modules,
                      authorization (PolicyEngine), base services (config, redis,
                      blob storage, secrets, sys-events)
apps/api            → controllers, guards, gateways, interceptors only
```

Enforced conventions (detail and evidence: [development-patterns-and-standards.md](./development-patterns-and-standards.md)):

- Controllers never touch Prisma; services never import `@arcaai/database` directly — they use `@arcaai/domains` repositories.
- Entities are created via `XxxFactory.CreateXxx()`, never `new XxxEntity()`.
- Services extend `BaseService` (tenant scoping, `broadcastSysEvent`, tenant guards), map entities to response DTOs, and broadcast `SysEvent` after every mutation.
- Deletes are soft (`resourceStatus: DELETED` via `repository.softDelete()`).
- Python services do not use Prisma; they access Postgres (stt, guardrail) via their own async clients and are otherwise reached only through the gateway.

Shared TypeScript packages: `exceptions`, `types`, `utils`, `tools` (code generators; only `gen:model` scaffolds), `config-*` (eslint/ts/tailwind/rollup), `eslint-plugin-arcaai-internal`, `ui` (`@arcaai/ui`), the contract packages `async-contract`, `workflow-contract` and `json-schema-subset`, and the Node SDK family `vox-node` (`@arcaai/vox-node`), `vox-codegen`, `vox-node-codegen`. Python shared packages: `py-env` (`hope_env`), `py-obs`, `py-otel`, `py-runtime-models`, `py-async-contract`, `py-workflow-contract`. Logging is `LoggingService` in `@arcaai/applications` (the former `logger` package was removed).

Browser SDK packages: `agentic-sdk-v2` (`@arcaai/vox` — Zustand store, consultation client, WS/SSE clients) composing `room` (audio capture + track management) and `stt` (capture helpers + the backend streaming transport), with `pipeline` (sequential/parallel processing primitives) in the same SDK family. The browser runs no model — VAD, denoise, diarization, ASR and NER are server-side decisions of the tenant's published Agents (no in-browser models since SDK 4.0.0).

---

## 6. Model & Configuration Plane

HOPE resolves _which model runs a task, where its provider lives, how it is authenticated, its hyperparameters, and how long it stays resident_ through a **control plane in Postgres that the gateway reads at request time and injects into (or serves to) the stateless Python services**. No Python service reads Postgres directly. Full detail — including resolution cascades, credential encryption, and open tails — is in [model-and-config-plane.md](./model-and-config-plane.md); the summary:

| Concern                           | Mechanism                                                                                                                                                                                                                                                                                       |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin-controllable settings       | Settings registry (`HOPE_SETTINGS_REGISTRY`) + catalog; `EffectiveSettingsService` resolves a registry key with a first-set-wins cascade and refuses `secret` keys                                                                                                                              |
| Task → model selection            | Agent tasks (text generation, ASR, TTS): the tenant's published `Agent` resolved by `AgentAssignment` (department → tenant → none; SYSTEM is never read for content). Inference order for every task: the selected model, the agent's own `AgentModelFallback` chain, the tenant task default, then the platform task default (`AiRoutingPolicy` default rows, `AiRoutingPolicyService.resolveDefault`). `guardrail.*` / `nlp.*` / `harness.*` task keys are platform-only. Owner rule: [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#tenant-self-hosted-providers-and-the-inference-order-owner-decision-2026-11-04-task-1150) |
| Provider location + auth          | `AiProviderConnection`, addressed by `(tenant, service, slug)` with one default per provider; keys as Vault-Transit ciphertext, never returned. A tenant may hold cloud-vendor connections and its own `openai-compatible` endpoints (llm / stt / tts, public HTTPS, treated as `local`); platform engine endpoints stay SYSTEM-only |
| Hyperparameters / concurrency     | The Agent's `parameters`; provider ceilings (`maxConcurrent` / `rpmLimit` / `tpmLimit` / `timeoutS`) live on `AiProviderConnection` |
| Model registry + discovery        | `AiModel` + `AiModelDiscoveryService` merge view (registered vs discovered vs missing-on-server) over server-managed providers                                                                                                                                                                  |
| Model source resolution           | `AiModel.sourceUri` scheme grammar (`hf:` / `file://` / `s3://`) + `localPath` override, honoured by every service's `resolve_model_dir`                                                                                                                                                        |
| Model lifecycle / retention       | load-on-first-request, idle-TTL eviction (default 600 s, pinned models never evicted), set via `global-kv` settings, served over `internal/effective-config` (~60 s apply)                                                                                                                      |
| ASR selection / fallback | A published `SPEECH_TO_TEXT` `Agent` (+ its `AgentModelFallback` chain), resolved department → tenant by `AgentAssignment` / `AsrAgentResolverService` into a `ResolvedAsrSpec`; `agentSlug` is the only client-facing selector |
| Per-tenant identity / tools | `TenantIdentityProvider` (OIDC federation), `McpServer` (harness external-tool registry, Vault-path auth only)                                                                                                                                            |
| Per-tenant STT credentials        | `AiProviderConnection` with `service='stt'`; streaming credentials are injected at session create, batch credentials pulled by the worker via `GET /internal/stt/provider-overrides`; engine fallback comes from the resolved agent's chain |

Runtime services stay stateless with respect to this plane: the config plane degrades safely — an unreachable control plane leaves each service on its own env/bootstrap defaults.

## 7. Deployment Topologies

### 7.1 Local development (Docker Compose + host processes)

Infrastructure runs in containers (`infrastructure/docker/docker-compose.yml` + `docker-compose.dev.yml` profiles); application services run on the host (Node via pnpm/turbo, Python via the `arcaenv` conda env). The infrastructure README is the one home for the compose services, profiles and ports: [`infrastructure/README.md`](../../infrastructure/README.md); day-to-day commands are in [development-guide.md](../operations/development-guide.md).

- Bootstrap: `pnpm setup:dev` (with `setup:dev:observability` / `setup:dev:inference` tiers); infra only: `pnpm infra:dev:up` (`:observability` / `:inference`); everything: `pnpm stack:dev` (`:observability` / `:inference`), `pnpm stack:dev:doctor` for health checks.
- Separate processes: the STT Dramatiq worker (`pnpm stt:worker:dev`), the harness Temporal worker (`pnpm worker:dev`), TTS (`pnpm tts:dev`), the admin console (`next dev -p 5176`).
- Env files: [environment-configuration-reference.md](./environment-configuration-reference.md).

### 7.2 Cluster (k3s + Argo CD)

The cluster manifests are not in this repo. They live in the separate `hope-v2-deployment` repo (Kustomize `deployment/k8s/base/` + overlays); start at `hope-v2-deployment` → `README.md` and `hope-v2-deployment` → `docs/deployment-runbook.md`. Promotion is digest-pinned by CI (`promote-*` jobs in [`.gitlab/ci/deploy.yml`](../../.gitlab/ci/deploy.yml)) into that repo — never by editing the live cluster. The base (`hope-v2-deployment` → `deployment/k8s/base/kustomization.yaml`) carries the application services (api, admin-console, stt + stt-worker, text, guardrail, nlp, tts, harness + harness-worker, vLLM pools, db-migrate, model-publisher) and in-cluster data and observability services (Postgres, MinIO/SILO, Qdrant, Vault, Temporal, Prometheus, Grafana, Loki, Tempo, Alloy). Rules: [`.claude/rules/09-infrastructure-devops.md`](../../.claude/rules/09-infrastructure-devops.md).

### 7.3 Single-server deployment

There is none. `infrastructure/single-deployment/` is the retired Vault HA design record only (see [`infrastructure/README.md`](../../infrastructure/README.md)).

---

## 8. Observability & Security Summary

| Concern            | Mechanism                                                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Logging            | `LoggingService` (JSON stdout → Alloy → Loki, PHI-redacted) in Node; `hope_obs` structlog in Python; one `X-Request-Id` per request + W3C `traceparent` across HTTP, WS and queues |
| Metrics            | `/metrics` Prometheus endpoints on the gateway and Python services; platform-metrics module aggregates via `PROMETHEUS_URL`; Grafana dashboards in `infrastructure/grafana/` |
| Tracing            | OpenTelemetry, opt-in (`OTEL_EXPORTER_OTLP_ENDPOINT` empty by default)                                                                                                       |
| Secrets            | `SecretsService` provider chain (`SECRETS_PROVIDER=env                                                                                                                       | vault | aws | azure | in-memory`); Vault AppRole auth; rotation worker tails Vault audit log |
| PHI encryption     | Vault Transit envelope encryption for clinical free text — plaintext columns dropped; see data model doc                                                                     |
| At-rest encryption | Postgres volumes on LUKS (prod), MinIO SSE (KES/KMS in prod), Redis persistence disabled in dev                                                                              |
| Audit              | `AuditLog` (event-driven via BullMQ, scheduled retention purge), `HarnessAuditEvent` (append-only WORM for clinical attestation), impersonation audit interceptor            |
| Rate limiting      | Tiered throttler (Redis-backed), DB-configured limits (`admin/rate-limit`), per-tenant plan tiers via entitlements                                                           |
