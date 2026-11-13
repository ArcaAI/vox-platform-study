# TASK-1178: Model residency workspace (capacity, services, scaling, workload)

| Field | Value |
|---|---|
| Status | **Completed** — closed by the owner 2026-11-13. Waves 1–3 merged into `dev-2.3`, pushed and deployed to hope-v2-dev (OD-10, OD-11); API e2e 20/20 and console e2e 21/21 green against the deployed cluster |
| Type | feature (console + gateway read models + one platform setting) |
| Tier | **Major.** Risk flags: public API (new admin routes), config tier (new `vllm.autoscale` global-kv setting), platform-admin authz surface |
| Source | Owner request, 2026-11-11: consolidate the AI Platform → Model residency UX with best-practice, friendly modern minimalism so a platform admin can (1) see infra capacity and near-realtime usage and manage scaling, (2) spin up a vLLM inference service from any supported registry model and unload instances to release resources, (3) connect resources and models to each built-in inference service, (4) see workload by service, model, inference task and tenant |
| Builds on | TASK-1055 (residency control), TASK-1084 (history), TASK-1164/1165 (vLLM pools, GPU inventory, placement through Git), TASK-1166 (inference activity), TASK-1174 (scaling standard; no scaler on fixed shared GPUs) |
| Branch | active `dev-2.3`; lanes in sibling worktrees `../hope-v2-task-1178-<lane>`; merged into `dev-2.3` and pushed (OD-10); worktrees removed |
| Design | `~/agent-hub/designs/hope-v2/platform-console/` boards `ModelResidency*.dc.html` (AI Platform page, TASK-1178 row) |

## Summary
Model residency today is one long page (GPU cards, models table, vLLM panel, suggestions). This ticket turns it into one workspace with five tabs — Overview, Services, Models, Workload, Operations — plus flows for a new vLLM instance, attach model, scale, and release.
Backend adds four read/write surfaces the console cannot compose today: capacity time series, a services overview, a workload breakdown with GPU-time estimate, and an autoscale policy setting with a recommendation (no scaler runs; OD-3).
**Status:** Completed — closed by the owner 2026-11-13. Waves 1–3 deployed to hope-v2-dev (pipelines 1664, 1666, 1689); cluster e2e API 20/20, console 21/21. **Next step:** none.

## Owner decisions
| # | Date | Decision |
|---|---|---|
| OD-1 | 2026-11-11 | Ticket TASK-1178 |
| OD-2 | 2026-11-11 | One page `/model-residency`, five tabs: Overview · Services · Models · Workload · Operations |
| OD-3 | 2026-11-11 | Scaling = manual replica changes through the existing placement merge request **plus an autoscale policy editor**: saved config (`vllm.autoscale`), drives recommendations; nothing scales on its own (KEDA not installed, TASK-1174 OQ-4) |
| OD-4 | 2026-11-11 | Workload shows requests, failures, p95 **and estimated GPU-time share** |
| G-1 | 2026-11-12 | **Approved by the owner ("Approve as recommended")**: boards, plan, lanes and every recommended answer below |
| OD-5 | 2026-11-12 | OQ-1: setting `vllm.autoscale`, global-kv beside `vllm.pools`, platform tier only |
| OD-6 | 2026-11-12 | OQ-2: GPU time = attempt processing time on HOPE-hosted local engines, labelled Estimated (upper bound) |
| OD-7 | 2026-11-12 | OQ-3: orchestrator starts OrbStack for e2e; API e2e on the test infra, console e2e on `api:dev` + `admin:dev` (never `stack:dev`); test DB reset afterwards |
| OD-8 | 2026-11-12 | OQ-4: `ModelResidency-Responsive` marked superseded; runtime check at 390/820/1440 is the gate |
| OD-10 | 2026-11-12 | Owner: work the follow-ups F-1..F-5 with agents; **push, deploy and e2e on the deployed dev cluster are allowed** for this ticket |
| OD-11 | 2026-11-13 | Owner: "fix the remaining open points too" — wave 3 below, same push/deploy/e2e allowance as OD-10 |
| Closure | 2026-11-13 | Owner closed the ticket ("Close it") after wave 3's cluster e2e |
| OD-9 | 2026-11-12 | Board review (REVIEW.md TASK-1178): keep the GPU 1 over-headroom story; the headroom line follows the fleet's real rule (TASK-1165 OD-4), the boards' 90 % line is illustrative only; Text-to-speech stays under Model servers |

## Requirement Analysis

### Acceptance criteria
| AC | Given / When / Then |
|---|---|
| AC-1 Capacity | Given DCGM and node metrics in Prometheus, when a platform admin opens Overview, then each node shows CPU and host memory, each card shows used/total memory, utilisation, temperature, headroom and a 1 h series; totals feed six KPI tiles; the view refreshes every 10 s and says when it was observed |
| AC-2 Capacity unavailable | Given Prometheus has no DCGM series, when Overview loads, then GPU figures read "unavailable" with the reason while host and service figures still render (no error page) |
| AC-3 Services | Given the built-in services (vLLM pools, LM Studio, Ollama, tts, stt, stt-worker, nlp, guardrail, text, harness), when the admin opens Services, then each row shows health, replicas ready/desired, resources (cards, reserved VRAM, CPU), models, load now and scaling mode |
| AC-4 New vLLM instance | Given a published registry model that vLLM can serve, when the admin completes Model → Service → Placement & reservation → Review with a reason, then the pool is saved and a placement request is opened (existing `PUT vllm/pools/:pool` + `PUT vllm/placement`) and the Operations tab follows its lifecycle; a model vLLM cannot serve or that is unpublished is shown disabled with the reason |
| AC-5 Release | Given a running instance, when the admin removes it (reason required), then the placement request drops it and the confirm states the memory freed and who is affected; unloading a model from a service states its consumers |
| AC-6 Manual scale | Given a pool, when the admin changes replicas per card in the service sheet, then a fit check (before → after) runs per card, over-capacity is refused with `GPU_CAPACITY_EXCEEDED`, and the change is one placement request |
| AC-7 Autoscale policy | Given a pool, when the admin saves an autoscale policy (min, max, signal, target, up/down windows), then it is stored in `vllm.autoscale` (platform tier), audited, validated (0 ≤ min ≤ max ≤ 16, target > 0), and the sheet states that no scaler enforces it |
| AC-8 Recommendation | Given a saved policy and the signal value from Prometheus, when the sheet or Services row renders, then it shows `scale_up`/`scale_down`/`none`, the replica count asked for, how many fit now, and a card hint |
| AC-9 Attach model | Given a service that can load models (vLLM pool, LM Studio, tts/nlp through their residency agents), when the admin attaches a compatible registry model with a keep policy, then the existing load path runs and the fit check is shown first |
| AC-10 Workload | Given inference attempts in a window, when the admin groups by service, model, task or tenant, then totals, per-group requests, failures, p95, estimated GPU seconds and share, and hourly buckets are shown (top 8 + Other); remote models show no GPU time |
| AC-11 Operations | Given residency history and placement requests, when the admin opens Operations, then in-flight requests show the Requested → Committed → Merged → Synced → Running stepper and the history lists loads, unloads, scale, new/remove instance and policy changes with actor, reason and result |
| AC-12 Authz | Given a tenant admin or an API key, when any new `admin/model-residency` route is called, then it is refused exactly like the existing residency routes (`@ForbidApiKey`, `manage:ModelResidencyPolicy`, platform-admin only); the console page is not reachable for them. **Clarified 2026-11-12:** `GET admin/inference-activity/breakdown` keeps the TASK-1166 activity gate like its sibling routes — API keys refused, a tenant admin reads its own tenant only |
| AC-13 UX quality | Both themes, keyboard reachable, axe clean, 390/820/1440 widths without horizontal page scroll (rule 13 quality gates) |

### Out of scope
Installing KEDA or any scaler; writing ScaledObjects to the deployment repo; per-request GPU metering (GPU time is an estimate); tenant-facing views; changes to the inference fallback order; loading any model during this ticket.

### Assumptions
- DCGM exposes `DCGM_FI_DEV_GPU_UTIL`, `DCGM_FI_DEV_FB_USED`, `DCGM_FI_DEV_FB_FREE`, `DCGM_FI_DEV_GPU_TEMP` with `Hostname`/`gpu`/`UUID` labels; node-exporter exposes CPU and memory. Lane G1 reuses the existing DCGM query set (`model-residency.service.ts:264-267`, `max by (gpu)`, never by pod) and degrades to `unavailable` when absent. Load for `text`/`tts`/`nlp`/`guardrail` is per service, not per replica (static Service scrapes; hub note `inference-metric-label-shape`); vLLM series carry the per-card instance in `service`, not the pool.
- GPU time estimate = sum of attempt processing time for attempts served by a HOPE-hosted local engine (built-in connection, `locality = local`); batching makes it an upper bound. Labelled "Estimated" everywhere.

## Current State Evaluation (dev-2.3 `86ee7b5bc`, 2026-11-11)
| Need | Exists | Gap |
|---|---|---|
| Capacity | per-card DCGM join in the vLLM fleet (`model-residency/vllm-gpu-capacity.ts`), CPU summary panel | no time series, no node view, no temperature/util |
| Scale | placement MR flow with lifecycle (`services/vllm-placement/**`, `PUT vllm/placement`) | no per-service replica editor, no policy, no recommendation |
| New instance / release | `PUT/DELETE vllm/pools/:pool`, load/unload/pins, placement | spread over dialogs; no guided flow; no registry compatibility filter |
| Attach to built-in services | residency load/unload/link/policies (LM Studio, vLLM; tts via agent) | no single per-service view; `hope-services` (60 s) and residency are separate reads |
| Workload | inference activity summary/providers/requests with filters (`ai-inference-activity.service.ts`) | no group-by breakdown, no GPU time |
| Operations | history from the audit log (`model-residency-history.service.ts`), placement status record | not one feed; placement/pool/policy actions to be verified in history |

## Design (gate G-1)
Boards (AI Platform page, all `Proposed`): ModelResidency (Overview), -States, -Services, -Service (sheet: Resources), -Scaling, -NewInstance, -NewInstance-Place, -NewInstance-Progress, -Release, -Attach, -Workload, -Operations. Existing Detail / Load / History / Confirms / Readiness boards stay and sit under the Models tab.

## Contracts (frozen 2026-11-12 at G-1, before lanes)
Fixtures in `tests/contracts/` (`model-residency-capacity`, `model-residency-services`, `inference-activity-breakdown`, `vllm-autoscale` `.fixture.json`; each `$comment` is normative and its numbers mirror the board mock data); every route under `admin/model-residency` keeps the existing class gate.

- **C-1 capacity** `GET admin/model-residency/capacity?window=1h|6h|24h` → `model-residency-capacity.fixture.json`: `{ observedAt, window, stepSeconds, sources: { gpu: 'available'|'unavailable', host: 'available'|'unavailable', reason: string|null }, totals: { gpuMemUsedMiB, gpuMemTotalMiB, gpuUtilPct, cpuUsedCores, cpuTotalCores, hostMemUsedMiB, hostMemTotalMiB } (each number|null), nodes: [{ node, cpu: { usedCores, totalCores, series: [[epochSec, value]] }, memory: { usedMiB, totalMiB, series }, cards: [{ index, uuid, name, totalMiB, usedMiB, headroomLineMiB, headroomMiB (= line − used, negative when over the line; line from the fleet rule, OD-9), utilPct, temperatureC, series: { utilPct, usedMiB } }] }] }`.
- **C-2 services** `GET admin/model-residency/services` → `model-residency-services.fixture.json`: `{ observedAt, data: [{ key, kind: 'model-server'|'service', name, health: 'healthy'|'degraded'|'unreachable'|'starting'|'stale'|'unknown', lastReportAt, replicas: { ready, desired }|null, resources: { cards: [{ index, reservedMiB|null }], vramReservedMiB|null, cpuCores|null }, models: [{ modelKey, state }], uses: string[], load: { value, unit: 'req/s'|'req/min'|'sessions'|'jobs', limit|null }|null, scaling: { mode: 'manual'|'autoscale', enforced: false, recommendation: C-4 recommendation|null }, controls: { placement, attach, load } }] }`. Keys: `vllm:<pool>`, `lmstudio:<slug>`, `ollama:<slug>`, `tts`, `stt`, `stt-worker`, `nlp`, `guardrail`, `text`, `harness`.
- **C-3 workload** `GET admin/inference-activity/breakdown?groupBy=service|model|operation|tenant&from&to[&measure=requests|gpuSeconds|failures&tenantId&service&model&operation]` → `inference-activity-breakdown.fixture.json`: `{ from, to, bucketSeconds, groupBy, totals: { requests, failedRequests, failurePct, p95LatencyMs, gpuSeconds }, groups: [{ key, label, requests, failedRequests, failurePct, p95LatencyMs, gpuSeconds|null, gpuSharePct|null, remote, buckets: [{ bucketStart, requests, gpuSeconds }] }], other: same shape without key|null }` — top 8 groups by the requested measure, window ≤ 7 days (OD-8 of TASK-1166).
- **C-4 autoscale** setting `vllm.autoscale` (global-kv, platform tier, SYSTEM only) `{ [pool]: { mode, minReplicas, maxReplicas, signal: 'final_text_p95'|'rps_per_replica'|'queue_depth', target, scaleUpAfterSeconds, scaleDownAfterSeconds } }`; routes `GET|PUT admin/model-residency/vllm/pools/:pool/autoscale` (PUT body = policy + `reason`) → `vllm-autoscale.fixture.json`: `{ pool, policy|null, enforced: false, scalerInstalled: false, signal: { name, value|null, unit, aboveTargetSeconds|null }, recommendation: { action: 'scale_up'|'scale_down'|'none', replicas, fitReplicas, cardHint: { index, freeMiB }|null, reason } }`. Pure function `recommendReplicas()` in `services/model-residency/autoscale/vllm-autoscale.recommend.ts` (owned by G2, imported by G1).
- **C-5 console seams** component names the tab shell imports: `overview/overview-tab`, `services/services-tab`, `services/service-sheet`, `scaling/service-scaling-tab`, `new-instance/new-instance-sheet`, `release/release-dialogs`, `attach/attach-model-sheet`, `workload/workload-tab`, `operations/operations-tab` under `features/model-residency/components/`. Each lane adds its hooks in its own `api/<area>.ts`; no lane edits `api/hooks.ts`, `api/index.ts` or another lane's folder.

## Implementation Plan (lanes, after G-1)
| Lane | Agent / tier | Owns | Work |
|---|---|---|---|
| G1 capacity + services | hope-lane-deep, opus medium | `packages/applications/src/services/model-residency/{capacity,services-overview}/**`, new `apps/api/src/modules/model-residency/model-residency-overview.controller.ts`, `model-residency.module.ts`, `model-residency.service.module.ts` | C-1, C-2; history rows for placement / pool / autoscale actions if missing |
| G2 autoscale | hope-lane-deep, opus medium | `services/model-residency/autoscale/**`, `settings-registry/descriptors/vllm.descriptors.ts`, `vllm-residency.controller.ts` | C-4 setting, validation, audit, routes, `recommendReplicas()` |
| G3 workload | hope-lane, sonnet | domains `AiInferenceAttemptRepository` (new method only), `ai-inference-attempt/{ai-inference-activity.service.ts,dto/inference-activity-breakdown.*}`, `ai-inference-activity.controller.ts` | C-3 incl. GPU-seconds estimate |
| C1 shell + overview + services | hope-lane-deep, opus medium | `components/model-residency-screen.tsx`, `components/{overview,services}/**`, `api/{capacity,services}.ts`, route `page.tsx` | tabs, Overview, Services, service sheet Resources/Models |
| C2 flows | hope-lane, opus medium | `components/{new-instance,scaling,release,attach}/**`, `api/autoscale.ts` | wizard, scaling tab, release confirms, attach sheet |
| C3 workload + operations | hope-lane, sonnet | `components/{workload,operations}/**`, `api/{workload,operations}.ts` | Workload tab, Operations tab |
| T e2e | hope-lane, sonnet | `apps/api/tests/e2e/task-1178-model-residency.spec.ts`, `apps/admin-console/tests/e2e/model-residency.task1178.spec.ts` | API e2e on C-1..C-4 incl. authz; console journey spec |

Lane rules: own worktree off `dev-2.3`; run ONLY the test files the lane creates or changes (RED then GREEN); no package suites, typecheck/lint/build, turbo or e2e runs; no `pnpm install`, DB or infra commands; do not load, download or call any model; commit locally, never push, no attribution trailers.
Frozen seams committed on `dev-2.3` before branching: `packages/applications/src/services/model-residency/autoscale/IVllmAutoscaleService.ts` (C-4 token + types), `apps/admin-console/src/features/model-residency/api/workspace-types.ts` (C-1..C-4 wire types), and C-5 placeholder components for C2/C3 (`scaling/`, `new-instance/`, `release/`, `attach/`, `workload/`, `operations/`). Shared wiring files — `model-residency.service.module.ts`, `services/model-residency/index.ts`, apps/api `model-residency.module.ts`, console `api/index.ts` — are edited by NO lane: each lane reports the exact lines and the orchestrator applies them at merge.
Merge order: G2 → G1 → G3 → C1 → C2 → C3 → T, then the orchestrator regenerates the five artifacts (`openapi.json`, route manifest, portal admin + business, vox-node `gen:admin`) and runs stage ③ once.

### Test list (one per AC, lowest layer)
AC-1/2 capacity service unit (Prometheus stub, unavailable path) · AC-3 services-overview unit (fleet + hope-services + agents stubs) · AC-4/5/6 console component tests over the wizard, release and replica editor (MSW) + API e2e for pool/placement refusal shape · AC-7 descriptor validation + service unit + e2e PUT/GET · AC-8 `recommendReplicas` table test · AC-9 attach sheet component test · AC-10 repository/service unit (grouping, top 8 + Other, GPU seconds, remote) + e2e · AC-11 operations tab component test + history unit for new actions · AC-12 e2e: tenant admin 403/404 and API key refused on every new route · AC-13 console Playwright spec + axe, both themes, three widths.

### Test-impact map
- `features/model-residency/components/__tests__/model-residency-screen*.test.tsx` — the screen becomes a tab shell; assertions on stacked sections move to the tab tests (update, not delete coverage).
- `gpu-summary-panel`, `cpu-summary-panel`, `attention-strip`, `vllm-residency-panel` tests — components reused inside Overview/Services; keep, update imports if moved.
- `settings-registry/__tests__/vllm.descriptors*.test.ts` — new key `vllm.autoscale`.
- `ai-inference-attempt/__tests__/ai-inference-activity*.test.ts` — new method; existing summary tests unchanged.
- Contract fixtures: four new; `model-residency-catalogue.fixture.json` unchanged.
- `apps/api/tests/e2e/backend-residuals.spec.ts` — check for route-count / manifest assertions touched by new routes.
- Generated artifacts: `openapi.json`, `route-manifest.json`, portal admin/business, vox-node admin client.

### Stage ③ gates (orchestrator, once after the last merge)
`pnpm turbo run build lint typecheck test --filter=...[86ee7b5bc]`; `api:openapi:check`, `api:portal:check`, `gen:admin:check`; API e2e `task-1178` + `backend-residuals` against the test gateway (8968); console e2e `model-residency.task1178` against `api:dev` + `admin:dev` (no `stack:dev`: it loads an LM Studio model); rule-13 runtime check in both themes with axe.

## Open questions for G-1 (recommended answers)
| # | Question | Recommendation |
|---|---|---|
| OQ-1 | Autoscale setting name and home | `vllm.autoscale` global-kv beside `vllm.pools`, platform tier only (tenants never scale platform engines) |
| OQ-2 | GPU-time definition | Attempt processing time for HOPE-hosted local engines, labelled Estimated (upper bound under batching) |
| OQ-3 | Local e2e infra | Docker (OrbStack) is not running; the orchestrator starts OrbStack, `pnpm infra:test:up` + test DB reset for API e2e, and `api:dev` + `admin:dev` against the dev DB for the console spec; reset the test DB afterwards |
| OQ-4 | Responsive boards | Not redrawn in this wave; the runtime check at 390/820/1440 is the gate, the old `ModelResidency-Responsive` board is marked superseded |

All four answered as recommended at G-1 (OD-5..OD-8).

## Implementation Summary
**Merged into `dev-2.3` on 2026-11-12, local only (never pushed).** Seven lanes in sibling worktrees (`../hope-v2-task-1178-<lane>`), merged G2 → G1 → G3 → C1 → C3 → T → C2 (C3 before C2 because their files are disjoint and C2 landed last), then orchestrator wiring and fixes. 33 commits, 94 files.

**Gateway**
- `GET admin/model-residency/capacity` (C-1) and `GET admin/model-residency/services` (C-2): `services/model-residency/{capacity,services-overview}/**`, new `model-residency-overview.controller.ts`. Headroom line reuses the fleet rule (`assessGpuCapacity`, OD-9). DCGM/node-exporter absent → `unavailable` with reason, still 200.
- `vllm.autoscale` setting (SYSTEM only) + `GET|PUT admin/model-residency/vllm/pools/:pool/autoscale` + pure `recommendReplicas()` (C-4): `services/model-residency/autoscale/**`, `vllm.descriptors.ts`, `vllm-residency.controller.ts`. Never enforced; audited as `autoscale.update`.
- `GET admin/inference-activity/breakdown` (C-3): one aggregate SQL in `AiInferenceAttemptRepository.breakdownRequests` (GROUPING SETS for buckets, groups, Other and totals); GPU time = processing time of local, platform-funded attempts (tenant-funded local endpoints excluded — not HOPE GPUs). Keeps the TASK-1166 activity gate (AC-12 clarification).
- History reads `vllm.pool.upsert|delete`, `vllm.placement.apply`, `autoscale.update` as `model-residency.*` with the pool as the target (`residency-history.ts`), so Operations lists them.
- Five artifacts regenerated (openapi, route manifest, portal admin + business, vox-node admin).

**Console** (`features/model-residency/`)
- Tab shell (Overview · Services · Models · Workload · Operations, `?tab=` deep links, `?sheet=<key>` service sheet); Overview (KPI tiles, needs attention, capacity by node/card with headroom line, host CPU/memory, busiest now); Services table + `DetailDrawer` service sheet (Resources · Models · Scaling · Activity).
- New vLLM instance wizard (Model → Service → Placement & reservation → Review → placement progress), Scaling tab (autoscale policy editor + recommendation + replica editor), release confirms, attach model (fit check first; updates an existing keep policy instead of creating a second).
- Workload tab (group by service/model/task/tenant; requests/GPU time/failures; stacked hourly chart; breakdown table; Estimated GPU time) and Operations tab (placement stepper + feed-wide history).

### Gate evidence (2026-11-12)
| Gate | Result |
|---|---|
| Lane RED→GREEN | G1 11+20+11, G2 81 (4 files), G3 12+9+4, C1 58, C2 31, C3 6 — each seen RED first (reports in the lane hand-backs) |
| Stage ③ `turbo run build lint typecheck test --filter=...[86ee7b5bc]` | 33/33 green on the run after the gate fixes (`e75928c2b`); final re-run 32/33 — the one failure is the timing assertion `ai-model-download.processor.task1023.test.ts:128` (129 ms vs 100 ms under full-suite load), untouched by this ticket, 3/3 green in isolation. applications 25,641 passed |
| `api:openapi:check`, `api:portal:check`, `vox-node gen:admin:check` | OK, no drift (690 paths; admin 861 / business 239 ops; 543 routes) |
| API e2e (test gateway 8968, seeded test DB) `task-1178-model-residency` + `backend-residuals` | **26 passed**, 3 consecutive runs |
| Console e2e (test console 5276 → test gateway 8968) `model-residency.task1178` | **21 passed** — tabs/deep links, Overview, service sheet, Workload, Operations, wizard opens and cancels with zero writes, axe 0 violations on 5 tabs × light/dark, no horizontal page scroll at 390/820/1440 |
| Residency console unit tests (all 44 files) | 425 passed |
| Runtime check | screenshots of Overview, Services, sheet, Workload (light), Operations + Overview (dark), Overview (390 px) against the running test stack |

Defects only the live stack caught, fixed before close: breakdown SQL reused the CTE name `keyed` (Postgres 42712 → every breakdown 400; regression test added); Overview tab shared the accessible name "Overview" with the AI Platform nav link (now "Residency overview", label-in-name); Services table pushed Load/Scaling off a 1440 screen; feature-local `Sheet` replaced by `DetailDrawer` (lint rule); `Date.now()` during render in Workload; autoscale PUT read its CAS version after the policies it edits (lost update between concurrent saves).

**OD-7 deviation:** the console e2e ran against the isolated TEST stack (console 5276 → gateway 8968, seeded test DB) instead of `api:dev` + `admin:dev` on the dev DB — same no-model-load guarantee, no dev infra needed. Test DB reset afterwards.

### Wave 2 — follow-ups F-1..F-5 (OD-10, 2026-11-12)
Facts from dev Prometheus (2026-11-12): vLLM series carry `service=hope-vllm-<pool>-gpu<n>`; `hope_vllm_inflight` and `hope_vllm_inflight_limit` exist per instance; no Ollama or LM Studio metrics exist; an idle pool's decode histogram yields NaN.
Contract amendment (frozen before lanes): C-2 rows gain `concurrency: { inflight, limit } | null` (vLLM only); `load.limit` stays null without a measured req/s limit.

| Lane | Owns | Work |
|---|---|---|
| GA services read | `services/model-residency/services-overview/**` | F-2 concurrency + guardrail `uses` from its configured models; F-3 LM Studio/Ollama rows from self-hosted provider connections (slug), present before any readiness snapshot |
| GB writes + signal | `autoscale/**`, `vllm-pools.service.ts`, `vllm-placement/vllm-placement.service.ts` (write path only) | F-1 CAS version read before the value for pool upsert/delete (and placement if the same pattern); F-4 idle pool (zero requests in the window) reads as below target, not "no series" |
| CU console | `features/model-residency/**` | F-5 Pause control, Operations in-flight count on the tab strip, per-service Activity feed in the sheet, "Place instance here" on an over-headroom card (wizard opens on that card); show concurrency on Services, sheet, Overview |

Out of scope, recorded: an Ollama metrics exporter (infra), a measured req/s limit per pool.
Close-out: stage ③ once after merge → push `dev-2.3` → CI build + `promote-dev` → Argo sync → API + console e2e against `api-dev.taphuynh.dev` / `admin.taphuynh.dev`.

### Wave 2 results (2026-11-12)
Lanes GA (`48cc0bd60`), GB (`dd491fab7`), CU (`c1a39125c`) merged into `dev-2.3`; orchestrator wired `AiProviderConnectionServiceModule` + `AiRoutingPolicyServiceModule` into the residency module (no cycle; the app booted for the artifact regeneration).
- **F-1 fixed:** pool upsert/delete read the CAS version before `vllm.pools`; placement `apply` reads the status-record version before its in-flight check (two concurrent applies could open two merge requests). Autoscale PUT already fixed in wave 1.
- **F-2:** vLLM `concurrency` from `hope_vllm_inflight` / `_limit`; guardrail `uses` from its routing-policy models (live: `lmstudio:lm-studio`). HTTP-service load moved to `http_requests_total` (excluding health/metrics/internal probes, idle = 0) — `model_inference_latency_seconds` is exported by stt only on dev. Ollama load stays null: no Ollama metrics exist (infra follow-up).
- **F-3:** LM Studio / Ollama rows from SYSTEM self-hosted provider connections, present before any readiness snapshot.
- **F-4:** idle pool reads 0 (`… >= 0 or sum(rate(count)) == 0`), verified on dev Prometheus: idle `asr` → 0, absent pool → no sample.
- **F-5:** Pause control, Operations in-flight count, per-service Activity feed, "Place instance here" (wizard `initialCard`), concurrency on Services / sheet / Overview.

| Gate | Result |
|---|---|
| Lanes RED→GREEN | GA 33, GB 97 (4 files), CU 40 new + feature-wide 45 files / 440 |
| Stage ③ (`...[86ee7b5bc]`) | 30/33 then fixes: console test type (`'applied'` → `'running'`), console build/typecheck/lint 12/12 re-run green; `harness-tts-internal.controller.test.ts` load flake (3/3 alone, untouched) |
| Artifacts | openapi / portal / vox-node no drift |
| CI pipeline 1664 (`29b6c68f4`) | passed in 30 min incl. `promote-dev` + `verify-dev` |
| API e2e vs `api-dev.taphuynh.dev` (`SKIP_DB_PRECHECK=true RESET_DB=false API_URL=…`) | **19/19** |
| Console e2e vs `admin.taphuynh.dev` | **21/21** (axe both themes, 390/820/1440) |
| Live read check | capacity: node `dell`, 2 cards, GPU + host available; services: 10 rows with real health/replicas |

Open after wave 2: vLLM in-flight gauges appear only after the engine serves traffic (concurrency is null on a freshly restarted idle pool); Activity feed filters the first history page on the client; Pause does not stop refetch-on-focus; the e2e leaves the throwaway pool's entry in `vllm.autoscale` (ignored once the pool is gone); Ollama metrics exporter.

### Wave 3 — the open points (OD-11, 2026-11-13)
Done inline (one writer, no lanes: five small changes on disjoint files).
- **vLLM concurrency on an idle pool.** The vLLM shell sets its in-flight gauges when an engine LOADS (a pin warm-up goes through a lease), not on traffic; dev's `asr` pool simply had nothing loaded (`hope_vllm_resident_gib` = 0, no in-flight series). The services read now also counts `hope_vllm_resident_gib` per pool: a scraped pool with no gauges reports `{ inflight: 0, limit: 0 }` and the console says "No engine loaded" (no bar); an unscraped pool stays `null`. No vLLM change.
- **LM Studio / Ollama load** comes from the inference-attempt ledger (`AiInferenceAttemptRepository.aggregateByConnection`, last 5 min, platform-wide): attempts on the connection, plus — for the legacy engine row — engine calls that named no connection. No exporter needed; a ledger read failure leaves load `null`. The never-matching `lmstudio-residency` PromQL lookup is gone.
- **Activity** reads its own entries: `GET admin/model-residency/history` takes `device` and accepts `vllm`, `ollama`, `stt-worker` as `service` (`RESIDENCY_HISTORY_SERVICES`); the sheet asks `service=vllm&device=<pool>` (or the service name), 10 per page with "Show older"; text / guardrail / harness read nothing. API contract change: openapi, portal and vox-node regenerated.
- **Pause** also stops the re-read on window focus and reconnect (`livePolling()` in `api/polling.ts`; placement too).
- **Pool delete** prunes `vllm.autoscale` of every pool no longer declared (`IVllmAutoscaleService.prune`, CAS version read first, one `autoscale.update` audit per removed policy, `after: null`). A prune failure is logged, never fails the delete. This also clears policies earlier deletes left behind (the dev leftover goes with the next e2e run's delete).

| Gate | Result |
|---|---|
| RED → GREEN | focus test (RED on the old `services.ts`), history `device` filter (RED without the predicate), prune (new method), overview ledger/scraped tests, console "No engine loaded" + server-filter tests |
| Stage ② applications | `vitest related` (6 changed files) **1024 files / 13622 tests green**; residency suites 52 / 640 |
| API module tests | 6 files / 65 green (the TASK-1084 query test pinned `stt-worker` as refused — outdated by design, now refuses `harness` and bad `device` values, accepts `vllm` + `device`) |
| Console feature | 46 files / 445 green; lint clean |
| typecheck | applications, admin-console, api green |
| Artifacts | openapi coverage OK; portal and vox-node no drift |
| CI pipeline 1689 (`8f98bacf6`) | 47 jobs green incl. `promote-dev` + `verify-dev` |
| API e2e vs `api-dev.taphuynh.dev` | **20/20** (new: pool delete removes its policy) |
| Console e2e vs `admin.taphuynh.dev` | **21/21** |
| Live read check | `vllm:asr` concurrency `{0, 0}` (pool scraped, no engine loaded); `lmstudio:lm-studio` load 0 req/min from the ledger (was null); `history?service=vllm&device=asr` → the pool's 2 entries; `vllm.autoscale` value `{}` — earlier e2e leftovers pruned by this run's pool delete |

Nothing from the wave 2 open list remains. Still true and out of scope: no measured per-pool req/s limit (`load.limit` null).

### Follow-ups (not done here)
- **F-1 (defect, TASK-1165 code):** `VllmPoolsService.putPool/deletePool` read `vllm.pools`, then read the CAS version just before writing, so two concurrent pool saves both pass and the second silently drops the first pool (reproduced by parallel e2e workers). Same one-line reorder as the autoscale fix above.
- **F-2:** C-2 `load.limit` is always null (no measured per-pool limit exists); Ollama rows carry no cards/VRAM/load (no Ollama agent or metrics); `guardrail.uses` is empty (no source names its engine).
- **F-3:** LM Studio / Ollama rows need a warm readiness snapshot; slugs come from the engine host label.
- **F-4:** autoscale signal series match `service=~"hope-vllm-<pool>-gpu<n>"` — verify against live dev Prometheus; an idle pool's latency histogram yields NaN (reads as "no series", so no latency-based scale-down).
- **F-5:** brief items not built: Pause control on the live indicator, Operations count on the tab strip, per-service Activity feed (links to Operations), "Place instance here" on an over-headroom card.
- **F-6:** test-DB leftovers from racing e2e runs are cleared by the reset; the spec now runs serially on its throwaway pool.

## Change History
| Date | Change |
|---|---|
| 2026-11-11 | Ticket created; OD-1 to OD-4 recorded; design brief and board wave started; plan drafted for gate G-1 |
| 2026-11-11 | 12 boards written by 4 parallel authors, cross-checked (scale-down capacity, replica fit and tts model list made consistent), published to the canvas `GSGW4Epk6UkTeJaH2Ubhxg` version `1794415769-c2d7` and synced to the hub (`b037e78`). Review list: hub `designs/hope-v2/platform-console/REVIEW.md` → TASK-1178 |
| 2026-11-12 | G-1 approved by the owner (OD-5 to OD-9). Four contract fixtures frozen; C-1 gains `headroomLineMiB` and signed `headroomMiB` (OD-9), C-3 gains `measure` |
| 2026-11-12 | Lanes G1–G3, C1–C3, T built and merged into `dev-2.3`; wiring, gate fixes and live-stack defects fixed; stage ③, API e2e (26) and console e2e (21) green; status Review |
| 2026-11-12 | Wave 2 (F-1..F-5) merged, pushed and deployed (pipeline 1664); HTTP-service load fixed from live Prometheus; API e2e 19/19 and console e2e 21/21 on the dev cluster |
| 2026-11-13 | Wave 3 (OD-11): idle-pool concurrency, LM Studio / Ollama load from the ledger, server-filtered Activity (`device` on the history route), Pause stops focus re-reads, pool delete prunes `vllm.autoscale`; stage ② green; deployed (pipeline 1689), cluster e2e API 20/20 and console 21/21 |
| 2026-11-13 | Closed by the owner; status Completed |
