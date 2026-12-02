# Lessons — model platform, providers and residency

Findings from building the model registry, provider routing, structured-output routes and GPU residency control. Each entry is a dated record; where a fix is named it landed in the ticket cited.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (symbols and migration names re-checked with `git grep` / `git ls-files`; behaviours are as of their dates).
See also: [`../../architecture/model-and-config-plane.md`](../../architecture/model-and-config-plane.md), [`../../architecture/vllm-whisper-serving.md`](../../architecture/vllm-whisper-serving.md), [lessons index](README.md).

## Contents

- [Structured output: Anthropic routes by schema shape — 2026-11-05, TASK-1156, TASK-1158](#structured-output-anthropic-routes-by-schema-shape--2026-11-05-task-1156-task-1158)
- [Structured output: Bedrock routes by id namespace — 2026-11-05, TASK-1159](#structured-output-bedrock-routes-by-id-namespace--2026-11-05-task-1159)
- [A new SYSTEM election needs a data migration — 2026-11-05, TASK-1150](#a-new-system-election-needs-a-data-migration--2026-11-05-task-1150)
- [Model registry: publisher worker and platform-only routes — 2026-09-29, TASK-1019](#model-registry-publisher-worker-and-platform-only-routes--2026-09-29-task-1019)
- [Model registry: tenant read-only view and registration traps — 2026-09-30, TASK-1023](#model-registry-tenant-read-only-view-and-registration-traps--2026-09-30-task-1023)
- [Residency control and GPU placement — 2026-10-09 .. 2026-10-11, TASK-1055](#residency-control-and-gpu-placement--2026-10-09--2026-10-11-task-1055)
- [LM Studio capacity and the reasoning leak — 2026-10-14, TASK-1069](#lm-studio-capacity-and-the-reasoning-leak--2026-10-14-task-1069)

## Structured output: Anthropic routes by schema shape — 2026-11-05, [TASK-1156](../../archive/TASK-1156-Anthropic-Structured-Output-And-Thinking/README.md), [TASK-1158](../../archive/TASK-1158-Bedrock-Claude-Request-Shapes/README.md)

Anthropic `output_config.format` caps a request at 16 union and 24 optional parameters, and the seeded live-turn schema has 40 to 44 unions (4 per section), so it can never use that route. `anthropic.transform_schema` (0.122.0) raises on `type: [X, "null"]`, so type arrays must become `anyOf` first, and it would close a free-form object to empty. Moving everything to `output_config.format` looks right and would break live notes.

- Decide by schema shape, never by a Claude model list (`apps/text/src/text/core/structured_output.py`: `MAX_UNION_PARAMETERS`, `MAX_OPTIONAL_PARAMETERS = 24`).
- Bedrock Converse uses the same module with a limit of 12 optionals, not 24 (`BEDROCK_MAX_OPTIONAL_PARAMETERS`, [TASK-1158](../../archive/TASK-1158-Bedrock-Claude-Request-Shapes/README.md)); AWS lists Converse on every Claude card even though Anthropic documents it only to 4.6.
- Schemas sent this way must hold no PHI, because they are cached for up to 24 hours outside the PHI protections.

## Structured output: Bedrock routes by id namespace — 2026-11-05, [TASK-1159](../../archive/TASK-1159-Bedrock-Non-Claude-Structured-Output/README.md)

Reading all 138 Bedrock model cards: on `bedrock-runtime` most non-Claude families have structured outputs and no client tool, Nova and Llama have tools and no structured outputs, and forced `toolChoice.tool` is documented only for Claude 3 and Nova. Five Llama cards and Writer X4/X5 refuse a tool on `ConverseStream`. Repairing the tool alone would have sent tools to models that have none. Cards say "structured outputs" without naming the API, and AWS's guide shows `response_format` for open-weight models, so `outputConfig` on those families is unverified without a real key.

Routes live in `apps/text/src/text/providers/bedrock.py`. GPT cards require `additionalModelRequestFields.text.format.strict` with every field in `required`, and only GPT-6.1 Sol names `ConverseStream`. Nova allows only `type`, `properties` and `required` at the tool schema root. Card pages exist as `.md` under `docs.aws.amazon.com/bedrock/latest/userguide/`, linked from `model-cards.md`. See the previous entry.

## A new SYSTEM election needs a data migration — 2026-11-05, [TASK-1150](../../archive/TASK-1150-Tenant-Self-Hosted-Inference/README.md)

`seed/16-ai-routing-policy.ts` is create-only and dev runs `RUN_SEED=none`, so a new SYSTEM election exists only on a fresh database; the tier 3 election of [TASK-1150](../../archive/TASK-1150-Tenant-Self-Hosted-Inference/README.md) was silently absent on dev until migration `20261105090000_task_1150_platform_chain_defaults` added it. Owner rule (2026-11-05): "we need things landed on Day-1 after deployment", because manual cluster steps get missed. When a change adds a platform row a feature needs, ship a create-only data migration beside the seed entry: the same rule, `NOT EXISTS` plus `ON CONFLICT DO NOTHING`, no `UPDATE`, so an admin's election stays; on a fresh database it inserts nothing and the seed creates the rows. Precedent for the shape: `bug_088_openai_transcribe_supports_realtime`. The same applies to guardrail availability defaults (see [guardrail and safety lessons](guardrail-safety.md#a-seed-never-reaches-a-running-environment--2026-11-06)).

## Model registry: publisher worker and platform-only routes — 2026-09-29, [TASK-1019](../../archive/TASK-1019-Model-Registry-HF-Publish-Unregister-And-Status/README.md)

[TASK-1019](../../archive/TASK-1019-Model-Registry-HF-Publish-Unregister-And-Status/README.md) shipped platform-only registry routes (super admin, no working tenant), `hub/preview` and `register-from-hub`, `unregister` (409 `MODEL_IN_USE`, purge removes all versions), `download-missing`, one `lifecycle` status per `AiModel`, residency state `failed`, and a separate model-publisher worker (`apps/api/src/model-publisher.main.ts`, `pnpm publisher:dev`) that alone holds the `hope-models` write and delete key pair. Traps that cost a fix round:

- A second Nest root (the worker) must re-register every global module `AppModule` registers at its root (`BlobStorageModule.forRoot()` was missing). Module-graph tests passed; only booting `dist/model-publisher.main.js` against unreachable Redis and Postgres exposed it. DI resolves before `onModuleInit` touches the network, so that boot is a cheap, safe DI proof.
- An `env`-tier descriptor with `failMode: 'closed'` becomes required in the gateway's `parseApiEnv` boot schema. A key only another process reads must go in the exclusion set in `apps/api/src/config/env.schema.ts` (`NOT_READ_BY_THIS_PROCESS`).
- Under `SECRETS_PROVIDER=vault`, `SecretsService` has no env fallback: a secret delivered by `secretKeyRef` env cannot be read as `vault-kv`.
- `@Optional()` with a `Pick<…>` parameter type emits `Object` and Nest silently injects `undefined`: always `@Inject(Token)` ([gotchas](../../operations/testing/gotchas.md#gates-that-stay-green-while-the-product-is-broken)).
- "Stored key fallback" probe checks must test the cleaned body value (`null` or whitespace bypassed `=== undefined`).

Driving it live: platform-wide routes (registry, residency) need a super admin logged in without a tenant key; `tenantKey: '__GLOBAL__'` binds the session to the Global tenant and every such route answers 403. Local services read Hugging Face weights from `~/.cache/hope-hf`, not the bucket, so bucket-served serving is provable only on a cluster.

## Model registry: tenant read-only view and registration traps — 2026-09-30, [TASK-1023](../../archive/TASK-1023-Model-Registry-Access-Simple-Registration-And-Job-Control/README.md)

Owner decisions: registry management is disabled for all tenants for now (the toggle `modelRegistry.tenantManagement.enabled` exists, default off, and grants nothing); every tenant admin sees the list read-only; a tenant job never falls back to the platform Hugging Face token. Traps:

- The boot audit `auditAdminControllersDeclareCorrectSvcScope` (`apps/api/src/bootstrap/service-account-surface-audit.ts`) refuses a `svc:admin:<area>:read` plus `:manage` pair on an admin controller unless the twin ends in `:write`. Tenant-visible read routes under `admin/ai-models` belong on `AiModelCatalogueController`. Unit tests passed; only booting the API caught it.
- `AiModel(tenantId, slug)` is unique over soft-deleted rows but `findBySlug` sees only ENABLED, so re-registering an unregistered model hit a raw `PERSISTENCE.UNIQUE_CONSTRAINT_VIOLATION`. Use `resolveRegistrationSlug` (reads every status through an explicit `resourceStatus: { in: [...] }` filter).
- `POST admin/ai-models/download-missing` on a dev DB queues every seeded self-hosted model (22, multi-GB); never call it in a live proof.
- `.env.dev` can be regenerated with `MODEL_STORE_PUBLISHER_*=CHANGE_ME`, which MinIO rejects as an opaque S3 `UnknownError` (3 retries). For a local proof start the publisher with host-env keys taken from the MinIO keys (host env wins over the file).
- Console e2e: Next 16 dev blocks `127.0.0.1` for `/_next` resources, so use `localhost`; API e2e against the dev gateway without the test DB uses `SKIP_DB_PRECHECK=true RESET_DB=false`; parallel logins trip the login throttle (429).

## Residency control and GPU placement — 2026-10-09 .. 2026-10-11, [TASK-1055](../../archive/TASK-1055-Model-Residency-Admin-Control-And-GPU-Placement/README.md)

LM Studio is controlled through an in-container residency agent on port 8869 (SDK channel, full serving profile); stt and nlp agents take `device`; the console has a GPU picker with capacity advice. Rollout order: push the application first and let promotion pin the new digests, then push the deployment (stt and nlp get `CUDA_VISIBLE_DEVICES=0,1`). Traps found late:

- New Nest DTO classes declared after the class that references them crash the gateway at boot (decorator-metadata TDZ); vitest never sees it, `pnpm api:route-manifest` did. Regenerate artifacts before calling a gate green.
- Making a second GPU visible changes behaviour silently: HF `device_map="auto"`, the llama.cpp layer split and stt `detect_execution_profile()` (2 GPUs gives 40 streams, embedding on `cuda:1`). Defaults had to be pinned to `cuda:0`.
- Pod readiness on a sidecar-style agent is a single point of failure for all LLM traffic; readiness stays on the daemon.
- Residency is per pod: the nlp HPA scaled to 2 and console actions landed on random pods, so `hope-nlp` was pinned to max 1 (stt already 1). Never raise a GPU service's replicas without per-pod residency.
- After a reseed only ArcaAI's `consultation.appointmentDay.timeZone` (`Asia/Kolkata`) must be re-set (working-tenant POST, registry PUT with `scope: 'tenant'`, then DELETE).
- A dev reseed activates every seed change other tasks merged since the last reset: it turned on [TASK-1050](../../archive/TASK-1050-Guardrail-Safety-Judge-Prompt-Set/README.md)'s `guardrail.injection` election of Prompt Guard 2 whose gated weights were never published, taking prompt screening down tenant-wide (fail-closed 503). Before a reseed, diff the routing and model seeds since the last reset and check each elected model's weights are in the bucket (`hf/hub/models--…` for name-only nlp loads).
- Publishing a model live: an out-of-band Job rendered from `base` lacks the `environment: dev` pod label, so `allow-intra-platform` drops its MinIO traffic (a `probe: cannot list` that looks like a credential error); after publishing into `hf/hub`, the consuming pod's s3fs keeps a cached "not found" and needs a rollout restart; restrict a publish to the approved model with a dedicated ConfigMap whose other lists are empty. Gated multi-file repos publish through `hope-v2-deployment` `out-of-band/hope-models-publish.yaml` `hf.private.tsv` with `quant=files:a,b,c`. New text env vars are refused by `test_task799_config_surface`; serve them through the gateway's effective config.
- Never unload Gemma on a pre-[TASK-1055](../../archive/TASK-1055-Model-Residency-Admin-Control-And-GPU-Placement/README.md) image (readiness deadlock). The shared checkout can hold another session's uncommitted edits that fail unrelated tests: run the final gate in a clean worktree at the merge commit.

## LM Studio capacity and the reasoning leak — 2026-10-14, [TASK-1069](../../archive/TASK-1069-Note-Generation-Performance/README.md)

Dev LM Studio running `gemma-4-e2b` ([TASK-1069](../../archive/TASK-1069-Note-Generation-Performance/README.md) load test and reasoning A/B): idle per-stream decode about 57 to 64 tokens/s, aggregate plateaus at about 100 to 115 tokens/s from 4 streams (at most 1.8x). The KV cache is one 65,536-cell pool (`kv_unified=true`) shared by 8 slots: 8 note-sized calls overflowed it and all failed after 84 s, and `hope-text` `liveLaneContextTokens` of 72,000 exceeds the pool. Prefix reuse works only from an idle slot (a prime warms one call). `reasoning_effort:"none"` still reasons on 5 of 9 production-shaped finalize calls (0 of 187 section-only), and one note came back empty. Finalize output split: sections 41%, sources 38%, redactions 22%. Slow notes in e2e were load (22 tokens/s with 3 sessions), not reasoning; the 120 s client timeout was the failure ([TASK-1068](../../archive/TASK-1068-ALaaS-Redesign-E2E-Fixes/README.md)). Do not assume parallelism scales on this box: check the KV budget before fan-out and treat reasoning-off as unreliable. Related: [testing lessons](testing-and-verification.md#cluster-e2e-alaas-and-tenant-admin-authoring--2026-10-09-task-1058).
