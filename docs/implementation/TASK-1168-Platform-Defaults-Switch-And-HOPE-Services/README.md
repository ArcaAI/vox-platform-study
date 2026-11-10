# TASK-1168: Tenant "Follow platform defaults" switch, tenant fallback choice wins, HOPE services in Providers

| Field | Value |
|---|---|
| Status | Completed — closed by the owner 2026-11-10. Merged into `dev-2.3`; gate ③, API e2e, runtime check and axe green. Not pushed. |
| Type | feature (+ refactor of console wording) |
| Tier | **Major**. Risk flags: config tier / cascade (inference order), public API contract (new setting keys, new error code, new read route), tenancy / authz (who writes the switch) |
| Base branch | `dev-2.3` |
| Parent | AI Platform review 2026-11-10 (hub: `work/hope-v2/research/ai-platform-review-2026-11-10.md`); follows TASK-1150 and TASK-1166 |
| Ticket number | Confirmed by the owner 2026-11-10 ("Yes, open TASK-1168") |

## Summary

Give a tenant admin one tenant-wide "Follow platform defaults" switch, with an override for each task, that decides whether the platform default (tier 4) may serve the tenant. Make the tenant's fallback choices hold on platform-funded models too.
Show HOPE's own services (STT and its worker, NLP, guardrail, TTS) as a platform-only "HOPE services" group in Providers › Built-in, retire `/ai-services`, rename "Your endpoints" to "Your providers", and move Platform services to Platform Ops.
Status: plan approved 2026-11-10 (OQ-1 to OQ-4 answered as recommended, OD-6 to OD-9). No code yet.
Next step: wave D, which updates the AI Platform design boards (D-1 to D-12). The owner reviews them (gate G-D). Only then do lanes A, B and C start.

## Owner Decisions

Taken by the owner (Tap Huynh) in chat on 2026-11-10, after the AI Platform review.

| # | Decision |
|---|---|
| OD-1 | Keep the 4 tiers: the agent's model, the agent's fallbacks, the tenant task default, the platform default. Only the screen wording changes (no "step 3 / step 4"). |
| OD-2 | One tenant-wide **Follow platform defaults** switch with a per-task override (text generation, speech-to-text, text-to-speech) on Task defaults. It starts **ON** for every tenant, so behaviour today does not change. |
| OD-3 | The tenant's choice wins everywhere, **including on a platform-funded primary**. The `effectiveAutoSwitch` exception (`packages/applications/src/services/agent/text-generation-spec.ts:247`) is retired. |
| OD-4 | HOPE services become a **HOPE services** group in Providers › Built-in, platform-admin only, each with a detail page (health, version, models served, worker queue). `/ai-services` is retired. |
| OD-5 | "Your endpoints" is renamed **Your providers** (it holds self-hosted endpoints and cloud accounts). The Platform services tab leaves Providers for Platform Ops. |
| OD-6 | (OQ-1) Platform services moves to a new Platform Ops page, **Platform credentials** (`/platform-credentials`, tier 10-19), which reuses the existing cards. |
| OD-7 | (OQ-2) The HOPE services pages show "Not reported" for the STT worker queue and the TTS version. A worker queue endpoint is a follow-up, not this ticket. |
| OD-8 | (OQ-3) No new Inference activity row for "stopped: platform defaults off". The `PLATFORM_DEFAULTS_OFF` code and the log cover it. |
| OD-9 | (OQ-4) Old `/ai-services?tab=…` links redirect: guardrail and NLP to their HOPE service detail pages, instructions to `/agentic-policy`, no tab to Providers › Built-in. |
| OD-10 | (2026-11-10, after lanes) Merge target is `dev-2.3`, merged in order A → B → C. |
| OD-11 | AC-10: add a small platform-only read route that counts the tenants with platform defaults off per task, so the column shows real numbers instead of "Not available". |
| OD-12 | Move the panels lost with `/ai-services` into the HOPE service detail pages: Guardrail gets a Configuration tab (the config documents), NLP gets per-model health, and readiness shows on the detail page. |
| OD-14 | (2026-11-10, after the runtime check) The Instructions tab on `/agentic-policy` is NOT behind `console.agenticPolicy.enabled`; it had no gate on `/ai-services`. The gate now hides only the Global default, Engine kill-switch and Agentic context tabs, and the sidebar entry is ungated. |
| OD-13 | `PLATFORM_DEFAULTS_OFF` is HTTP 503 (retryable). Lane B's DEGRADED rule (healthy heartbeat, but a served model is `engine_down` or `weights_missing`) stands, since nothing was objected. |

### Approval record

| Gate | Date | Approver | Note |
|---|---|---|---|
| Phase 2 + Phase 3 plan | 2026-11-10 | Tap Huynh (owner), in chat: "approve the recommendations" | OQ-1 to OQ-4 as recommended. Owner added: design boards are reviewed **before** any logic code changes (gate G-D). |
| G-D design boards | 2026-11-10 | Tap Huynh (owner), in chat: "Approve boards" | Canvas version `1794291205-7ed1`. Approved with the OD-3 impact count still NOT RUN and placeholder NLP model names. Lanes A/B/C may start. |

## Requirement Analysis

### Acceptance criteria

Switch and inference order (OD-2):

- **AC-1** Given a tenant that never set the switch, when a chain is built for `text.generation`, `stt.transcribe` or `tts.synthesize`, then the platform-default tier is included exactly as today.
- **AC-2** Given the tenant-wide switch is OFF and no per-task override exists, when a chain is built for any of the three tasks, then the platform-default tier is left out and the tenant-default tier is kept.
- **AC-3** Given the tenant-wide switch is OFF and the `stt.transcribe` override is ON, then only `stt.transcribe` includes the platform-default tier. The mirror case also holds: tenant-wide ON with the `tts.synthesize` override OFF leaves tier 4 out for TTS only.
- **AC-4** Given the platform-default tier was left out and every remaining candidate fails or none exists, when the request runs, then it fails with the stable code `PLATFORM_DEFAULTS_OFF` (not the generic unavailable code), and the structured log records `reason: 'platform-defaults-off'` with `tenantId` and `taskKey`.
- **AC-5** Given a platform admin sets the SYSTEM value of the switch, when a tenant has no value of its own, then the SYSTEM value applies. When the tenant has a value, the tenant value wins (tenant → SYSTEM, rule 2).
- **AC-6** Given a caller with only tenant-admin rights in tenant A, when it writes the switch, then only tenant A's row changes. A write for tenant B returns 404. A tenant admin cannot write the SYSTEM row.

Tenant choice wins on platform-funded primaries (OD-3):

- **AC-7** Given an agent with `parameters.fallback.autoSwitch = false` whose primary is platform-funded, when its chain is resolved for text, STT or TTS, then the effective switch is `false`: the primary only, no agent fallbacks and no task defaults. Today the chain is walked.
- **AC-8** Given the same agent with `autoSwitch` absent or `true`, then behaviour is unchanged.

Task defaults screen (OD-1, OD-2):

- **AC-9** Given a tenant admin on `/task-defaults`, then they see the tenant-wide switch and a per-task override control. The columns read "Your default" and "Platform default" with no step numbers. A task whose platform default is off shows "Not used: platform defaults are off for your hospital".
- **AC-10** Given a platform admin on `/task-defaults`, then "Who is affected" for each task also lists the tenants that turned platform defaults off for that task.
- **AC-11** Given a platform admin acting in a tenant (elevated, working tenant set), then the switch is read-only with the reason "Only a tenant admin can change this for their hospital". This matches the model opt-out rule in `tenant-models-screen.tsx`.

Providers (OD-4, OD-5):

- **AC-12** Given a platform admin on Providers › Built-in, then a **HOPE services** group lists Speech-to-text (service and worker), NLP, Guardrail and Text-to-speech. Each row shows status (Healthy / Degraded / Unreachable / Not tested), version, and when it was last checked, from the readiness snapshot.
- **AC-13** Given a platform admin opening a HOPE service, then the detail page shows Overview (health, version, last check, refresh) and Models (the `AiModel` rows that service serves). STT also shows the worker queue: depth and oldest job age, or "Not reported" when the service gives none.
- **AC-14** Given a tenant admin on Providers › Built-in, then the HOPE services group is not shown, and the route `/ai-providers/hope/<service>` returns not found for them (404 over 403).
- **AC-15** Given anyone opening `/ai-services`, then they are redirected to Providers › Built-in. The Instructions panel is reachable from Agentic policy (`/agentic-policy`).
- **AC-16** Given the tenant view, then the tab and every console mention read "Your providers" instead of "Your endpoints". The detail page for one self-hosted row may still say "endpoint" where it means the URL.
- **AC-17** Given a platform admin, then Model weights and Deployment repository are edited from a Platform Ops page, and `/ai-providers#deployment-repository` and `?tab=platform-services` land there.
- **AC-18** Given the AI Platform Overview, then the health strip counts HOPE services next to built-in providers and tenant endpoints.

### Out of scope

- Changing the tier order itself (OD-1).
- A per-department or per-agent "follow platform defaults" switch. The per-agent `autoSwitch` stays as it is, minus the funding exception.
- Runtime control (load / unload) for HOPE services, and health history (GAPS.md open items).
- Making NLP or guardrail models switchable off by a tenant.
- A synthetic `AiInferenceAttempt` row for "stopped: platform defaults off" (see OQ-3).

### Assumptions

- A-1 OD-3 applies to the per-agent `autoSwitch` toggle as well as the new tenant switch. Both are "the tenant's choice", and the effective value is computed once in TS (`text-generation-spec.ts:247`). Python (`apps/tts/src/tts/spec.py:259`, harness `_text_fallback.py`) already receives the EFFECTIVE value, so no Python logic changes. Only fixtures that pin the old value may move.
- A-2 The switch is DB-tier configuration (`global-kv` through the settings registry, `maxScope: 'tenant'`, not `globalOnly`), like the retry budget the same page already edits (`settings-registry/descriptors/inference-retry.descriptors.ts:33`). No schema migration.
- A-3 HOPE-service health comes from the existing readiness snapshot (`packages/applications/src/services/ai-readiness/inference-readiness.service.ts`, `GET admin/ai-services/readiness`). It is stored, not live. Refresh uses the existing `POST admin/ai-services/readiness/refresh`.

### Open questions (recommendation first)

- **OQ-1** Where does Platform services go? **Rec:** a new Platform Ops entry, "Platform credentials" (`/platform-credentials`, tier 10-19), that reuses `PlatformServicesTab`'s cards unchanged. Alternative: a section of `/settings-registry`, but those cards are credential cards, not registry rows.
- **OQ-2** STT worker queue depth: no endpoint exists today, and the queue-admin module is BullMQ-style while the STT worker is Dramatiq (UNCONFIRMED whether queue-admin covers it). TTS reports no version. **Rec:** ship AC-13 with "Not reported" in this ticket. Add the worker queue endpoint (Python `apps/stt` + gateway proxy) as wave 2 of this ticket, only if you want it now. Otherwise it becomes a follow-up item.
- **OQ-3** Should "stopped because platform defaults are off" appear in Inference activity? Attempt rows exist only for tried candidates (`ai-inference-attempt.prisma:43-44`). **Rec:** no new row. Return the `PLATFORM_DEFAULTS_OFF` code to the caller and log it (AC-4). Activity already shows the failed attempts before it.
- **OQ-4** Do you want the old `/ai-services/{guardrail,nlp}` tab URLs to land on the matching HOPE service detail page? **Rec:** yes, `?tab=guardrail` → `/ai-providers/hope/guardrail`, `?tab=nlp` → `/ai-providers/hope/nlp`, `?tab=instructions` → `/agentic-policy`.

## Current State Evaluation (Phase 2)

### Inference order today

| Tier | Built at |
|---|---|
| 1 agent's model | `packages/applications/src/services/agent/text-agent-resolver.service.ts:225-235` |
| 2 agent fallbacks (`fallback.agentSlug` or `AgentModelFallback`) | same file `:242-249` |
| 3 tenant task default, 4 platform default | `agent/inference-chain.ts:85-99` (`readTiers`), added only `if (autoSwitch)` at `text-agent-resolver.service.ts:255-262` |
| same helper for STT / TTS | `stt/agent-resolver/asr-agent-resolver.service.ts:279-281`, `agent/tts-agent-resolver.service.ts:190-192` |
| funding exception (OD-3 removes) | `effectiveAutoSwitch` at `text-generation-spec.ts:247`, called at `text-agent-resolver.service.ts:255, 287`, `tts-agent-resolver.service.ts:190`, `tts-spec.ts:286`, `asr-agent-resolver.service.ts:281` |
| tenant veto of an election (drops tiers 3 AND 4) | derived, not stored: `ai-routing-policy.service.ts:263-266, 296`; error class `ai-routing-policy/task-selection-veto.ts:37`; skipped with a warn at `inference-chain.ts:57-62` |

Other `autoSwitch` readers to keep consistent: `inference-chain.ts:127-134`, `harness-policy.service.ts:636, 775, 814`, `agent-invocation.service.ts:664`, `streaming/streamingSession.service.ts:413`, `apps/api/src/modules/streaming/transcription-job.controller.ts:1073`, `live-documentation.service.ts` (~9054). Python consumers get the effective value: `apps/tts/src/tts/spec.py:259-299`, `apps/tts/src/tts/routing/router.py`, harness `interpreter/nodes/_text_fallback.py:111, 278`, `temporal/activities.py:1833`.

### Storage choice for the switch

| Option | Shape | Migration | Verdict |
|---|---|---|---|
| A. Settings registry | `inference.platformDefaults.follow` (boolean, default `true`) plus `inference.platformDefaults.follow.<taskKey>` ×3 (boolean, no default = inherit the tenant-wide value). `global-kv`, `maxScope: 'tenant'` | No | **Chosen**: same tier and page as the retry budget, tenant → SYSTEM resolution already exists |
| B. Flag on `AiRoutingPolicy` | nullable column on the elected row | Yes | Rejected: a tenant with no own default has no row to carry it, and the veto shape means "stop everything", not "skip tier 4" |

### HOPE services today

| Service | Visible where | Health source | Version | Gap |
|---|---|---|---|---|
| STT service | vLLM row only (Whisper) | Python `stt/health/api/routes.py:85+`; readiness heartbeat | `_service_version()` `:41` | no group |
| STT worker (Dramatiq) | nowhere | UNCONFIRMED in readiness | none | no queue endpoint (OQ-2) |
| NLP | orphaned `/ai-services?tab=nlp` | `GET admin/ai-services/nlp/status` (`ai-service-admin.controller.ts:107`) | `nlp/api/v1/rest/monitoring.py:39` | models are `provider: 'built-in'`, skipped by `groupProviders` (`provider-catalogue.ts:166`) |
| Guardrail | orphaned `/ai-services?tab=guardrail`, plus Guardrail control | `GET …/guardrail/status` (`:89`) | UNCONFIRMED | none for the list |
| TTS | engines kokoro / indic_* as unlabelled "other" providers (`provider-catalogue.ts:83-91`) | `tts/api/endpoints/health.py:61+` | none found | no version |

`/ai-services` has no rail entry (`apps/admin-console/src/shared/navigation/nav-config.ts:584`) and no inbound link.

## Implementation Plan (Phase 3)

### Test list (one failing test per AC, lowest layer)

| AC | Test (new unless noted) | Layer |
|---|---|---|
| 1–3 | `agent/__tests__/inference-chain.platform-defaults-switch.task1168.test.ts`: absent / tenant-wide off / per-task override, for all three task keys | unit (applications) |
| 4 | same file: chain exhausted with tier 4 skipped → `PLATFORM_DEFAULTS_OFF` and the log reason; plus `text-agent-resolver.chain.task1150.test.ts` (extend) | unit |
| 5–6 | `settings-registry/__tests__/platform-defaults.descriptors.task1168.test.ts` (descriptor shape, tenant → SYSTEM read); e2e `apps/api/tests/e2e/task-1168-platform-defaults.spec.ts` (tenant write, cross-tenant 404, SYSTEM write 403 for a tenant admin) | unit + API e2e |
| 7–8 | `agent/__tests__/effective-auto-switch.task1168.test.ts` (platform-funded + off → off); extend the three `*-agent-resolver.chain.task1150.test.ts` | unit |
| 9–11 | `features/task-defaults/components/__tests__/tenant-view.platform-defaults.task1168.test.tsx`, `platform-view.affected.task1168.test.tsx` | unit (console) |
| 12–14, 18 | `features/ai-providers/components/platform/__tests__/hope-services-group.task1168.test.tsx`, `detail/__tests__/hope-service-detail.task1168.test.tsx`, `ai-platform-overview-screen` test (extend); e2e `tests/e2e/task-1168-hope-services.spec.ts` (tenant gets 404) | unit + console e2e |
| 15, 17 | `app/(console)/(global)/__tests__/retired-route-redirects.test.tsx` (extend: `/ai-services` and its tabs, the platform-services tab) | unit |
| 16 | update existing copy tests (map below) | unit |

### Test-impact map (existing tests that change)

| File | Why |
|---|---|
| `packages/applications/src/services/agent/__tests__/inference-chain.ordered-defaults.task1166.test.ts` | new switch input on `resolveTaskDefaultModels`; veto case unchanged |
| `agent/__tests__/text-agent-resolver.chain.task1150.test.ts`, `tts-agent-resolver.chain.task1150.test.ts`, `stt/agent-resolver/__tests__/asr-agent-resolver.chain.task1150.test.ts` | any case pinning "platform-funded + autoSwitch off still walks" flips (OD-3) |
| `harness-policy.{bound-connection.task1150,agent-first-text.task876,selection-agent-slug.task1050,reasoning-carry.task891}.test.ts`; ~12 `live-documentation.*.test.ts`; DNA processor tests (`.usage.task974`, `.departments.task1102`, `.hidden-agent.task974`) | grep-hit on `autoSwitch`; update only those asserting the funding exception |
| `apps/api/src/modules/internal/__tests__/agent-internal.controller.test.ts`, `modules/speech/__tests__/*`, `modules/streaming/__tests__/transcription-job.stt-fallback.controller.test.ts` | stub `autoSwitch`; check for funding-exception expectations |
| Python: `apps/tts/tests/unit/test_router.py:224`, `test_resolved_spec_parity.py:94`, `test_router_retry_task1150.py`; harness `test_*fallback*task876/959/1045/1150.py` | parity fixtures only if they encode a funding-gated value; no logic change (A-1) |
| `apps/admin-console/src/features/agents/components/__tests__/model-picker.task{890,1150,1166}.test.tsx`, `ai-providers/components/tenant/__tests__/{tenant-providers-view,your-endpoint-detail}.test.tsx` | "Your endpoints" → "Your providers" |
| `apps/admin-console/tests/e2e/task-{958-providers,1150-derive-limit,1150-self-hosted-providers,1166-ai-platform}.spec.ts` | same copy; 1166 spec also covers the Platform services tab |
| `features/ai-services/components/__tests__/{ai-services-screen,readiness-panel}.test.tsx`, `tests/e2e/ai-services.spec.ts` | delete with the screen; readiness / NLP / guardrail rendering re-tested on the detail page |
| `shared/navigation/__tests__/nav-config.test.ts`, `features/__tests__/task-1142-l3-mobile-layout.test.ts`, `tests/e2e/responsive.spec.ts`, `mlflow-screen.test.tsx`, `runtime/__tests__/{runtime-tab,lm-studio-runtime}.test.tsx` | reference `/ai-services`; update route inventory (`/ai-services/mlflow` stays) |
| `ai-model/__tests__/aiModel.platform-default.*.task1166.test.ts` | name match only; expected unchanged (verify) |

### Wave D: design boards first (owner gate G-D before any code)

The boards live in the hub, `~/agent-hub/designs/hope-v2/platform-console/project/`, and are published to the claude.ai canvas `GSGW4Epk6UkTeJaH2Ubhxg`. Follow the redesign contract (`work/hope-v2/plans/ai-platform-redesign-contract.md`):

- Changed boards keep the `Proposed` badge.
- A missing backend piece gets a `Gap` badge in the `.foot`, never on the product surface.
- Mock data comes from `MOCK-DATA.md`.

| # | Board(s) | Change | AC |
|---|---|---|---|
| D-1 | `TaskDefaults-Tenant` | Tenant-wide **Follow platform defaults** switch, a per-task override per row, the "Not used: platform defaults are off for your hospital" state, and columns without step numbers. Note that an agent's fallback off now also holds on models HOPE pays for (OD-3). | 9, 11 |
| D-2 | `TaskDefaults` | Platform view: "Who is affected" gains "Turned platform defaults off" per task. | 10 |
| D-3 | `TaskDefaults-Edit` | "If every model here fails…" copy is conditional on the switch. Elevated read-only reason. | 9, 11 |
| D-4 | `AIProviders` | Built-in tab gets a **HOPE services** group: STT service, STT worker, NLP, Guardrail, TTS, with status, version and last check. The Platform services tab is gone. | 12, 17 |
| D-5 | **new** `AIProviders-HopeService` (+ `-States`) | Detail page: Overview (health, version, last check, Refresh) and Models. STT worker queue shows "Not reported" with a Gap foot note (OD-7). States: unreachable, never checked. | 13 |
| D-6 | `AIProviders-Tenant`, `-Tenant-Endpoints`, `-Tenant-Responsive`, `Agents-New-Model` | "Your endpoints" becomes "Your providers". The tenant sees no HOPE services group. | 14, 16 |
| D-7 | **new** `PlatformCredentials` (Platform Ops page) + the Platform Ops sidebar entry on that page's boards | Model weights and Deployment repository cards moved from Providers. | 17 |
| D-8 | `AgenticPolicy` | Instructions tab, moved from `/ai-services`. | 15 |
| D-9 | `AIPlatform`, `AIPlatform-FirstRun` | Health strip counts HOPE services. First-run copy has no step numbers. | 18 |
| D-10 | `AIPlatform-Journeys` | Tenant journey adds "decide whether platform defaults may serve you". Platform journey adds "check HOPE services". Rename applied. | — |
| D-11 | `AIProviders-Responsive`, `TaskDefaults-Responsive` | The new group, switch and override at 390 and 820. | — |
| D-12 | Hub bookkeeping | Update the design `README.md` summary and `GAPS.md` (worker queue, TTS version). Republish the canvas, then `bin/design-sync`. Add a `REVIEW.md` entry listing D-1 to D-11 for the owner. | — |

Also before lane A (not a board): count the live agents with `parameters.fallback.autoSwitch = false` and a platform-funded primary, per tenant. Those are the agents whose behaviour OD-3 changes. Show the count to the owner at G-D.

**Gate G-D:** the owner reviews the published boards. Feedback is applied in wave D. Approval is recorded in the Approval record above. No lane A/B/C code is written before it.

### File order and lanes

Layer chain: no DB change → applications → API → console. Three lanes, each in its own worktree from `dev-2.3`, **spawned only after gate G-D**, merged in order A → B → C. Lane C builds to the approved boards.

| Lane | Owns | Frozen contract it consumes / produces |
|---|---|---|
| **A: chain** (`hope-lane-deep`) | `packages/applications/src/services/{agent,stt/agent-resolver,settings-registry/descriptors}/**`, new error code in `packages/exceptions` | produces: the 4 setting keys, `PLATFORM_DEFAULTS_OFF`, the `resolveTaskDefaultModels(…, { followPlatformDefaults })` input, `effectiveAutoSwitch(toggle) = toggle` |
| **B: HOPE services read** (`hope-lane`) | `apps/api/src/modules/ai-service-admin/**`, `packages/applications/src/services/ai-readiness/**` | produces: `GET admin/ai-services/hope-services` → `[{ id: 'stt'│'stt-worker'│'nlp'│'guardrail'│'tts', status, version│null, checkedAt│null, models: [{ slug, name }], queue: { depth, oldestAgeMs }│null }]`, super-admin only |
| **C: console** (`hope-lane`) | `apps/admin-console/src/features/{task-defaults,ai-providers,ai-services,ai-platform-overview,agentic-policy,agents/components/model-picker.tsx,ai-activity/components/providers-tab.tsx}/**`, `app/(console)/**` for the redirects and new route, `shared/navigation/nav-config.ts` | consumes A's keys (through the settings API) and B's route |

#### Frozen contract (2026-11-10, after gate G-D)

Settings keys (lane A writes the descriptors in `packages/applications/src/services/settings-registry/descriptors/`; `tier: 'global-kv'`, `maxScope: 'tenant'`, not `globalOnly`, `editableBy: 'GlobalSetting'`, `category: 'Inference'`, `failMode: 'open-to-default'`):

| Key | dataType | Default | Meaning |
|---|---|---|---|
| `inference.platformDefaults.follow` | boolean | `true` | Tenant-wide "Use platform defaults when your own choices fail" |
| `inference.platformDefaults.followTextGeneration` | enum `inherit` · `on` · `off` | `inherit` | Override for `text.generation` |
| `inference.platformDefaults.followSpeechToText` | enum `inherit` · `on` · `off` | `inherit` | Override for `stt.transcribe` |
| `inference.platformDefaults.followTextToSpeech` | enum `inherit` · `on` · `off` | `inherit` | Override for `tts.synthesize` |

Effective value for a task = override if `on`/`off`, else the tenant-wide value. Both resolve tenant → SYSTEM through the registry's normal cascade. The console reads and writes them exactly the way `useRetryBudget` / `getRetrySetting` handle `inference.retry.*` (`apps/admin-console/src/features/task-defaults/api/`).

Error code: `PLATFORM_DEFAULTS_OFF`. It is raised when tier 4 was left out by the switch AND no candidate is left or all of them failed. The log reason is `platform-defaults-off`.

OD-3: `effectiveAutoSwitch(toggle, funding)` returns `toggle`. The funding exception is gone.

HOPE services route (lane B): `GET admin/ai-services/hope-services`, super-admin only (same guard as `GET admin/ai-services/readiness`). The response body:

```
{ services: Array<{
    id: 'stt' | 'stt-worker' | 'nlp' | 'guardrail' | 'tts',
    status: 'HEALTHY' | 'DEGRADED' | 'UNREACHABLE' | 'NOT_CHECKED',
    detail: string | null,
    version: string | null,          // null = not reported
    checkedAt: string | null,        // ISO
    models: Array<{ id: string; slug: string; name: string | null }>,
    reachedThrough: { connectionId: string; slug: string; name: string } | null,
    queue: { name: string; depth: number | null; oldestAgeMs: number | null } | null
  }>,
  checkedAt: string | null }
```

Refresh reuses `POST admin/ai-services/readiness/refresh`.

The orchestrator owns merges, the five generated API artifacts, `pnpm install`, and any DB or infra command.

### Gating (owner rule: lanes never gate)

Lanes run ONLY the test files they create or change, RED then GREEN. They run no `vitest related`, no directory or package suites, and no typecheck, lint, build or e2e. Only the orchestrator gates, once, after A, B and C are all merged into `dev-2.3`, with the commands below.

### Stage-③ gates the risk flags require

- `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`
- API route / authz: the five generated artifacts + checks (`05-nestjs-api.md` §Definition of Done); `npx dotenv -e .env.test -- npx playwright test task-1168` for the API e2e.
- UI screens: `13-nextjs-apps.md` quality gates (runtime check, both themes, axe) on `/task-defaults`, Providers › Built-in, the HOPE service detail page, and `/platform-credentials`.
- Python: `pnpm tts:test` and `pnpm harness:test` only if a fixture moved (A-1).

## Implementation Summary

Merged into `dev-2.3` on 2026-11-10, in order A → B → C → D → E. Nothing is pushed.

| Lane | Merge | What |
|---|---|---|
| A | `7c55dded9` (2ab77a34c, 97f14b99a) | `platform-defaults.descriptors.ts` (4 keys). `inference-chain.ts` leaves out tier 4 per the effective switch (`readFollowPlatformDefaults` in `inference-policy.ts`). New `PlatformDefaultsOffException` (503, code `PLATFORM_DEFAULTS_OFF`): raised in the text and TTS resolvers and in `AgentInvocationService`, and only when the switch actually dropped a platform model. `effectiveAutoSwitch(toggle)` returns `toggle` (OD-3). |
| B | `5726cccf3` (fb234590b) | `GET admin/ai-services/hope-services`, from `HopeServicesService` in `packages/applications/src/services/ai-readiness/`. DEGRADED = a healthy heartbeat with a served model that is `engine_down` or `weights_missing` (OD-13). |
| C | `042800913` (78d6c50dc, 699daa76e, af2ac3629) | Console: the Task defaults switch and per-task choice, the HOPE services group and the `/ai-providers/hope/[service]` page, `/platform-credentials`, `/ai-services` retired (redirects), Instructions moved to `/agentic-policy`, the rename, and Overview counts. |
| D | `47d284e60` (fb7751d0a) | `GET admin/routing-policies/platform-defaults-off` and the console column (AC-10, OD-11). |
| E | `1dc354ef3` (97923b74c) | HOPE service detail: a Guardrail Configuration tab, NLP model health, and a Readiness tab (OD-12). |
| Orchestrator | `ec2f07414`, `3c2648cfd`, `b4ccfc2f3` | The five API artifacts regenerated. One test fixed forward (a duplicate "0 of 3" match). Rule 13 updated. |

### Gate ③ evidence (once, after the full merge)

`pnpm turbo run build lint typecheck test --filter='...[668d8ec42]' --filter='!@arcaai/ui' --concurrency=2 --continue`
```
Tasks:    35 successful, 36 total
Failed:   @arcaai/admin-console#test
Test Files  2 failed | 791 passed (793)
```
- `platform-view.affected.task1168.test.tsx`: the query matched two cells showing "0 of 3". Fixed in `3c2648cfd`; re-run of that file gives `Tests 3 passed (3)`.
- `retired-route-redirects.test.tsx` › platform-services redirect: timed out at 5 s under suite load (cold import of the Providers page). Alone it passes: `Test Files 1 passed`, 17 tests. The CI timeout is 20 s (`vitest.config.ts:84`). No change made.
- `pnpm api:openapi:check` exit 0, `pnpm api:portal:check` exit 0, `pnpm --filter @arcaai/vox-node gen:admin:check` exit 0.

### API e2e (2026-11-10, owner approved the test DB reset)

`pnpm infra:test:up && pnpm test:db:reset`, then `pnpm test:up:api` (8968), then `RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1168-hope-services task-776-route-authz-matrix task-1166-task-defaults task-1150-tenant-self-host task-890-readiness task-958-provider-connections task-954-tenant-admin-scope task-729-nlp-task-expansion admin-golden-sets-webhooks`:
```
  1 skipped
  85 passed (8.3s)
```
- The skip is an existing condition that depends on test data, not one this ticket added.
- The authz matrix walks every route in the regenerated `route-manifest.json`, so it covers `GET admin/ai-services/hope-services` and `GET admin/routing-policies/platform-defaults-off`.
- `platform-defaults-off` has no depth spec of its own. Its guard is the class-level guard shared with `tenant-overrides`.

### Runtime UI check (2026-11-10, owner approved `pnpm stack:dev`, including the LM Studio model load)

Setup: the dev `hope` database did not exist in the volume. It was created with `pnpm db:migrate:deploy` and `RUN_SEED=all pnpm db:seed`, and then the stack was restarted. The check used the seeded test accounts `super_admin` and `tenant_admin` (Global).

| Check | Result |
|---|---|
| Platform Task defaults, "Turned platform defaults off" column | Live counts from `platform-defaults-off` ✓ |
| Platform admin working as Global | Switch and selects disabled, with "Only a tenant admin can change this for their hospital" ✓ (AC-11) |
| Tenant admin sets Text-to-speech to Off | Saved as `inference.platformDefaults.followTextToSpeech = "off"` at tenant scope (version 1). The row shows "Not used", and the platform view shows "1 of 3" ✓ (AC-2/3/9/10) |
| Providers › Built-in › HOPE services | Rendered ✓, after fix 2 |
| `/ai-providers/hope/guardrail`, the Configuration tab, NLP readiness | ✓ after fix 1 |
| Redirects `/ai-services?tab=nlp`, `?tab=instructions`, `/ai-providers?tab=platform-services` | ✓ |
| `/platform-credentials` | ✓ |
| axe (WCAG 2.0/2.1/2.2 A+AA), 19 scans: 7 platform screens and 2 tenant screens, light and dark | 0 violations after fix 4 |

Fixes found by the runtime check (the lanes' unit tests could not catch them):
1. `40bd17de5`: the HOPE service page crashed because the server page called `isHopeServiceId` from a `'use client'` module. The ids moved to `features/ai-providers/model/hope-service-ids.ts`.
2. `83a49bf4b`: HOPE services listed CLOUD vendor models (Azure Speech, OpenAI, Sarvam …) and named a cloud connection as "reached through", which also inflated the "not ready" counts. Now only self-hosted models are listed, and only a non-`built-in` model's connection can be "reached through". Detail copy is plain. A regression test was added; it was RED on the old code and is 9/9 GREEN.
3. (no change) The selects looked unlabelled in the find tool, but each has `aria-label="Uses platform default for <task>"` in the DOM.
4. `e8a7135fd`: the AI Platform `warn` badge failed color-contrast in light theme (`text-warning` → `text-warning-strong`, the token the UI package's own status badge uses).

Observations outside this ticket:
- `admin/ai-models/opt-outs` returns 400 for a platform admin working as Global.
- The Platform default column shows raw provider ids (`lm-studio`, `built-in`).
- Instructions ended up behind `console.agenticPolicy.enabled` (off by default). Resolved by OD-14 (`4be50cad0`).
- The test value (Global › Text-to-speech Off) was left in the dev DB.

### NOT RUN, with the reason

- OD-3 impact count: the database was unreachable.

### Follow-ups (not in this ticket)

- `PLATFORM_DEFAULTS_OFF` is not named where the chain runs out in Python (harness `_text_fallback.py`, `temporal/activities.py`; `apps/tts` `routing/router.py`; `apps/stt` `streaming/engine_switch.py`, `session_manager.py`) or in TS `live-documentation.service.ts` and `harness-policy/text-fallback-walk.ts`.
- The STT worker writes no heartbeat or queue figures. No service reports a version.


## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Ticket opened. Phases 1–3 written from the AI Platform review; OD-1 to OD-5 recorded; waiting for the Phase 2 and Phase 3 approvals and OQ-1 to OQ-4. |
| 2026-11-10 | Plan approved by the owner; OQ-1 to OQ-4 answered as recommended (OD-6 to OD-9). Wave D (design boards D-1 to D-12) and gate G-D added ahead of all code lanes. |
| 2026-11-10 | Gating slip: the first lane briefs asked for gate ② (vitest related + package typecheck/lint). Lane B ran directory tests and `api:typecheck`, and the orchestrator re-ran lane B's directory tests before merge. The owner flagged it, and lanes A and C were told to stop all gating. Those pre-merge results are not evidence. Gating happens once, after the full merge. |
| 2026-11-10 | Closed by the owner (Tap Huynh). Follow-up work is tracked separately (PLATFORM_DEFAULTS_OFF in Python and 2 TS paths; STT worker heartbeat/queue; service versions). |
| 2026-11-10 | OD-14: Instructions ungated. The screen gates only the policy tabs, and the nav entry has no gate. New test `agentic-policy-screen.instructions-ungated.task1168.test.tsx` went RED, then GREEN. `nav-config.test` and `app-sidebar.test` were updated: Agentic policy is now visible with the gate off. Typecheck and lint of admin-console and applications: 18/18. Not checked live (the owner stopped the dev stack). |
| 2026-11-10 | Runtime check on `pnpm stack:dev`: 4 fixes (`40bd17de5`, `83a49bf4b`, `e8a7135fd`); axe 0 violations, 19 scans in both themes. |
| 2026-11-10 | API e2e: 85 passed, 1 skipped (a data-conditional skip that already existed). |
| 2026-11-10 | Lanes A to E merged into `dev-2.3`. Artifacts regenerated. Gate ③ run once, with 1 test fixed forward. Status Review. |
| 2026-11-10 | Wave D published: canvas `GSGW4Epk6UkTeJaH2Ubhxg` version `1794291205-7ed1` (hub commit `80da1f5`).<br>4 new boards: `AIProviders-HopeService`, `AIProviders-HopeService-States`, `PlatformCredentials`, `AgenticPolicy-Instructions`.<br>Revised: Task defaults ×4, Providers + responsive, the rename across 14 boards, Overview, Journeys.<br>Platform credentials added to the sidebar of 50 Platform Ops boards. Review list: hub `designs/hope-v2/platform-console/REVIEW.md` → TASK-1168.<br>OD-3 impact count NOT RUN (database unreachable on 2026-11-10); the `TaskDefaults` banner carries a placeholder. Waiting for gate G-D. |
