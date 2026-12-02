# Self-hosted inference engines: wiring and local serving

Purpose: how `apps/text` reaches a self-hosted LLM engine, how to run vLLM / llama.cpp / TEI locally through the Compose `inference` profile, and where the
cluster-side serving docs live. Last verified: 2026-11-30 against hope-v2@dev-2.3 (`infrastructure/docker/docker-compose.dev.yml`, `apps/text/src/text/providers/`,
the connection seed) and `hope-v2-deployment` (`deployment/k8s/base/`); no cluster was read.
See also: [model-retention.md](model-retention.md) · [`vllm-whisper-serving.md`](../../architecture/vllm-whisper-serving.md) · [`model-and-config-plane.md`](../../architecture/model-and-config-plane.md)

## Index

- [model-retention.md](model-retention.md) — when a model loads, how long it stays resident, how to change that at runtime
- Cluster deployment of the serving tiers (LM Studio, vLLM pools, model bucket, scaling) is owned by `hope-v2-deployment` → `docs/model-bucket-and-serving.md`,
  `docs/inference-scaling.md`, `docs/inference-scaling-runbook.md`
- The Whisper ASR pool (`apps/vllm`) is documented in [`apps/vllm/README.md`](../../../apps/vllm/README.md) (API, pools, admission, pins, sizing, runbook) and
  [`vllm-whisper-serving.md`](../../architecture/vllm-whisper-serving.md) (serving practices)

## Local serving

`apps/text` (port 8862) is the only service that dials a self-hosted LLM engine. Local dev defaults to LM Studio or Ollama; vLLM, llama.cpp and TEI embeddings run
through the Compose `inference` profile for smoke-testing.

```bash
mkdir -p infrastructure/docker/models/llama-cpp   # pre-stage a GGUF here first
pnpm infra:dev:up -- -e                            # or: pnpm infra:dev:up:inference
#   vLLM        -> :8000  (loopback only; OpenAI wire /v1, /health, /metrics)
#   llama.cpp   -> :8080  (/completion, /health, /slots)
#   TEI bge-m3  -> :8871  (/embed, /health)

curl -fsS http://localhost:8000/health && echo " vllm healthy"
curl -fsS http://localhost:8000/v1/models | jq '.data[].id'
curl -fsS http://localhost:8080/health && echo " llama.cpp healthy"
curl -fsS http://localhost:8080/completion -d '{"prompt":"Say hello in one word.","n_predict":16,"cache_prompt":true}' | jq '{content, timings}'
```

Compose variables (read by [`docker-compose.dev.yml`](../../../infrastructure/docker/docker-compose.dev.yml); compose and port details are owned by
[`infrastructure/README.md`](../../../infrastructure/README.md)): `VLLM_MODEL`, `VLLM_MAX_MODEL_LEN`, `VLLM_GPU_MEM_UTIL`, `HF_TOKEN`, `LLAMA_CPP_MODELS_DIR`,
`LLAMA_CPP_MODEL`, `LLAMA_CPP_CTX_SIZE`, `HOPE_TEI_EMBED_MODEL`, `TEXT_VLLM_PORT`, `TEXT_LLAMA_CPP_PORT`, `HOPE_TEI_EMBED_PORT`. Images are pinned (no `latest`).

## How Text reaches an engine

Text holds no engine endpoint of its own. Every self-hosted adapter is fail-closed on a caller-supplied `base_url`; to make an engine reachable, a row is seeded or
written in `AiProviderConnection` (SYSTEM tenant for a platform default):

| Column | vLLM | llama.cpp |
|---|---|---|
| `service` | `llm` | `llm` |
| `provider` | `vllm` | `llama-cpp` |
| `baseUrl` | `http://<host>:8000/v1` (includes `/v1`; `/health` and `/metrics` sit at the root) | `http://<host>:8080` |
| `enabled` | `true` | `true` |

Resolution is tenant to SYSTEM, fail-closed when neither exists: an absent row means "no opinion"; a disabled row is a veto in both tiers. The tenant rules for
self-hosted endpoints (a tenant's own `openai-compatible` endpoint, public HTTPS only) are in
[`00-project-context.md`](../../../.claude/rules/00-project-context.md#tenant-self-hosted-providers-and-the-inference-order-owner-decision-2026-11-04-task-1150).
The seed ships the generic `vllm` LLM row **disabled** (retired, TASK-1188 P1-OD-1) and the platform `lm-studio` row enabled; see
[`17-ai-provider-connection.ts`](../../../packages/database/src/prisma/db_main/seed/17-ai-provider-connection.ts).

Text generation selects its model through the tenant's assigned `TEXT_GENERATION` agent; `AiRoutingPolicy` is the selection tier only for the non-agent peer services
(`apps/guardrail`, `apps/nlp`).

vLLM and llama.cpp are first-class Text providers ([`vllm.py`](../../../apps/text/src/text/providers/vllm.py), [`llama_cpp.py`](../../../apps/text/src/text/providers/llama_cpp.py)),
not the generic `openai_compat` adapter re-pointed: distinct engine identity in stats and spans, native `/health` at the server root, and structured-output routing (vLLM's
native `response_format` json_schema on vLLM >= 0.8; the `guided_json` fallback is a hardcoded property of the provider, deliberately not an env var). llama.cpp accepts
a `json_schema` field or a raw GBNF grammar via `context.grammar`, and `cache_prompt: true` reuses the KV cache of a stable prefix.

## Gotchas

- Neither vLLM nor llama.cpp for text generation has a cluster manifest: `hope-v2-deployment` → `deployment/k8s/base/` carries `lmstudio.yaml` and `vllm-services.yaml`
  (the Whisper ASR pool template). Do not plan a cluster rollout around a generic vLLM or llama.cpp LLM tier without an owner decision.
- The cluster GPU budget is shared and finite, with no VRAM isolation between time-sliced consumers: a serving tier scaled up without accounting for STT risks a CUDA OOM whose
  victim is decided by allocation order. Capacity facts: [`09-infrastructure-devops.md`](../../../.claude/rules/09-infrastructure-devops.md#topology-proxmox-estate-verified-2026-09-02).

## Related

- [`06-python-services.md`](../../../.claude/rules/06-python-services.md) — Python service configuration rules, including "no second inference stack"
- [`09-infrastructure-devops.md`](../../../.claude/rules/09-infrastructure-devops.md) — GPU capacity, cluster topology, configuration tiers
