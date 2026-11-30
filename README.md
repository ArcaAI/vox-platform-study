# HOPE Monorepo — multi-tenant healthcare AI platform

A medical AI platform (clinical consultation transcription, medical NLP, LLM summarization,
guardrails, clinical documentation harness) built as a Turborepo + pnpm monorepo.
Node >= 22.12 (`engines`), pnpm 10.34 (`packageManager`), TypeScript 6.0, Python 3.11.

Last verified: 2026-11-30 against hope-v2@9454ba28f.

## Layout

```
apps/
  api/              NestJS 11 API gateway (8868) — auth, multi-tenancy, REST/WS/SSE
  stt/              FastAPI (8861) — speech-to-text, multi-model ASR, diarization + batch worker
  text/             FastAPI (8862) — multi-provider text generation / summarization
  guardrail/        FastAPI (8863) — content-safety, PII, medical validation
  nlp/              FastAPI (8864) — medical NER, classification, diagnosis suggestions
  harness/          FastAPI (8866) — clinical documentation harness + Temporal worker
  tts/              FastAPI (8865) — text-to-speech, multi-provider (Azure + local Kokoro/Indic Parler)
  vllm/             FastAPI (8867) — vLLM serving pools (Whisper ASR), OpenAI wire; Linux + CUDA only
  mcp/              @arcaai/mcp — MCP server over the gateway route catalog (stdio, or HTTP 8870)
  admin-console/    Next.js 16 (5176) — operator UI, BFF auth + gateway proxy

packages/
  # Backend (DDD layers: database -> domains -> applications -> apps/api)
  database/          @arcaai/database — Prisma 7 multi-file schema, client extensions
  domains/           @arcaai/domains — entities, factories, mappers, repositories
  applications/      @arcaai/applications — application services, DTOs, NestJS modules
  exceptions/, types/, utils/   shared exception hierarchy, types, utilities
  tools/             @arcaai/tools — CLI code generators (entity/mapper/repository/...)

  # Browser SDK family + non-browser server SDK
  agentic-sdk-v2/    @arcaai/vox — browser React SDK for medical consultations
  vox-node/          @arcaai/vox-node — non-browser server SDK, zero runtime deps
  vox-codegen/       @arcaai/vox-codegen — tenant context-schema -> TypeScript CLI
  vox-node-codegen/  private, generates hope.admin.* for @arcaai/vox-node from the gateway route manifest
  room/, stt/, pipeline/   browser audio capture + backend streaming transport, sequential/parallel
                     processing (no in-browser models — VAD/denoise/ASR are server-side, chosen by the ASR Agent)

  # Shared cross-language contracts and Python glue
  async-contract/, py-async-contract/     shared async job/webhook contract (TS + Python mirror)
  workflow-contract/, py-workflow-contract/   workflow node/action vocabulary contract (TS + Python mirror)
  json-schema-subset/   the JSON-Schema subset the platform accepts (shared validator/types)
  py-env/            shared env-file loader Python services import (mirrors the TS env resolver)
  py-obs/            shared structured-logging + OpenTelemetry runtime for the Python services
  py-otel/           shared OTel trace-propagation helpers for the Python services
  py-runtime-models/ shared model-lifecycle contract (idle-TTL / LRU / pin / VRAM)

  # UI & config
  ui/                @arcaai/ui — shared React component library (shadcn/Radix, Tailwind v4)
  config-eslint/, config-rollup/, config-tailwind/, config-ts/   shared build/lint/style configs
  eslint-plugin-arcaai-internal/   custom architecture lint rules

infrastructure/     Local-dev Docker Compose + Vault HA design record (retired) — see infrastructure/README.md
scripts/            Dev/test/CI operational scripts — see scripts/README.md
tests/              Shared test helpers, fixtures, contracts, cross-tenant fixture, SDK E2E, isolated test infra
docs/               architecture/ guides/ implementation/ operations/ research/ traceability/ — see docs/README.md
```

Cluster (k3s + Argo CD) deployment manifests live in the **separate** `arca/hope-v2-deployment`
repository, not in this one — there is no `deployment/` directory here.

## Commands

```sh
# Prerequisites: Node.js >= 22.12, pnpm 10, Docker, conda + uv (Python services),
# LM Studio on :1234 for local LLM inference

pnpm install         # 1. Install dependencies (+ gitleaks pre-commit hook)
pnpm setup:python    # 2. Create the shared conda env `arcaenv` (Python services)
pnpm setup:dev       # 3. Infra up + DB schema/seed + Vault bootstrap (idempotent)
pnpm build           # 4. Build everything
pnpm stack:dev       # 5. Start the full clinical-workspace stack
pnpm stack:dev:doctor   # 6. Verify all services are green
```

For the full setup guide, daily workflows, testing, and troubleshooting, see
[docs/operations/development-guide.md](docs/operations/development-guide.md).

| Command | Effect |
|---|---|
| `pnpm stack:dev` | Start the default app stack (api, stt, stt-worker, text, guardrail, nlp, harness, worker, checkpoint-worker, admin) |
| `pnpm stack:dev -- text worker` | Start a subset of the stack |
| `pnpm stack:dev:down` | Stop services previously spawned by `stack:dev` (pidfile-based; no-op if none) |
| `DRY_RUN=1 pnpm stack:dev` | Print the launch plan without starting anything |
| `pnpm stack:dev:doctor` | Health-check all services, docker infra, LLM engines, and the STT key |
| `pnpm infra:dev:up` | Start docker infra (base + vault, temporal, rag profiles; `infra:dev:up:inference` adds inference engines) |
| `pnpm infra:dev:down` / `infra:dev:status` / `infra:dev:logs` | Stop / inspect / follow docker infra |
| `pnpm api:dev` | Start the API Gateway (development) |
| `pnpm stt:dev` / `text:dev` / `nlp:dev` / `guardrail:dev` / `harness:dev` / `tts:dev` / `vllm:dev` | Start one Python service (each has a `:dev:watch` scoped-reload variant) |
| `pnpm worker:dev` | Start the harness Temporal worker |
| `pnpm stt:worker:dev` | Start the STT Dramatiq batch worker |
| `pnpm mcp:dev` | Start the MCP server (stdio; HTTP on 8870 with `MCP_TRANSPORT=http`) |
| `pnpm admin:dev` | Start the admin console (Next.js dev, port 5176) |
| `pnpm build` | Build all packages and apps |
| `pnpm test:unit` / `test:integration` / `test:e2e` | Run the TypeScript test suites (`.env.test`, isolated infra) |
| `pnpm <svc>:test` | Run a Python service's pytest suite (`stt`, `text`, `nlp`, `guardrail`, `harness`, `tts`, `vllm`) |
| `pnpm db:all && pnpm build` | Full reset: push DB (destructive), seed, build everything |
| `pnpm db:studio` | Open Prisma Studio |
| `pnpm gen:token` | Generate a dev JWT token |

Python dev services bind `127.0.0.1` by default; export `HOST=0.0.0.0` to expose one on the LAN
deliberately.

See [scripts/README.md](scripts/README.md) for the complete script reference.

## Ports

API 8868 · STT 8861 · Text 8862 · Guardrail 8863 · NLP 8864 · TTS 8865 · Harness 8866 · vLLM 8867 · MCP 8870 (HTTP mode) · Admin console 5176 ·
Postgres 5432 · Redis 6379 · MinIO 9000/9001 · Qdrant 6333 · Vault 8200 · Temporal 7233 (UI 8233). The isolated test stack uses its own
ports (Postgres 5433, Redis 6380, MinIO 9002, Qdrant 6335, Vault 8201). Authoritative list: [docs/architecture/overview.md](docs/architecture/overview.md).

## How it works

| Concern | Where it lives |
|---|---|
| Layer dependency chain for a full-stack change | Database (Prisma) -> Domain (entity/factory/mapper/repo) -> Application services -> API controller — see `.claude/rules/01-development-workflow.md` |
| Ticket workflow, doc locations, monorepo map | `.claude/rules/00-project-context.md` |
| Per-domain coding standards | `.claude/rules/02-*.md` through `13-*.md`, indexed in `.claude/rules/README.md` |

### Documentation

| Resource | Description |
|---|---|
| [docs/README.md](docs/README.md) | Documentation index — start here |
| [docs/operations/development-guide.md](docs/operations/development-guide.md) | Developer guide: setup, daily workflows, testing, troubleshooting |
| [docs/operations/local-development.md](docs/operations/local-development.md) + [infrastructure/README.md](infrastructure/README.md) | Local environment and Docker infrastructure |
| [docs/architecture/overview.md](docs/architecture/overview.md) | System topology, ports, data flows, deployment topologies |
| [docs/architecture/development-patterns-and-standards.md](docs/architecture/development-patterns-and-standards.md) | Coding patterns and layer standards (code-verified) |
| [docs/guides/](docs/guides/) | Client integration and user guides |
| [docs/operations/](docs/operations/) | Runbooks, release notes, observability, testing |
| [docs/research/](docs/research/) | Research and evaluation reports |
| [docs/traceability/index.md](docs/traceability/index.md) | Capability -> code -> tests mapping |
| [docs/implementation/](docs/implementation/) | Active ticket-based implementation documentation |

### Tech stack

| Layer | Technology |
|---|---|
| Monorepo | Turborepo + pnpm workspaces |
| API Gateway | NestJS 11, TypeScript 6.0 |
| Python Services | FastAPI, Python 3.11 (conda `arcaenv` + uv workspace lock) |
| Database | PostgreSQL 18, Prisma 7 |
| Cache/Queue | Redis 8, BullMQ |
| Object Storage | MinIO (SILO, the `pgsty/silo` community fork) |
| Vector DB | Qdrant |
| Workflows | Temporal (clinical documentation harness) |
| Speech | TTS (Azure Speech + local Kokoro/Indic Parler); STT (multi-model ASR) |
| Secrets | HashiCorp Vault (Transit PHI encryption, dynamic DB creds) |
| Frontend SDK | React 19, TypeScript |
| Admin Console | Next.js 16 App Router, React 19, Tailwind v4 |
| Testing | Vitest, Playwright, pytest |
| Infrastructure | Docker Compose (local dev); k3s + Argo CD in the separate `arca/hope-v2-deployment` repo |

## Related

- [docs/README.md](docs/README.md) — documentation index
- [scripts/README.md](scripts/README.md) — complete script reference
- [tests/README.md](tests/README.md) — shared test tree and infra
- [infrastructure/README.md](infrastructure/README.md) — local Docker infrastructure
- [.claude/rules/README.md](.claude/rules/README.md) — AI coding-assistant rule index
