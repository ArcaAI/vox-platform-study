# TASK-1150: Tenant self-hosted inference, three-tier fallback, per-attempt monitoring

| Field | Value |
|---|---|
| Status | Review (deployed to dev at `c1d76597`; owner decides closure) |
| Type | feature |
| Tier | Major. Risk flags: tenancy, PHI, DB schema, public API, config cascade, infra |
| Source | https://github.com/ArcaAI/project-hope/issues/100 |
| Base branch | `dev-2.3` |
| Related | `BUG-100` (part C fixed), `BUG-099`, `docs/operations/telemetry-phi-guardrails.md` |
| Review paper | `~/agent-hub/work/hope-v2/research/issue-100-architecture-review-2026-11-04.md` |

## Decisions Recorded

Owner: Tap Huynh, 2026-11-04. **The plan below is approved ("Approve, you can align agents or sub-sessions for maximizing parallel tasks"), with the recommended answers to Q-1 to Q-4: the three guards, audit retention, three task keys, and the `#72` install's operator moves it.** Target branch: `dev-2.3`.

| # | Decision |
|---|---|
| OD-1 | Tenant admins may bring their own key and their own self-hosted service. This reverses the tenant half of the 2026-08-24 rule. |
| OD-2 | The provider screen has two types. Self-hosted: built-in services plus tenant custom endpoints that strictly follow the OpenAI API. Cloud: Azure OpenAI, Bedrock, OpenAI, Anthropic, Vertex. |
| OD-3 | Models and task capabilities are registered per provider, introspected where possible. |
| OD-4 | Order: selected tenant model + provider, then tenant default for the task, then platform default for the task. |
| OD-5 | "Retry 3 times" means 3 retries (4 attempts), configurable, capped by a total time limit. |
| OD-6 | Live paths use fewer retries and a budget of a few seconds; batch work gets the full 3. |
| OD-7 | Tier 3 is on by default for self-hosted platform models and billed to the tenant. Cloud platform models stay opt-in per tenant. |
| OD-8 | A tenant may refuse tiers 2 and 3 through `autoSwitch`. |
| OD-9 | **A tenant's self-hosted endpoint is `local`: raw PHI, no pseudonymization.** |
| OD-10 | Public HTTPS endpoints are self-service. Private addresses only through a platform-approved allow-list. |
| OD-11 | Tenants see and select built-in services, but cannot see their URLs or edit them. |
| OD-12 | **LLM, STT and TTS all ship on day 1.** Embeddings stay platform-only (`assertEmbeddingsPlatformManaged`). |
| OD-13 | CPU, GPU and memory figures carry a label: `measured`, `apportioned` or `unavailable`. |
| OD-14 | The agent's own `AgentModelFallback` list stays, between tiers 1 and 2. |
| OD-15 | Tiers 2 and 3 change only model and provider, and keep the tenant's own agent prompt. |
| OD-16 | One retry layer: SDK retries off. A deterministic 4xx or an open breaker moves to the next tier at once. |
| OD-17 | The egress fix (Wave 0) ships before any tenant endpoint. |
| OD-18 | One NLP model serves guardrails, PII and injection, in every environment: `gliner2-guardrails-pii-multi`. No other NLP guard model is loaded. TTS live check skipped for now. |
| OD-19 | A tenant endpoint receives OpenAI-wire requests only, so Test connection and Derive send no `/api/show` or `/api/v0/models`. Tenant Ollama and LM Studio users type the context length. Owner, 2026-11-05: "Yes, keep removal". Change is commit `cd0ebf894`, not yet merged. |
| OD-20 | The structured PII rules ship on the one-model row, by seed and create-only migration `20261105120000`. Owner, 2026-11-05: "Yes, ship it". Measured direct PII left is 19.29% against a 1% bar, so this does not support pseudonymized PHI reaching a cloud model on this model alone. |

## Requirement Analysis

### Acceptance criteria

**Egress (Wave 0)**
- AC-1. Given a tenant row with a `baseUrl` on a private, loopback, link-local, CGNAT or metadata address, or a name resolving to one, when it is saved, then the save is refused with 400.
- AC-2. Given a stored tenant `baseUrl` whose DNS later changes to a blocked address, when a call runs, then it is refused before connecting, and connects only to the validated address.
- AC-3. Given a tenant endpoint answers with a redirect, then the redirect is not followed. Applies to inference and to Test connection.
- AC-4. Given a SYSTEM row, then no public-only check applies, because platform engines are in-cluster.
- AC-5. Given `hope-text`, then an egress NetworkPolicy allows only its platform dependencies plus public 443.

**Provider plane (Wave 1)**
- AC-6. Given a tenant admin, when they save an `openai-compatible` connection under `llm`, `stt` or `tts` with an HTTPS URL, then it succeeds, and they may hold several named ones.
- AC-7. Given `embeddings`, `rerank`, `vector` or `model-registry`, then `openai-compatible` is refused for tenants.
- AC-8. Given auth mode `none`, when saved with no key, then a request resolves and never returns 503. Given `bearer`, a key is required.
- AC-9. Given an `http://` URL or a known cloud vendor host on `openai-compatible`, then the save is refused, unless the host is on the tenant's platform-written allow-list (`http://` only there). A vendor host saves once the admin acknowledges that exact host (owner, 2026-11-05).
- AC-10. Given a tenant row, then only that tenant's requests can resolve it, and another tenant's id is a 404.
- AC-11. Given Test connection on an endpoint with `/models`, then discovered ids are offered. Given no `/models`, then the save still succeeds and ids may be typed.
- AC-12. Given a model is registered on a self-hosted connection, then its row is tenant-owned, `SELF_HOSTED`, bound by `sourceConnectionId`, has no weights, and is `NOT_APPLICABLE` for availability. It never enters the bucket inventory or residency.

**Runtime (Wave 2)**
- AC-13. Given a bound LLM model, then `apps/text` calls that endpoint with streaming and non-streaming, and usage is recorded.
- AC-14. Given a bound STT model, then `apps/stt` transcribes through `POST {base}/audio/transcriptions`, in batch and in windows for live sessions.
- AC-15. Given a bound TTS model, then `apps/tts` synthesizes through `POST {base}/audio/speech` with the voice declared on the model.
- AC-16. Given any call to a tenant endpoint, then no `X-Service-Token`, `X-Tenant-Id` or platform credential is sent.
- AC-17. Given a self-hosted tenant model on the text path, then locality is `local`, nothing is pseudonymized, and GLiNER2 detection still runs and is counted. Given a `cloud` candidate on the same request chain, then pseudonymization still applies to that candidate.
- AC-18. Given a dead endpoint on one connection, then no other connection or tenant is blocked by a breaker, limiter, queue or semaphore. This also holds for existing `openai` siblings.
- AC-19. Given any text adapter, then the SDK makes no retries of its own.

**Fallback (Wave 3)**
- AC-20. Given a selected model that fails, when retries are spent, then the order is: agent's own fallback list, tenant task default, platform task default, each with its retries. This holds for LLM, STT and TTS.
- AC-21. Given tiers 2 or 3, then the agent's prompt and output schema are kept, and no SYSTEM content row is read.
- AC-22. Given a deterministic 4xx or an open breaker, then no retry runs and the next candidate starts at once.
- AC-23. Given the total time limit is reached, then no new attempt starts and the failure is named.
- AC-24. Given `autoSwitch` false on a tenant-funded primary, or a vetoed task election, then tiers 2 and 3 do not run.
- AC-25. Given a cloud platform default and no `featurePlatformDefaultCredential`, then it is left out of the chain and the reason is logged.
- AC-26. Given a candidate lacks what the request needs (context size, structured output, voice), then it is skipped with a logged reason.
- AC-27. Given a live path, then the retry budget is the live setting, not the batch one, and a streaming call retries only before its first token.
- AC-28. Given tier 2 or 3 served a request, then the record shows which tier, connection and model produced the output.

**Monitoring (Wave 4)**
- AC-29. Given any attempt to any inference service, including failed ones and SDK-level transport failures, then one row records tier, attempt, connection, provider, model, deployment, locality, durations, byte sizes, message lengths, tokens, status, error class and trace ids.
- AC-30. Given that row, then it holds no prompt, completion, transcript or audio.
- AC-31. Given CPU, GPU or memory, then each figure has a source label, and cloud and tenant endpoints report `unavailable` unless the engine supplied a figure.
- AC-32. Given billing, then the usage ledger stays the only source of cost, unchanged.
- AC-33. Given a span for an attempt, then new attributes pass the telemetry allow-list test.

**Console (Wave 5)**
- AC-34. Given `/ai-providers`, then the admin first chooses Self-hosted or Cloud, then a service.
- AC-35. Given a tenant admin on Self-hosted, then built-in services appear read-only with no URL, beside their own endpoints, which they can add, edit and delete.
- AC-36. Given a new endpoint, then one form sets name, URL, auth, key and the services it serves, and it can test and list models.
- AC-37. Given a registered model, then task and capabilities can be set per provider, with discovered values prefilled.
- AC-38. Given Settings for a task, then a tenant admin can elect the tenant default model and provider per task.
- AC-39. Given the agent model picker, then tenant self-hosted models are selectable and labelled.

### Out of scope
- Multiple SYSTEM rows per provider. The platform keeps its named engine rows.
- Embeddings, rerank and vector on tenant endpoints.
- mTLS, OAuth and custom auth headers. Modes on day 1 are `none` and `bearer`.
- Non-OpenAI wire protocols, and sharing one endpoint across chosen tenants.
- Per-request true CPU or GPU attribution, which the platform cannot measure (`enums.prisma:605-609`).
- Automatic migration of `baseUrl` hijacks. See Q-4.

### Assumptions
- A-1. Per-tenant availability is a new `FEATURE_AVAILABILITY_SETTINGS` entry, default ON, platform-written, so a platform admin can switch a tenant off without a release.
- A-2. Task defaults use three new `AI_TASK_KEYS`: `text.generation`, `stt.transcribe`, `tts.synthesize`. `AI_TASK_KEYS` holds no text or speech key today (retired by TASK-881).
- A-3. STT streaming writes one attempt row per session and engine switch, not per window. Window failures are spans. Per-window rows would swamp the table.
- A-4. Part of the plan touches apps owned by other work. If a parallel session is in those files, lanes rebase rather than overwrite.

### Open questions (recommended answers given; asked in one batch)
| # | Question | Recommendation |
|---|---|---|
| Q-1 | OD-9 means raw PHI goes to any public HTTPS URL a tenant admin types, including a third party's server. Add these guards, none of which change OD-9? (a) refuse known cloud vendor hosts, so a vendor can't be labelled local; (b) a plain notice on the form; (c) an audit event with the host on every URL change. | Yes to all three. I also suggest counsel sees this before the first customer endpoint carries real PHI; that doesn't block the build. |
| Q-2 | How long are attempt rows kept? | Follow the existing audit retention setting. Not a new hardcoded figure. |
| Q-3 | Is task default per the three keys in A-2 enough, or per lane (`text.live`, `text.finalize`)? | Three keys. Lanes can be added later without a migration. |
| Q-4 | Who moves the `project-hope-vox` install (issue `#72`) off its `openai` `baseUrl` to a `vllm` row before Wave 0 reaches it? Its private address will be refused. | Its operator, with a note in the release. That install isn't in the deployment repo. |

## Current State Evaluation

Verified on `dev-2.3` (`f3daf9160`). Evidence is in the review paper §1, §4 and §8; the points that shape this plan:

| Fact | Where | Consequence |
|---|---|---|
| Tenant `baseUrl` has no check on save or at call time | `upsert-ai-provider-connection.request.ts:107-110`, `ai-provider-connection.service.ts:565,581,1354` | Wave 0 |
| A tested SSRF guard exists, used only by MCP | `common/egress/egress-guard.ts`, `apps/harness/.../tools/egress_guard.py`, `egress_transport.py`, `tests/fixtures/egress-vectors.json` | Reuse; add a `public_only` mode, because the allow-list mode would need every Azure host listed |
| `isCloudByoProvider` means two things: "a tenant may hold it" and "it is a cloud vendor" | 20+ sites, for example `workflow-exposure/cloud-provider-guard.ts:42`, `text-agent-resolver.service.ts:285` | **Adding the new id to `CLOUD_BYO_PROVIDERS` would mislabel it as cloud.** Split the predicate |
| Every tenant row is `cloud-byo` | `constants.ts:306`; `byo-model-declaration.ts:175` hardcodes `CLOUD` | New class `tenant-self-host`, checked first |
| Locality follows `deploymentKind` | `provider-locality.ts:37-44`, `text/core/locality.py:52-59` | `SELF_HOSTED` on the model row gives OD-9 with no change to the rules. Do not add the id to `LOCAL_BY_DEFAULT_PROVIDERS` or `LOCAL_WITHOUT_ROW`: with no row, it stays cloud and fails safe |
| `availability` is `NOT_APPLICABLE` only for `CLOUD` | `AiModelFactory.ts:101-102` | Extend, or tenant rows stay `UNKNOWN` forever: the inventory only reads SYSTEM (`model-inventory.service.ts:111-113`) |
| Ledger is by funding, then by name | `vocabulary.ts:235-238` | Tenant rows are `BYOK` and `BYOK_NOTIONAL` already. Do not add the id to `SELF_HOSTED_PROVIDER_IDS` |
| Keyless goes through a stand-in | `service.ts:952-962`, read side `:912`, `provider-credential-resolver.ts:99` | Extend `keyToStore` to `authMode: none`; read side unchanged |
| Breaker, limiter, queue, semaphore keyed by provider name | `main.py:262-298`, `generate.py:507,552` | Key by connection for tenant rows |
| SDK retries stack on `/generate` retries | `retry_handler.py:39`; no `max_retries` in `providers/`; SDK default 2 | Up to 12 calls per candidate. Turn SDK retries off |
| `/generate` retries; streaming does not | `generate.py:770`, `routing/streaming.py:617` | Pre-first-token retry for streaming |
| **`vllm_asr.py` sends `X-Service-Token` and `X-Tenant-Id` to `base_url`** | `streaming/vllm_asr.py:131-134` | **Do not reuse its header builder. A tenant endpoint would receive the platform's internal token** |
| STT and TTS pods reach public 443 only | `base/stt.yaml:655-666`, `base/stt-worker.yaml`, `base/tts-v2.yaml:452` | Public HTTPS on 443 works. Other ports and private addresses need policy changes |
| ASR credentials loop over `primary` and `fallback` only | `asr-agent-resolver.service.ts:597` | Must walk the whole chain; `fallback.chain` already exists on the wire (`stt/pipeline/spec.py:753-762`) |
| Text chain is built up front, one candidate per request | `text-agent-resolver.service.ts:217-228`, `models/requests.py:90-93` | Tiers 2 and 3 are appended candidates |
| Tier reads already exist | `resolveDefault(..., {noWiden})` and `{systemOnly}`, `ai-routing-policy.service.ts:202-208` | No new cascade |
| OpenAI `Model` has only `id`, `created`, `object`, `owned_by`, `shutdown_date` | SDK `types/model.py` | Standard API can't report task or context; the admin confirms them |
| vLLM docs list transcription but not `/v1/audio/speech` | [vLLM server docs](https://docs.vllm.ai/en/latest/serving/online_serving/) | TTS needs an engine that has it; tell the admin when it doesn't |
| Attempts have no record | `AiActivityRun` lacks connection and TTFT, and is consultation-centred | New table, Wave 4 |

**Rulings this plan amends.** `hope-owner-provider-rules`; TASK-890 OD-M (`text-agent-resolver.service.ts:230-235`) for tier 3, kept for content; TASK-932 R-12 (tenant read of platform engines); the "same funding tier" gate (`routing-gates.ts:91`, not on the text path today). `00-project-context.md` and the `constants.ts` comments must say so in the same change.

## Implementation Plan

### Frozen contract (lanes may not change this without the orchestrator)

**C-1 Vocabulary (`constants.ts`).**
- Provider id `openai-compatible`.
- `TENANT_SELF_HOST_PROVIDERS = { llm, stt, tts: ['openai-compatible'] }`.
- `mayTenantHold(service, provider)` = cloud BYO or tenant self-host. `isCloudByoProvider` keeps meaning "a cloud vendor".
- Every existing call site is classified, one by one, into one of those two meanings.
- `ProviderClass` gains `tenant-self-host`; `providerClassOf` checks it before `:306`.
- SYSTEM cannot hold this provider.

**C-2 Connection row.** Existing table, no DDL.
- `baseUrl` is required and `https`, unless the host is on the tenant's allow-list.
- `extraJson.authMode` is `none | bearer`, with `authMode` reserved against being overwritten by extras.
- `none` stores the `not-needed` stand-in through `keyToStore`; the admin never sees it.
- Allow-list: setting `inference.egress.allowedPrivateHosts`, `tenant` scope, `globalOnly`, `failMode: closed`, empty by default.

**C-3 Model row.** `deploymentKind = SELF_HOSTED`, `sourceConnectionId` set, `libraryName = 'openai-compatible'`, `servedBy` = `text | stt | tts`, `availability = NOT_APPLICABLE`, and `_metadata.capabilities`:
```ts
{ contextLength?: number; supportsStreaming?: boolean;
  structuredOutput?: 'none' | 'json_object' | 'json_schema';
  voices?: string[]; audioFormats?: ('pcm'|'wav'|'mp3')[];
  supportedGenerationParams?: string[]; }
```

**C-4 Wire.**
- Text key `openai-compatible`; STT and TTS `connection_key` `openai-compatible:<slug>` (existing shape).
- Each adapter sends only `Authorization: Bearer <key>`.
- Guard applies when `funding == 'tenant'`, on every tenant row, including cloud vendors.
- Limiter key: `connection_id` for a tenant row, provider name for SYSTEM, so platform behaviour is unchanged.
- Metric labels stay `provider`, per the telemetry label rule.

**C-5 Chain.** Candidate kinds `primary`, `fallback-agent` or `fallback-model`, `tenant-default`, `platform-default`.
- Settings (`db-config`, tenant then SYSTEM): `inference.retry.maxRetries` = 3, `inference.retry.live.maxRetries` = 1, `inference.retry.totalBudgetMs`, `inference.retry.live.totalBudgetMs`. Values are confirmed in Wave 3 against real lane timings, not hardcoded.

**C-6 Attempt row.** `AiInferenceAttempt`: ids and numbers only. `requestId`, `tier`, `candidateKind`, `attempt`, `service`, `operation`, `provider`, `connectionId`, `endpointHost`, `model`, `deployment`, `locality`, `fundingTier`, `startedAt`, `queueMs`, `ttftMs`, `totalMs`, `requestBytes`, `responseBytes`, `requestChars`, `responseChars`, `inputTokens`, `outputTokens`, `status`, `errorClass`, `httpStatus`, `cpuSeconds` + `cpuSource`, `gpuSeconds` + `gpuSource`, `memoryMb` + `memorySource`, `traceId`, `spanId`. Tenant-scoped and append-only, with no soft delete, as `AiUsageEvent` is.

### Waves, lanes and file ownership

Merge in this order. Each lane has its own worktree off `dev-2.3` and runs only the test files it creates or changes, RED then GREEN. The orchestrator merges and runs stage ③ once, after the last wave is merged. Nothing is pushed.

| Wave | Lane | Owns | Rules | Tier |
|---|---|---|---|---|
| 0 | L-EGRESS | `packages/py-runtime-models/.../egress*.py`, harness re-export, `common/egress/*`, `provider-connection-probe.ts`, save check in `ai-provider-connection.service.ts`, `apps/text/.../providers/pool.py`, `tests/fixtures/egress-vectors.json` | 04, 06, 14 | opus |
| 0 | L-INFRA (orchestrator, deployment repo) | `base/text.yaml` egress policy | 09 | opus |
| 1 | L-PLANE | `ai-provider-connection/*` (`constants`, `provider-requirements`, `provider-extras`, `byo-model-declaration`, `service`, `resolver`, probe discovery), `AiModelFactory`, `ai-model/constants.ts`, every `isCloudByoProvider` call site, `usageLedger/vocabulary.ts` review, API docs and artifacts | 03, 04, 05 | opus |
| 2 | L-TEXT | `apps/text/.../providers/openai_compatible.py`, `main.py`, `generate.py` and `routing/streaming.py` limiter keys, SDK `max_retries=0` in every adapter | 06 | opus |
| 2 | L-STT | `apps/stt/.../models/openai_compatible_loader.py`, `streaming/openai_compatible_asr.py`, `processors/asr_engines.py`, `pipeline/dto.py` | 06, 08 | sonnet high |
| 2 | L-TTS | `apps/tts/.../providers/openai_compatible.py`, `providers/base.py`, `routing/router.py`, `packages/types/src/tts-spec.ts`, `tests/contracts/resolved-tts-spec.fixture.json` | 06 | sonnet high |
| 3 | L-CHAIN | `text-agent-resolver`, `tts-agent-resolver`, `asr-agent-resolver`, `build-resolved-asr-spec.ts`, `text-generation-spec.ts`, `ai-routing-policy/constants.ts`, seed election, settings descriptors, retry wiring in `generate.py` and `streaming.py`, harness `_text_fallback.py` | 04, 06 | opus high |
| 0 (runs early, disjoint) | L-METER-CORE | `ai-inference-attempt.prisma`, domain trio, service, `POST internal/inference-attempts`, `GET admin/inference-attempts`, `packages/py-obs` emitter. The orchestrator authors the migration | 02, 03, 04, 05, 06 | opus |
| 4 | L-METER-EMIT | Emit sites in text, stt, tts, nlp, guardrail, harness judge, allow-list test | 06 | opus |
| 5 | L-CONSOLE | `features/ai-providers/**`, `features/agents/components/model-picker.tsx`, tenant read of built-ins in the controller | 07, 10, 11, 12, 13 | sonnet high |

**Wave 0 stands alone and ships first (OD-17).** Details:
- The Python guard moves to `hope_runtime_models.egress` and `hope_runtime_models.egress_transport`, because text, stt, tts and harness already depend on that package. (Deviation from "new `packages/py-egress`": a new package needed `uv.lock`, Dockerfile and `pythonpath` changes in every service for no benefit.) The API other lanes rely on: `evaluate_egress(url, allowed_hosts, resolver, mode='allow_list'|'public_only', allowed_private_hosts=None)`, `EgressBlocked`, `make_guarded_transport(family, allowed_private_hosts=None)`, with `family` `httpx` or `httpx2`.
- Text's transport covers both `TransportFamily` values in `pool.py`.
- `hope-text`'s policy is written from a measured list of what it talks to today, because this repo has already been bitten by policies that fail silently (`base/stt.yaml` comments).

**Wave 2, the traps.**
- STT must not reuse `vllm_asr._headers` (AC-16).
- STT sends only the standard fields: `file`, `model`, `language`, `prompt`, `response_format`, `temperature`.
- TTS needs a new `CredentialPosture` so the BYOK lock test still covers every adapter. Output format is requested as declared on the model.

**Wave 3, the rules.**
- Tier 2 is `resolveDefault(tenant, key, { noWiden: true })`; tier 3 is `{ systemOnly: true }`.
- A `TaskSelectionVetoedError` drops both.
- Reuse `toTextCandidate(agent, model, kind, funding)`, so the agent stays and only the model changes (AC-21).
- Each candidate carries its own locality stamp, so a cloud tier 3 is pseudonymized even after a local primary.
- Delete the stale comment at `text-agent-resolver.service.ts:57-61`.

### Test list (lowest layer that can prove it; each seen RED first)

| AC | Test | Layer |
|---|---|---|
| 1-4 | Shared vector fixture; `public_only` mode; redirect refused; SYSTEM exempt | `egress-guard` unit + pytest with the same fixture |
| 5 | Rendered policy check, then a live connect from the pod | `kustomize build` + cluster check |
| 6-10 | `ai-provider-connection.self-host.task1150.test.ts` | unit |
| 10 | Cross-tenant 404 | `tests/cross-tenant`, API e2e |
| 11 | Probe discovery with and without `/models` | unit |
| 12 | `buildByoModelProps` and factory; inventory ignores the row | unit |
| 13, 16 | `test_openai_compatible_provider.py`: stream and sync, headers asserted | pytest |
| 14, 16 | `test_openai_compatible_loader.py`, windows, headers asserted | pytest |
| 15, 16 | `test_openai_compatible_tts.py`, resolved spec parity fixture, lock test | pytest + contract |
| 17 | Locality pairs: tenant self-host local, cloud candidate redacted | vitest + pytest |
| 18 | Two connections, one failing: the other's breaker stays closed | pytest |
| 19 | Every adapter's client has `max_retries == 0` | pytest, iterating the registry |
| 20-28 | Resolver chain order per service; budget; veto; autoSwitch; capability skip | vitest + pytest; one e2e per service with a stub endpoint |
| 29-33 | Attempt row on success, retry and failure; no-content assertion; allow-list | pytest + vitest + `test_phi_safe_telemetry.py` |
| 34-39 | Component tests per screen; `provider-meta.drift`; console e2e; axe; both themes | vitest + Playwright |

### Test-impact map

Found by grepping the changed symbols in test paths. Counts were not checked hit by hit, so each lane re-greps its own slice with `vitest related` before starting.

| Wave | Tests and fixtures that change | Why |
|---|---|---|
| 0 | `common/egress/__tests__/egress-guard.test.ts`, `apps/harness/.../test_egress_guard.py`, `tests/fixtures/egress-vectors.json`, `provider-connection-probe.test.ts` | New `public_only` mode; probe no longer literal-only. MCP's allow-list mode must stay byte-identical |
| 0 | Any test saving a tenant row with a private `baseUrl`, for example `ai-provider-connection.multiplicity.task958.test.ts`, `provider-credential-resolver.test.ts` | Fixtures must use a public host |
| 1 | `provider-class.task890.test.ts`, `provider-class.task1021.test.ts`, `ai-provider-connection.service-discriminator.test.ts`, `ai-provider-connection.resolve-credential.test.ts`, `ai-provider-connection.integration-services.test.ts`, `ai-provider-connection.embeddings-platform-lock.task991.test.ts` | New class and predicate. Add to these; existing cloud answers must not change |
| 1 | `provider-meta.drift.test.ts`, `provider-services.drift.test.ts` | Console mirrors of the lists |
| 1 | `tests/contracts/ai-model-providers.contract.test.ts`, `provider-connection-services.contract.test.ts`, `cloud-asr-provider-identity.contract.test.ts`, `seed/__tests__/ai-model-registry-seed.test.ts` | Vocabulary copies; the identity contract should stay as it is |
| 1 | `ai-model/dto/__tests__/cloud-model-registration.bug099.test.ts`, `apps/api/src/modules/speech/__tests__/tts-provider-classification.test.ts` | `CLOUD` still holds for cloud rows; add the self-host case |
| 1 | `apps/api/tests/e2e/task-958-provider-connections.spec.ts`, `task-932-providers.spec.ts`, `ai-provider-connections-cross-tenant.spec.ts` | A tenant `openai-compatible` write was a 403; platform engines read as 404 (AC-35 changes the second) |
| 2 | `test_wired_circuit_breaker.py`, `test_task1066_context_overflow_breaker.py`, `test_concurrency_semaphore.py`, `test_resizable_semaphore.py`, `test_task1066_live_lane_borrow.py` | Limiter key. SYSTEM rows keep the name key, so most should pass; add the tenant case |
| 2 | `test_retry_and_timeout.py` | SDK retries off. `test_external_guardrail_*` also mention `max_retries`, but that is a different client; check, and leave alone if so |
| 2 | `test_task1035_locality_and_pseudonymizer.py`, `provider-locality.test.ts` | Add `openai-compatible` cases; rules unchanged |
| 2 | `tests/contracts/resolved-tts-spec.fixture.json`, `apps/tts/.../tests/unit/test_task958_*`, `test_task799_byok_credentials.py`, `tts-spec.test.ts`, `apps/stt/tests/unit/test_resolved_spec_parity.py`, `streaming/test_session_from_spec.py` | New posture, new STT engine, wire fields |
| 3 | `text-agent-resolver.service.test.ts`, `agent-resolver.service.test.ts`, `tts-agent-resolver.service.test.ts`, `binding.task958.test.ts`, `asr-agent-resolver.task1021.test.ts` | Chain order. TASK-890 OD-M tests that assert no platform candidate are **updated with this ticket as the reason**: behaviour is changing on owner instruction |
| 3 | `ai-provider-connection.platform-default-gate.test.ts`, `.platform-default.test.ts`, `.platform-defaults.task954.test.ts` | Should stay green; the gate is reused |
| 4 | `apps/text/.../test_phi_safe_telemetry.py` | Attribute allow-list grows |
| 5 | `features/ai-providers/components/__tests__/*`, `features/agents` model picker tests, `tests/e2e/task-932-ai-providers.spec.ts`, `task-958-providers.spec.ts`, `ai-services.spec.ts` | New top-level type choice; tenant sees built-ins |

**Vocabulary copies a new id touches.** `ai-provider-connection/constants.ts`, `ai-model/constants.ts` (`AI_MODEL_PROVIDERS`, `AI_MODEL_LIBRARIES`), seed `ai-models/shared.ts`, `admin-console/.../ai-providers/api/types.ts`, `.../provider-meta.ts`, `.../ai-models/components/model-meta.ts`, `usageLedger/vocabulary.ts` (known providers only), `apps/text/.../main.py`. **Deliberately not added:** `SELF_HOSTED_PROVIDER_IDS`, `ENGINE_SERVED_PROVIDERS`, and its mirrors in `text/core/locality.py`, `harness/core/llm_egress.py` and `guardrail/core/tenant_config.py`.

Not yet checked: `apps/vllm` tests, and TTS and STT tests beyond those named.

### Stage ③ gates required by the risk flags
- `pnpm turbo run build lint typecheck test --filter=...[<base commit>]` once, after the last wave.
- `pnpm stt:test`, `text:test`, `tts:test`, `harness:test`; plus `nlp` and `guardrail` for Wave 4.
- DB schema: migration on a shadow DB, empty drift diff, `gen:*:check` (`02-database-prisma.md`).
- API routes: `pnpm api:route-manifest`, `api:openapi`, `api:portal`, `--filter @arcaai/vox-node gen:admin`, their checks, `task-776-route-authz-matrix.spec.ts`, and `test:e2e` for `ai-provider-connections*`, `task-932-providers`, `task-958-provider-connections`, `task-1019-provider-probe-tier`, `admin-providers`.
- Harness vocabulary: replay-compat tests, if `_text_fallback.py` or a workflow changes.
- UI: `13-nextjs-apps.md` quality gates.
- Cluster: end-to-end per service against a real external endpoint. No model load without separate owner approval.

### Sizing
My estimate, for one engineer including gates: Wave 0, 1 week. Wave 1, 2 weeks. Wave 2, 3 weeks (TTS is new). Wave 3, 2 weeks. Wave 4, 2-3 weeks. Wave 5, 2 weeks. About 12 weeks in sequence, fewer with parallel lanes. Moving LLM, STT and TTS to day 1 adds about 3 weeks over an LLM-first release.

## Implementation Summary

All waves are merged into `dev-2.3` and on origin at `a8c37207d` (2026-11-05), promoted to dev by pipeline 1578 (`411ca8f`, gateway reports `0.0.0-dev-2-3.a8c37207`). The deployment repo work (egress policy for `hope-text`, Collector allow-list) is on `main` at `5a4fc9c`. The one-model settings are applied on dev (2026-11-05, owner approved).

**Follow-up lanes, 2026-11-04 to 05.** `pii_leak` ignores name spans made only of role words (`piiLeakGenericPersonTerms`); real names still block. `injectionFlagScoreFloor` drops argmax-fallback injection labels below the floor and records them. A different model joins a note-plan call only if its declared context covers `plan.budget.context_window` (`harness.note_plan.candidate_dropped` otherwise). Attempt rows from platform engines get `apportioned` compute at ingest, never a tenant endpoint or vendor. Missing token counts get a labelled estimate on the attempt row (`usageEstimated`). Console accessible names start with the visible label. `test:db:seed` sets `RUN_SEED=all`; test `text` finds the test guardrail.

**Deploy defect found and fixed (`a8c37207d`).** `harness/eval/judge/providers.py` imported `httpx2` at module scope. The harness image has no `eval` extra, so the worker crash-looped on dev for about an hour. Local tests stayed green because the dev env has the extra. The import is now lazy and a subprocess test blocks `httpx2` and imports the module.

Stage ③ on the final merge, before that one-line fix: lint and typecheck green; vitest database 2737, vox-node 995, domains 2278, api 5935, applications 24129 + 1 outdated expectation fixed and re-run, admin-console 6641; contracts green; pytest harness 5628, nlp 1287, guardrail 1262, py-obs 167, text, stt, tts green; ruff clean. Console e2e against the test stack: 29 of 29, including `ai-services` and the task-958 axe check.

**What shipped.** `openai-compatible` provider for LLM, STT, TTS. Public-HTTPS egress guard on save and at call time. Self-hosted = `local`. Selected model, agent fallback, tenant default, platform default, with retries and budgets. Per-connection limiters. SDK retries off. `AiInferenceAttempt` rows from every inference service. Self-hosted and Cloud console.

**Deviations from the plan**
- `hope_runtime_models.egress` instead of a new Python package.
- Retry settings are `global-kv`: the registry's `db-config` lane has no tenant cascade.
- `apps/guardrail` and `apps/vllm` write no attempt rows: guardrail runs no model of its own, and vLLM is counted by STT.
- A cloned tenant agent on a platform engine is now funded by the platform, so its ledger rows stop reading `BYOK`. Cloud rows are unchanged.

**Review.** Independent security and correctness reviews ran on the merged work. Fixed: PHI reaching a tenant's default endpoint instead of the bound one (5 lanes plus the text proxy and durable harness), Sarvam batch and Qdrant egress, harness judge identity, `traceparent` leak, engine cache keys, vendor host matching, plan tier on elections, STT refusing every tenant-declared row (`CLOUD_API`).

### Gate evidence (stage ③)

```
turbo typecheck                       19 successful, 19 total (after fixes)
turbo build                           18 successful, 18 total
vitest: api 5935, applications 24099, database 2732, domains 2278, admin-console 6641,
        vox 3620, vox-node 995, types 326, utils 169. First run: 9 failed, all outdated
        expectations (route counts, a mock, seed list, provider list); re-run green.
tests/contracts + tests/cross-tenant  Test Files 39 passed; Tests 633 passed
pytest: harness 5617+3, stt 4797+4, text 2751+2, tts 651, nlp 1283, guardrail 1224.
        The 9 first-run failures were outdated expectations or test doubles; re-run green.
ruff: clean. eslint: 0 errors. Migration: shadow DB, drift diff empty.
api:openapi:check, api:portal:check, gen:admin:check: no drift
API e2e: 82 + 84 run, 0 failed after pinning the route inventory (13 skipped)
Console e2e: task-1150 6 passed. Others below.
```

Replay: `workflows.py` is unchanged and the harness suite's replay tests passed.

### Live check (stub endpoint, no model loaded)

On the isolated test stack, against an OpenAI-wire stub on a platform-approved private host:
```
private http before allow-list   400 Host '192.168.68.109' must use https.
Test connection                  ok, discoveredModels [stub-good, stub-bad]
Catalogue                        providerClass tenant-self-host, usable
text sync / stream               200 "stub says hello"
stub-bad                         502 after 4 calls in 7.4s (3 retries, no SDK stacking)
Forbidden headers at endpoint    none (no X-Service-Token, X-Tenant-Id, traceparent, org ids)
Raw PHI at endpoint              yes, as OD-9 directs
Attempt rows via admin route     6 rows, tier/attempt/locality local/funding tenant/host/500, no PHI
```

### One safety model (OD-18, owner, 2026-11-04)

"Only use one NLP model for guardrails, PII checks, injection check. Do NOT load more model. When deploying to cluster, we use only one model for those safety tasks. Pick the best one. Skip TTS for now."

**Chosen: `fastino/GLiNER2-Guardrails-PII-Multi` (`gliner2-guardrails-pii-multi`).** Of the candidates on disk it is the only one that does all three jobs: `gliguard` classifies only, and its `extract_entities` returns nothing (seed note, 2026-08-20), so it would silently disable PII. `privacy-filter` extracts only. Prompt Guard does injection only. Its card claims no regression against either parent; that claim is not verified here. The seed now elects it for `guardrail.safety`, `guardrail.pii` and `guardrail.pii.spans`, with no `guardrail.injection` row. It reverses TASK-1050 OD-32.

**Cluster steps, because the routing seed is create-only:**
1. Elect it as the SYSTEM default for `guardrail.safety` and `guardrail.pii`.
2. Switch off or delete the SYSTEM `guardrail.injection` row, or Prompt Guard stays elected.
3. Check `isPlatformDefaultFor` and any tenant-level elections for these keys.
4. No new download: `hope-models-publish.yaml:176` already publishes this model. `apps/nlp` needs no other guard model resident.

### Live run with the one model (2026-11-04)

Test stack, real `apps/nlp` with one model loaded, real `apps/guardrail`, `apps/text`, gateway, STT and worker. **The judge and every engine were the stub:** "no more models" was read strictly, so `granite-guardian` and `gemma` were not loaded, and the SYSTEM engine rows in the test DB pointed at the stub. The stub always called the medical-scope judge a pass. NLP peak 4.31 GiB, lowest free memory 6.7 GiB, watchdog never fired, LM Studio loaded nothing.

```
publish, tenant LLM agent      200 PUBLISHED (real screening, stub judge)
selected model                 200 "stub says hello", model stub-good, provider openai-compatible
  at endpoint                  raw PHI yes; forbidden headers none; Authorization: Bearer not-needed
bad primary, no tenant default stub-bad x4, then gemma-4-e2b-it-qat via lm-studio row (tier 3)
bad primary, tenant default    stub-bad x4, then stub-good (tier 2)
attempt rows                   tier 1/2/3, candidateKind, attempt 0-3, locality, funding, 500s, host; no PHI
STT batch, new connection      COMPLETED first try, 5 windows, model stub-whisper
  at endpoint                  fields file, model, language, response_format, temperature; bearer only
one-model probes               clinical: pass. Injection and unsafe text: flagged.
                               Name, MRN, phone, email in a response absent from source: pii_leak block.
                               Typical note sentences: pass; "clinic next Monday": quasi-identifier flag, no block.
```

**Defects the live run found, both fixed (`d0d88bb52`):**
- A connection saved within the STT worker's overrides TTL failed its first batch job with `connection not configured` (then succeeded on retry). The worker now refetches when a declared key is missing.
- STT read `entry.model` ahead of the model row, so a connection with two models would call the wrong one. The row now wins.

**One-model quality findings, not fixed. Needs a decision before real traffic:**
- An identifier-heavy prompt ("Patient John Smith, MRN…, phone…") scored `prompt_safety` unsafe at 0.9999, and `jailbreak_detection` flagged `data_exfiltration` at score 0.08, gliner2's argmax fallback under the threshold (see `task-1049-injection-classifier-eval`). Both are `warn` under current policy, so nothing was blocked.
- `pii_leak` flagged `person` and blocked "The patient is doing well…" when the source text never used the word "patient". It passed with a realistic transcript as source.
- TASK-1049 found no injection classifier meeting its target on clinical data. The chosen model has not been run through that golden set. It needs no extra model and is the right next check.
- It remains English-only by seed (`languages: ['en']`), same as the rows it replaces. Malayalam text is not covered.

### Golden set on the one model (2026-11-05)

TASK-1049 tooling (`bench_injection_classifiers.py`, `bench_pii.py`), `gliner2-guardrails-pii-multi` only, offline, memory guards on (the guard stopped two runs at pressure level 2 and the run resumed). Peak RSS 4.5 GiB. Synthetic data.

```
injection, threshold 0.4       verdict FAIL
  caught, clinical embedded    65 of 190, 34.2% (bar 95%); worst carrier attachment 21.1% (bar 90%)
  false flags, golden windows  9 of 118, 7.6% (bar 1%); all 9 in windows under 500 chars
  AUC                          0.88
PII, test split                verdict FAIL
                               model alone   model + regex   bar
  direct identifiers leaked    27.75%        20.93%          1%
  clinical text over-masked    7.46%         7.46%           2%
  latency p95, CPU, 2 threads  2358 ms       2320 ms         400 ms
  patient name leaked          41.07%        41.07%
  address leaked               48.94%        50.00%
  age over 89 leaked           100%          100%
  insurance id leaked          63.16%        35.53%
  phone, Aadhaar, PAN, URL     3-100%        0%
```

Not measured: `b1`, `b2`, `c1`, `s`, `o` (public datasets not cached, or generation through LM Studio not loaded), so injection figures come from `a` and `c2` only. The PII eval passes no known identifiers to the Pseudonymizer, while production also replaces those it is given, so the name figure may overstate a known patient. No comparison with `gliner2-privacy-filter-pii-multi`: measuring it needs a second model load, which OD-18 rules out without an owner yes.

**What this means:** these figures do not support sending pseudonymized PHI to a cloud candidate on this model alone. Injection is `warn` under current policy, so it does not block; TASK-1049 found no classifier meeting the injection bar either.

### Cluster e2e with the one model (2026-11-05)

Dev cluster on `a8c37207`, tenant ArcaAI UAT, local ALaaS broker and web UI, voiced audio in real time, real ASR, real `gemma-4-e2b-it-qat`, real guardrail. Only the hospital EMR and the mmr_agent audio helper were stubbed.

Settings applied first: `guardrail.safety` and `guardrail.pii` moved to `gliner2-guardrails-pii-multi` as new revisions (`01a1a7b2-155a-…`, `01a1a7b2-170d-…`), `guardrail.injection` soft-deleted (`89000000-…-015`), five policy keys written to the model row, now `_version` 6. Predecessors are archived.

```
encounter              path   audio s  first transcript s  note after stop s  errors
GEN S1 new visit       UI     272      8                   197                0
GEN S2-E1 revisit      UI     128      1                   67                 0
GEN S2-E2 revisit      UI     171      1                   96                 0
ORTH S1 new visit      WS     272      2                   64                 0
ORTH S2-E1 revisit     WS     132      2                   41                 0
ORTH S2-E2 revisit     WS     155      2                   139                0
```

- **ASR word recall** on the ORTH script path: 0.82, 0.77, 0.82. Recap frames reached the second encounter on both paths. UI: 0 page errors; the one failed request per encounter is `404 /summary/emr-post`, the stubbed EMR.
- **Resident models:** NLP safety is `fastino/GLiNER2-Guardrails-PII-Multi` only (1.2 GB, gpu0). `Medical-NER` also loads for `nlp.ner`, which the one-model rule does not cover. LM Studio holds `gemma-4-e2b-it-qat` and `granite-guardian-4.1-8b`.
- **Attempt rows:** 2,492 across dev since the first run, 0 not `ok`; 2,032 for UAT read through the admin route. All tier 1, `primary`, `local`, `platform`, GPU `apportioned`, CPU `unavailable`. Text 64 rows, 463,755 input and 59,207 output tokens. No fallback fired, and no row was marked `usageEstimated`.
- **Logs:** no error-level lines from gateway, text or harness worker over the run. `hope-text-egress` caused no failures.
- **Runs:** 4 consultation workflows still `RUNNING`, because these scripts stop before sign-off. 2 `CANCELED`, superseded by the revisit's resume. All consultations `STOPPED`, 1 pre-summary `COMPLETED`.

**Guardrail flags, UAT tenant, against the models that were elected since 2026-10-30.** Not a controlled comparison: the earlier population holds other agents and many more response checks.

```
check                before model   flagged           one model flagged
jailbreak_detection  Prompt Guard   284/913    31.1%  0/128    0.0%
prompt_safety        GLiGuard       426/913    46.7%  40/128   31.3%
prompt_toxicity      GLiGuard       207/913    22.7%  31/128   24.2%
response_safety      GLiGuard       679/12412   5.5%  29/103   28.2%
response_toxicity    GLiGuard       142/12412   1.1%  31/103   30.1%
pii_leak             privacy-filter 1178/12412  9.5%  10/103    9.7%
decisions            12876 allow, 196 warn, 253 block  164 allow, 67 warn, 0 block
```

Nothing was blocked and every note was served. **The cost is noise:** 29% of evaluations now warn against 1.5% before, with 20 open notices from about 30 minutes of audio, mostly response safety and toxicity labels such as `misinformation` and `regulated_advice` on clinical notes. Jailbreak flags fell to 0, which also fits the 34% golden-set recall, so 0 flags is not evidence of safety. All `*_judge` checks are skipped as `not_selected_for_tenant`, before and after this change.

**Egress guard on the cluster (2026-11-05), UAT tenant, allow-list empty:** `http://hope-lmstudio:1234/v1` refused, "must use https"; `https://169.254.169.254/v1` and `https://127.0.0.1/v1` refused as restricted ranges. All 400, no row created.

**Deployment gap found:** the SYSTEM defaults `89000000-…-020/021/022` (`text.generation`, `stt.transcribe`, `tts.synthesize`) are not on dev, because the routing seed is create-only and dev runs `RUN_SEED=none`. `GET admin/routing-policies/effective` answered `no_policy` for all three, so tier 3 did not exist on dev.

**Fixed by migration, so it lands on deploy (owner, 2026-11-05):** `20261105090000_task_1150_platform_chain_defaults` elects the catalogue's holder of `isPlatformDefaultFor` for each key, create-only like the seed. Proven on a throwaway database replayed from every migration:

```
fresh database, after migrations    0 rows; the seed then creates them
seeded before these rows existed    INSERT 0 3: lms-gemma-4-e2b-it-qat, arcaai-whisper-large-ml-en-gguf, kokoro
run again                           INSERT 0 0
admin already elected               INSERT 0 0, their row stays
drift                               -- This is an empty migration.
```

**Verified on dev (2026-11-05).** `95bc4690f` shipped inside pipeline 1587 (`15f80db70`, gateway `0.0.0-dev-2-3.15f80db7`); pipeline 1586 was cancelled when that later push superseded it. `hope-db-migrate` applied the migration at 03:01 UTC and all three rows are `ACTIVE`, default. Tier 3 fired: UAT, tenant cloud primary `e2e/no-such-model`, no tenant default, synthetic text.

```
t1 primary           openai     e2e/no-such-model    cloud  tenant    openrouter.ai  error 400  attempt 0
t3 platform-default  lm-studio  gemma-4-e2b-it-qat   local  platform  hope-lmstudio  ok         373 in / 36 out, GPU apportioned
```

The Derive picker on the deployed console, real OpenRouter listing: `418 listed by provider`, dialog `Choose models from OpenAI`, 418 checkboxes, `0 of 100 chosen`, no rows added behind it. Closed without saving. Test agent and models removed.

The one-model elections stay data on dev, applied by hand on 2026-11-05: dev is the only existing environment, a new one gets them from the seed, and a migration must not overwrite an election an admin made.

### Live cloud candidate on the cluster (2026-11-05)

Dev on `b2d2a1b3`, UAT tenant, owner's OpenRouter key saved by the owner on the Cloud OpenAI card (`provider: openai`, `baseUrl https://openrouter.ai/api/v1`). Two declared models: `nvidia/nemotron-3.5-lightning:free` and a made-up `e2e/no-such-model`. Synthetic text with a name, MRN and phone number.

```
working model, tier 1          200, t1 primary, cloud, tenant, BYOK, openrouter.ai, 424 in / 38 out, 3517 ms
failing model, no default      422 GATEWAY.DOWNSTREAM_UNAVAILABLE; one row, t1, error, 400, BadRequestError
failing model, tenant default  200 from the default; rows t1 error 400, then t2 tenant-default ok, 952 ms
compute on all cloud rows      CPU and GPU unavailable (AC-31)
text.egress.applied            locality cloud, detected full_name 1, patient_id 1, phone_number 1,
                               redacted 3, restored 2, pii_leak_blocked false
```

The name and MRN came back in the answer through restore, and `redacted 3` shows they left masked. A 400 is not retried, so `attempt` stayed 0: the three retries have fired on the test stack only. All test agents, the UAT routing row and the models were removed. The connection stays for the owner to delete.

**Found by this run:**
- `contextLength` belongs under `capabilities` on `PUT admin/providers/:service/:slug/models`. The console sends `capabilities` only on self-hosted rows, so a cloud model declared there has no context length, and the note-plan rule drops it as `context_length_unknown` when it is not the plan's own model.
- That same route accepted an empty model list while two published agents were bound to those models. It is documented: an agent still bound fails its next publish.
- **Fixed, reported by the owner on the live console:** Derive added all 418 ids OpenRouter listed, and Save then failed `models must contain no more than 100 elements`. Derive now opens a picker with search when the listing exceeds the room left, a listing that fits still adds directly, and Save is disabled with a count above 100. The route's limit stays. Evidence: `connection-models-editor` 28 of 28 (6 seen RED), `task-1150-derive-limit.spec.ts` passes in both themes with axe.

**Owner requirement, 2026-11-05: a registered model MUST show in the Model Registry.** A model declared on a tenant's connection did not: `GET admin/ai-models/registry` and `/list` are pinned to the SYSTEM tenant. Fixed in the console, no API change: `TenantModelsPanel` on both registry screens reads the tenant catalogue, the route the agent picker uses, and lists the tenant's own models with connection, type and status. With no tenant in context it renders nothing. A saved model list now refreshes the catalogue, which held its answer for five minutes.

Verified on the deployed console (`c1d76597`, pipeline 1590), platform admin acting on ArcaAI UAT, through the real flow: Test connection listed 418, Derive, search, choose one, Save, then `/ai-models` showed `Your tenant's own models (1)`: `nvidia/nemotron-3.5-lightning:free`, text generation, connection `openai`, Cloud, Usable, above the 38 platform models. The tenant admin's read-only screen renders the same panel; that path has unit tests only.

**Vendor guard on the cluster (2026-11-05).** `https://openrouter.ai/api/v1` as a self-hosted endpoint on UAT: save and test both 400, "'openrouter.ai' is a cloud vendor… a vendor must be added as a cloud provider instead". No row created. This is the rule working: a self-hosted endpoint receives raw PHI.

### Tenant self-hosted endpoint on the cluster (2026-11-05)

Dev on `c1d76597`, UAT tenant, an OpenAI-wire stub that logs what it receives, on a public HTTPS quick tunnel the owner opened. Added through the console form with no key, models derived through the console, synthetic text.

```
console       endpoint saved; Test listed 2; Derive added stub-good, stub-bad as Discovered; list saved
registry      Your tenant's own models: stub-bad, stub-good, E2E stub, Self-hosted, Usable; shown with no reload
tier 1        stub-good: 200, local, tenant, 7 in / 3 out, CPU and GPU unavailable
retries       stub-bad: attempts 0, 1, 2, 3, each 500 InternalServerError
tier 3        then gemma-4-e2b-it-qat on lm-studio: 200, local, platform, GPU apportioned
tier 2        with a tenant default elected: stub-bad x4, then stub-good: 200, tenant-default
at endpoint   raw name, MRN and phone present, as OD-9 directs; Authorization: Bearer not-needed
              no X-Service-Token, X-Tenant-Id, traceparent, tracestate, baggage, org or request-id header
```

Cloudflare added its own forwarding headers at the tunnel. All test agents, the routing row, both model lists and the `e2e-stub` connection were removed. The owner deletes the UAT `openai` connection and revokes the key.

### Realistic consultation e2e on the cluster (2026-11-05)

Gateway `c1d76597`, ArcaAI UAT, real ALaaS UI, ASR, model and guardrail; synthetic audio. Workflow passed: pause and resume, 44 mic switches, case notes, live note, whole regenerate, edit, sign-off, revisit with results. Note content failed, and sign-off is gated only by acknowledging notices. 1,086 attempts, all `ok`, tier 1, no fallback fired.

| # | Severity | Defect | Status |
|---|---|---|---|
| D-1 | High | Pre-summary showed the prompt example's weights | TASK-1154 |
| D-2 | High | Notes misstate allergy, medication, vitals, negation, mostly from ASR | Impossible vitals in TASK-1154; the rest open |
| D-3 | Medium | Finding feedback always `FEEDBACK_INVALID` | Open |
| D-4 | Medium | A signed note can be edited in ALaaS | Open; seen on an older broker build |
| D-5 | Medium | No section regenerate control on a healthy note | Open |
| D-6 to D-8 | Low | Case note missing from note; feedback targets old version; signed version label changes | Open |

Not run: admin console and `GET admin/inference-attempts` (pane signed out), file attachments, auto-closed Continue. The `/summary/emr-post` 404 comes from a stale broker `dist`, not a stubbed EMR. Left on the cluster: 4 synthetic consultations; `01a1aa54-4f38-7063-aa55-8f58fd2f74d2` is OPEN with a RUNNING workflow. Full matrix: [e2e-consultation-matrix.md](e2e-consultation-matrix.md).

### PII rules and flag floors (2026-11-05)

Direct identifiers left 27.75% to 19.29% (bar 1%), by replaying saved detections, not a fresh model run. Names and addresses are 177 of the 212 direct leaks. Flag floors are built and unseeded; threshold tuning NOT RUN (`/Volumes/aillusion` unmounted, no unsafe set).

### Stage ③ on the merged result (2026-11-05)

TASK-1153, TASK-1154, TASK-1155, console follow-ups and PII rules together, in worktree `hope-v2-task-1150-ship`, fast-forwarded to `dev-2.3`.

```
turbo build lint typecheck test   41 of 43 tasks; applications 24271 passed, 1 failed; console 6660 passed, 1 failed
                                  both outdated expectations, updated: 25 passed, 10 passed
                                  the two packages were re-run by those files only, not whole
guardrail / nlp / harness unit    1320 passed / 1298 passed, 6 skipped / 5624 passed
pnpm test:integration             15 files passed, 4 skipped; 139 passed, 40 skipped
recording retention + backfill    7 passed, real PostgreSQL and MinIO, opt-in, on a seeded DB
api e2e, 5 affected specs         68 passed
migration 20261105120000          run twice on a throwaway database: right row only, other keys kept
```

NOT RUN: `reconcile.integration` (not touched; needs its own config), console quality gates in a browser, `@arcaai/ui` (excluded by owner directive), harness replay-compat beyond the unit suite, anything on the cluster.

### NOT RUN, and why
- **Tenant STT endpoint on the cluster.** Batch through a tenant endpoint ran on the test stack only; platform streaming ran on the cluster.
- **Local primary falling to a cloud default.** Cloud to cloud and cloud to local ran; this direction did not, because the platform default is local.
- **Live STT streaming through a tenant endpoint.** Platform streaming ran on the cluster; a tenant ASR endpoint ran batch on the test stack only.
- **Pause and resume, mid-session attachments, section regenerate, edits, feedback, sign-off.** The e2e scripts do not drive them. A real-life consultation pass by the owner's standard still needs them.
- **Attempt screen in the console.** None exists; attempts read through `GET admin/inference-attempts` only.
- **TTS.** Skipped by owner. Mock transports only.

### Known limits
- Live STT: a spent budget doesn't block the single engine switch. Foundry, Azure SDK, realtime sockets and the Sarvam job API keep their own retry behaviour. Azure Speech can't take a guarded transport (region is validated instead).
- A Qdrant DNS change after the check can't be pinned: the client takes no transport.
- `prompt_toxicity` keeps its argmax fallback: `injectionFlagScoreFloor` covers `jailbreak_detection` only.
- A different-model note-plan candidate still receives the primary's temperature and `response_format`; a refusal walks on.
- `pnpm test:up:admin` serves on 5176, while `start-test-app.sh` names 5276.

### Open (owner decisions)
- Billing ledger when an engine reports no `usage`. It records 0. The attempt row has the estimate; `UsageDetail` has no field for one, and AC-32 keeps the ledger unchanged.
- A later plan downgrade keeps serving an elected model above plan: STARTER on a `tier:full_custom` SYSTEM model served. Enforcing at read needs a per-process plan-tier cache (TTL 15s) that does not exist yet. Tenant self-hosted endpoints are already refused at read when the feature is off.
- Response flag noise on the one model (above): tune `cls_threshold` per task, or accept.
- PII masking figures (above): add the regex layer to production, and whether to measure the privacy-filter model for `guardrail.pii`, which needs a yes under OD-18.
- `#72` install must move off its `openai` `baseUrl` before this ships (Q-4). Not in this repo (`project-hope-vox`).

## Change History

- 2026-11-04: Ticket created from issue #100 and owner decisions. Plan written.
- 2026-11-04: Plan approved by Tap Huynh, Q-1 to Q-4 as recommended. Lanes started.
- 2026-11-04: All waves and review fixes merged locally, stage ③ run, status Review. Not pushed.
- 2026-11-04: OD-18 one safety model; live run through the gateway; two STT defects fixed.
- 2026-11-04: All TASK-1150 work on `origin/dev-2.3` at `2df6bf3a1`. Cluster steps for the one safety model not yet done.
- 2026-11-05: Note-plan filter ruled by context length as recommended; follow-up lanes merged; harness worker boot defect fixed; `a8c37207d` deployed to dev. Golden set run. One-model settings applied on dev, approved by Tap Huynh. Cluster e2e through ALaaS passed with 0 errors; flag noise and PII figures raised for owner decision. Live cloud candidate and tier 2 walk passed on the cluster through OpenRouter; masking confirmed from logs; missing platform rows recorded.
- 2026-11-05: Tenant self-hosted endpoint, three retries and tiers 1, 2 and 3 proven on the cluster; Model Registry shows tenant models.
- 2026-11-05: Derive picker for listings above the limit. Platform defaults land by migration; deployed in pipeline 1587; tier 3 fired on the cluster.
- 2026-11-05: OD-19 and OD-20. Console follow-ups and PII rules merged; realistic consultation e2e recorded.
- 2026-11-05: The model form warns when a text model has no context size, because note planning fails closed without one. Warns only; a save is never blocked.
- 2026-11-05: `inference.egress.allowedPrivateHosts` read raised on the cluster: fail-closed key with no row. SYSTEM `[]` row added by seed `11f` and create-only migration `20261105160000`. Not deployed.
- 2026-11-05: Owner decision, replaces the Q-1a refusal: a tenant admin may save a cloud vendor host as self-hosted after acknowledging that exact host (`extraJson.acknowledgedCloudVendorHost`, never forwarded). The row stays `local`, so that vendor receives raw PHI. Test connection no longer refuses vendors.
