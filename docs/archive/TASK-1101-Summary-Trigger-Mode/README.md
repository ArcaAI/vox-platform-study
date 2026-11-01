# TASK-1101 — Manual "Generate Summary" trigger mode (`consultation.summaryTrigger`)
**Status:** Completed · **Type:** feature · **Branch:** dev-2.3 · **Source:** ALaaS coverage gap G-02 (2026-10-26) · **Stories:** US-23 (AC1, AC4, AC5, AC6); touches US-25

## Summary
HOPE writes the note on every stop; ALaaS needs Stop to finalise only the transcript and the note to be written only on request (`POST consultations/:id/summary/async`).
Owner (2026-10-31): SYSTEM default `manual` and every existing tenant flips with it; `auto_on_stop` is set by tenant admins, department admins (own departments) and agent/workflow authors; `summary/async` answers 409 `CONSULTATION_NOT_STOPPED` while capture is live (manual mode, so now the default).
Approach: governed setting `consultation.summaryTrigger` (department → tenant → SYSTEM, stamped at open); a manual stop starts no note, the governed handoff holds until released, `processingReason = TRANSCRIPT_READY`. Two narrow write routes carry the widened writer set; no harness change.
Next step: owner approves this Phase B plan (gate 2), then lanes L1 → L2 → (L3 ∥ L4) → L5.

## Requirement Analysis

### Problem (ALaaS PRD, `ALaaSDocs/docs/technical/rtm.csv` rows US-23)
| AC | PRD text (paraphrased) | Today in HOPE |
|---|---|---|
| US-23-AC1 | Stop does NOT start summarization in decoupled mode | PARTIAL: the note is always written on stop |
| US-23-AC2 | Generate is disabled while recording and enabled after Stop | CLIENT. HOPE has no server-side refusal while capturing (see OD-4) |
| US-23-AC3 | Generate starts processing with visible progress | COVERED by `summary/async` and the job SSE |
| US-23-AC4 | The clinician controls when tokens are spent | PARTIAL: depends on AC1 |
| US-23-AC5 | Same-day visits accumulate dialogue without early summaries | PARTIAL: each stop re-finalises |
| US-23-AC6 | A department setting can switch to AUTO_ON_STOP | PARTIAL: the only lever is a per-department workflow assignment with a disabled generation node, and governed graphs ignore it |
| US-25 (P1) | End-of-day fallback for stopped visits that have no note | GAP. This ticket provides the scan predicate only |

Consumers: the ALaaS server (vox-node, service account with `clinicianUserId`) and the ALaaS browser UI (`@arcaai/vox` `useConsultation`). Department and tenant administrators set the mode in the admin console.

### Acceptance criteria (this ticket)
1. **AC-1 Setting.** The descriptor `consultation.summaryTrigger` (`'manual' | 'auto_on_stop'`) is registered: `global-kv`, `maxScope: 'tenant'`, `failMode: 'open-to-default'`, `default: 'manual'` (OD-1). A SYSTEM row (`value 'manual'`, namespace `registry`) is seeded like `seed/11d-stt-diarization-default-setting.ts`. Only a SUPER_ADMIN writes the system scope (existing lane, `PUT admin/settings/registry/:key`). No `auto_on_stop` row is written for any tenant.
2. **AC-2 Department layer.** A department can hold its own value, or null for no opinion. Effective resolution is department → tenant → SYSTEM → code default and reports `source ∈ {department, tenant, system, code-default}`. Another tenant's department is never read: it returns 404 on write and is never consulted on read.
3. **AC-3 Stamp at open.** `open` writes `metadata.summaryTrigger = { mode, source, resolvedAt }` the first time a consultation is created. Re-opening the same visit does not re-resolve it. `ConsultationResponse.summaryTrigger` exposes `{ mode, source }`. Rows from before this change have no stamp and are resolved live, read-only.
4. **AC-4 Manual stop, harness-doc lane.** With mode `manual`, a stop (any encounter) starts no harness-doc run: the `TranscriptionCreated` auto path skips (`consultation-event.handler.ts:236`) and `EncounterRefinalizeService` `trigger:'stop'` returns `not-refinalize` with reason `manual-trigger`. After the final transcript lands, processing settles to `IDLE` with `processingReason = 'TRANSCRIPT_READY'` and `isNoteReady()` is false.
5. **AC-5 Manual stop, governed lane.** With mode `manual`, `readLiveHandoff` answers `{ ended:false, pendingReason:'SUMMARY_TRIGGER_MANUAL' }` for a STOPPED consultation until a release exists for the current transcript state. `markGovernedFirstSummarizing` does not set SUMMARIZING. Re-finalisation on later stops does not supersede the run. No note is written, and processing is `IDLE + TRANSCRIPT_READY`.
6. **AC-6 Explicit request in manual mode.** `POST :id/summary/async` on a STOPPED manual consultation with a folded transcript produces exactly one note over the whole visit (all encounters), as follows:
   - **Governed, open-time run still RUNNING:** write a release for the current transcript state (`stateKey`). The parked run's next poll ends the handoff. The job returned to the caller completes when the note lands (existing jobId-less governed job tracking).
   - **Governed, run no longer RUNNING** (handoff wait expired, or encounter 2 or later): supersede through the existing `refinalizeGoverned` path. Its new run's `runId` is released.
   - **Harness-doc:** the existing explicit start or re-finalise path.
   - Repeating the request with the same `Idempotency-Key`, or while a note for the same `stateKey` is in flight, coalesces into one job (existing claim). Processing goes `SUMMARIZING` → `IDLE + NOTE_READY` or `AWAITING_REVIEW`.
7. **AC-7 Auto mode unchanged.** With mode `auto_on_stop` (and on every pre-existing consultation without a stamp whose effective mode is `auto_on_stop`), every existing test of stop, re-finalise, resume and handoff passes unmodified.
8. **AC-8 Handoff expiry is not a failure.** If a manual-mode governed run reaches its handoff ceiling (`LIVE_HANDOFF_MAX_WAIT_SECONDS = 7200`, `apps/harness/.../interpreter/caps.py:55`), the consultation ends at `IDLE + TRANSCRIPT_READY`, never `FAILED`, and no degraded note is persisted. A later request takes the supersede branch of AC-6.
9. **AC-9 Vocabulary.** `TRANSCRIPT_READY_REASON` and `isTranscriptReadyForNote(state)` are added to `@arcaai/types` (`consultation-lifecycle.ts`) and mirrored in `packages/vox-node/src/types/consultation-lifecycle.ts`, with a parity test. The lifecycle SSE `LifecycleEvent` carries the reason.
10. **AC-10 SDKs.** vox-node: `ConsultationHandle.summaryTrigger` and `transcriptReady` getters, and `generateSummary()` unchanged. vox: `useConsultation()` exposes `summaryTrigger` and `canGenerateSummary` (STOPPED, not SUMMARIZING, not FINALIZING_TRANSCRIPT). Minor version bump for the fixed group.
11. **AC-11 Audit.** A note produced by an explicit request in manual mode records `trigger: 'MANUAL_REQUEST'` in the summary metadata (`GenerationTrigger.SUMMARY_REGENERATE` stays the seam trigger). The settings write emits the existing `ResourceUpdated` sys-event for `GlobalSetting` and `Department`.
12. **AC-12 Narrow writers.** A caller holding `manage:Agent` or `manage:WorkflowDefinition` (and no other admin grant) can read and write THIS setting at tenant scope (`/admin/settings/summary-trigger`) and on any department of its tenant (`PATCH admin/departments/:id/summary-trigger`), and nothing else: `PUT admin/settings/registry/:key` (any key), `PATCH admin/departments/:id` and `:id/prompt-config` stay 403 for it. A DEPARTMENT_ADMIN writes only the departments in its `scopeOverrides.departmentIds` (403 `DEPARTMENT_ADMIN_SCOPE` elsewhere, and on the tenant route). A foreign department or tenant is 404.
13. **AC-13 Default flip.** With no tenant or department row, a new consultation stamps `{ mode:'manual', source:'system' }`; an unstamped pre-deploy row resolves live to the same.

### Out of scope
- The US-25 end-of-day generator, `GenerationTrigger.END_OF_DAY` and the clinician inbox (G-05). This ticket provides the predicate `status=STOPPED ∧ processing=IDLE ∧ processingReason=TRANSCRIPT_READY`.
- Token spend of the live (realtime) lane while recording. That is governed by the `consultation.realtime.*` descriptors and the graph's realtime nodes. It is separate from the finalize note (see Risks R-5).
- A per-doctor override. Owner #5 / TASK-882 dropped the per-doctor generation opt-out (`config-resolver.service.ts:190`).
- The pre-summary (`summary/pre-summary/async`).

### Owner decisions required
_Historical options and recommendations. The owner's rulings in **Owner Decisions** (end of file) override this table: OD-1 is `manual`, not (a)._

| OD | Question | Options | Recommendation |
|---|---|---|---|
| OD-1 (C-07) | SYSTEM default mode | (a) `auto_on_stop`: today's behaviour for every tenant, and BCMCH's tenant admin sets `manual`; (b) `manual`: the PRD's "standard decoupled mode", which changes every existing tenant | **(a)**. Nothing changes silently for existing tenants. ALaaS onboarding sets the tenant row (or department rows). |
| OD-2 | Where the department layer lives. The registry has **no** department scope: `targetTenantFor` refuses anything except `system`/`tenant` (`settings-registry-write.service.ts:596-602`), and `resolveEffective`'s global-kv lane is tenant → SYSTEM only (`effective-settings.service.ts:124-128`). | (a) a nullable `Department.summaryTrigger` enum column, written through the existing department PATCH (If-Match OCC), with a small resolver that walks department → `TenantSettingsService.resolve`; (b) generalise the registry to department rows (new `GlobalSetting` scope columns, write-lane and console work: L-sized, cross-cutting); (c) tenant-only now, departments later | **(a)**. It is the smallest change that meets US-23-AC6 and follows the Department prompt-config precedent (`department.prisma`: `defaultSummaryTemplate`, `revisitPromptId`). If more department-scoped knobs appear, (b) becomes its own ticket. |
| OD-3 | How a governed manual run waits | (a) hold the open-time run at the gateway handoff and release it per `stateKey`; when the 2 h ceiling expires, fall back to supersede (no harness change); (b) cancel the open-time run at a manual stop and always supersede on request; (c) a harness `workflow.patched` wait that honours `pendingReason:'SUMMARY_TRIGGER_MANUAL'` without a ceiling | **(a)**. No Temporal change and no replay risk. A request within 2 h joins the warm run; after that the existing supersede path covers it. (c) needs replay fixtures and a drained deploy (rule 06). |
| OD-4 | Should `summary/async` refuse while capture is live (OPEN/RECORDING/PAUSED)? Today nothing refuses it (`consultation.controller.ts:2341-2373`), and a non-STOPPED request falls through to a fresh harness-doc start. | (a) 409 `CONSULTATION_NOT_STOPPED` in `manual` mode only; (b) in both modes; (c) leave it to the client | **(a)** now. (b) would change auto-mode behaviour, which the e2e suite pins. Revisit with C-02 / G-09. |
| OD-5 | Legacy (twelve-value) projection of `STOPPED + IDLE + TRANSCRIPT_READY` | (a) keep `DRAINING` (the current fallthrough in `legacy-status-projection.ts`); (b) map to `PENDING_REVIEW` | **(a)**. `PENDING_REVIEW` would claim that a note exists. Both SDKs send `X-Hope-Lifecycle: 2`, so only clients older than 4.x see `DRAINING`. |

## Current State Evaluation
Re-verified at `dev-2.3` HEAD on 2026-10-31 (Phase A scout + Phase B grep). Paths under `packages/applications/src/services/` are shortened to `.../`.

| Fact | Evidence (dev-2.3) |
|---|---|
| Stop sets `FINALIZING_TRANSCRIPT`, waits for the final transcript, restores `prior ?? IDLE` with **no reason** (compare-and-set `onlyIfProcessing: FINALIZING_TRANSCRIPT`), and emits `EncounterStopped` and `transcript_final` | `.../consultation/lifecycle/consultation-lifecycle.service.ts:238-306` (restore at :283-285, emit at :300) |
| A late final completes the stop elsewhere | `.../consultation/transcript-record/transcript-record.service.ts:893` (`completePendingStop`, called at :296) |
| Harness-doc auto path gated by `config.autoSummaryEnabled` | `.../consultation/events/consultation-event.handler.ts:236` |
| `autoSummaryEnabled` is forced `false` when the consultation is governed, otherwise it comes from the graph generation node `enabled` | `.../consultation/note-generation/note-generation.service.ts:396-399`; `.../config-resolver/config-resolver.service.ts:189` |
| Per-stop re-finalisation lives in `EncounterRefinalizeService` (`onTranscriptionCreated` / `onEncounterStopped`, trigger `'stop'`); the handler's resumed-recording block is a separate supersede | `.../consultation/workflow-dispatch/encounter-refinalize.service.ts:171` (`onTranscriptionCreated`), `:208` (`onEncounterStopped`), `:302` (`refinalize`), explicit branches `:317`, `:354-355` |
| `markGovernedFirstSummarizing` sets SUMMARIZING at stop for a governed encounter 1 | calls `encounter-refinalize.service.ts:218`, `:379`; definition `:440` |
| An explicit request joins a RUNNING open-time run, regenerates a written note, or starts a fresh harness-doc run | `explicitFirstRequest` defined at `encounter-refinalize.service.ts:1019`, used at `:355`; `refinalizeGoverned` `:476`; `note-generation.service.ts:119` (`generate`) |
| A governed encounter-1 note comes from the **open-time governing run**, which polls the gateway live handoff and finalises when it answers `ended` (STOPPED counts as ended) | `apps/harness/src/harness/temporal/interpreter/workflow.py:326` (`_LIVE_HANDOFF_MAX_WAIT`), deadline `:1310`, expiry check `:1335`; gateway `.../consultation/live-documentation/live-documentation.service.ts:9915` (`readLiveHandoff`), `stillLive` at `:9930-9931` |
| The handoff wait has a 2 h ceiling; after it the walk continues and nodes degrade `no_bound_text` | `apps/harness/.../interpreter/caps.py:55` (`LIVE_HANDOFF_MAX_WAIT_SECONDS = 7200`), `workflow.py:1335` |
| Hold-with-declared-reason precedent | `live-documentation.service.ts:1546` (`LIVE_HANDOFF_PENDING_NOTE_PLAN`), returned at `:9948` |
| `summary/async` route: scopes `consultation:report:write` / `svc:consultation:report:write`, Idempotency-Key, **no status precondition**; machine callers act as `owned.doctorId` | `apps/api/src/modules/consultation/consultation.controller.ts:2478` (route), `:2496` (`generateSummaryAsync`), `:2505` (userId), `:2519` (`startHarnessSummaryJob`, TASK-1102 `applyChoice` runs first inside it); generation-plane doc comment `:2219` |
| Consultation creation: `open` → `openEpisode` → `createEpisode` (the only first-create path) | `.../consultation/consultation/consultation.service.ts:1496` (`openEpisode`), `:1683` (`createEpisode`); response mapping `consultation/consultation.dto.mapper.ts`, `dto/consultation.response.ts` |
| `isNoteReady` and `NOTE_READY_REASON`; `processingReason` is an open string | `packages/types/src/consultation-lifecycle.ts:48, 82-91` |
| Legacy projection falls through to `DRAINING` for STOPPED+IDLE without NOTE_READY | `.../consultation/lifecycle/legacy-status-projection.ts:27, 42` |
| Settings registry: `PUT admin/settings/registry/:key` is gated `@CanManage('GlobalSetting')`; the write service performs **no CASL check of its own** (only `globalOnly` and system-scope super-admin checks), so authorisation lives on the route | `apps/api/src/modules/settings-catalog/settings-registry-write.controller.ts:162-163`; `.../settings-registry/settings-registry-write.service.ts:223, 236, 575, 596` |
| Registry has **no** department scope (`targetTenantFor` system/tenant only; global-kv lane tenant → SYSTEM) | `settings-registry-write.service.ts:596`; `.../settings-registry/effective-settings.service.ts:124` |
| SYSTEM registry row seed precedent | `packages/database/src/prisma/db_main/seed/11d-stt-diarization-default-setting.ts` (key, `name` = descriptor label, namespace `registry`, `tenantId = SYSTEM_TENANT_ID`), registered in `seed/index.ts:31, 287`; also `11c-consultation-gate-settings.ts` |
| Department controller: class gate `@CanManage('Department')`, `@ForbidApiKey`, `@RequiredSvcScopes('svc:admin:department:manage')`; PATCH `:id` and PATCH `:id/prompt-config` (If-Match OCC) | `apps/api/src/modules/department/department.controller.ts:21-25`, `:120-158`, `:161-188` |
| Handler-level authz metadata **overrides** the class (`getAllAndOverride`), and `AuthorizeAny` (OR mode) exists | `packages/applications/src/authorization/unified-auth.guard.ts:656, 661`; `authorization.guard.ts:95, 116`; `decorators.ts:98` (`AuthorizeAny`), `:330` (`CanManage`) |
| `DEPARTMENT_ADMIN` holds **only `read:Department`** (no manage), plus `manage:WorkflowAssignment` / `DocumentTemplateAssignment` / `DnaHouseStyle` conditioned on its departments; CASL conditions are type-only at the guard, so services call `assertMayManageDepartment` after the row lookup | `seed/01-policy.ts:674-712`; `packages/applications/src/authorization/department-admin.guard.ts` (`assertMayManageDepartment`, `assertMayManageTenantTier`); used by `workflow-assignment.service.ts`, `document-template-assignment.service.ts`, `dna-house-style.service.ts` |
| `manage:Agent` / `manage:WorkflowDefinition` route gates; seeded only inside `tenant-full-access` (no narrow seeded role) | `apps/api/src/modules/agent-admin/agent-admin.controller.ts:69`; `apps/api/src/modules/workflow-definition/workflow-definition.controller.ts:64`; `seed/01-policy.ts:284, 339` |
| `DepartmentService` does not inject `IDepartmentAdminGuard` today | `.../department/department.service.ts` (`update` :282, `updatePromptConfig` :363) |
| API unit harness: `apps/api/tests/helpers/test-app-module.ts` replaces `IAppSettingsService` with a defaults-only stub (no `globalSettingRepository.findAll`). Anything resolving the key through it gets the descriptor default (`manual`). No test-app-module consumer reaches `open`, `stop` or `summary/async` today, so nothing leaks | `test-app-module.ts:20-30, 64-70`; grep of its consumers |
| e2e runs `fullyParallel: true` locally (`workers: 1` in CI); test tenants have no per-tenant settings fixture | `playwright.config.ts:112, 121` |
| SDK surfaces | `packages/vox-node/src/resources/consultation-handle.ts:740` (`generateSummary`; doc refs `:15`, `:570`); `packages/agentic-sdk-v2/src/hooks/useConsultation.ts:122` (type), `:366` (impl) |

Related tickets (not archived): `docs/implementation/TASK-1074-E2E-Round3-Fixes` (explicit regenerate supersedes a parked run), `TASK-1092-E2E-Round17` (N3/N4 late final and queued section regenerate), `TASK-1094-E2E-Fixes` (staged encounters, OD-4), `TASK-1102` (department admin guard, sticky template on `summary/async`). Wave-1 siblings: `TASK-1103-Service-Account-Consultation-History` (also edits `consultation.controller.ts`, `consultation.service.ts`, `consultation.dto.mapper.ts`), `TASK-1104-Clinician-Notification-Inbox`.

## Implementation Plan

### Design
**Frozen contract (shared by every lane; changes need the orchestrator).**
- Key `consultation.summaryTrigger`; values `'manual' | 'auto_on_stop'` (registry), `MANUAL | AUTO_ON_STOP | null` (Department column, Prisma enum `SummaryTriggerMode`).
- `ConsultationResponse.summaryTrigger: { mode: 'manual'|'auto_on_stop', source: 'department'|'tenant'|'system'|'code-default' } | null`.
- `processingReason = 'TRANSCRIPT_READY'` (`TRANSCRIPT_READY_REASON`); handoff `pendingReason = 'SUMMARY_TRIGGER_MANUAL'`; refinalize outcome reason `'manual-trigger'`; error code `CONSULTATION_NOT_STOPPED` (409); summary metadata `trigger: 'MANUAL_REQUEST'`.
- Routes: `GET|PUT|DELETE admin/settings/summary-trigger` (tenant row) and `PATCH admin/departments/:id/summary-trigger` (department column). Bodies below.

**Descriptor** (new file `descriptors/consultation-summary-trigger.descriptors.ts`, registered in `registry.ts`):
```ts
{ key: 'consultation.summaryTrigger', tier: 'global-kv', dataType: 'string', sensitivity: 'internal',
  maxScope: 'tenant', editableBy: 'GlobalSetting', failMode: 'open-to-default',
  category: CONSULTATION_PIPELINE_CATEGORY, label: 'Note generation trigger',
  default: 'manual' /* OD-1, owner 2026-10-31 */, validate: v => v==='manual'||v==='auto_on_stop' ? undefined : "must be 'manual' or 'auto_on_stop'" }
```
**SYSTEM row seed (OD-1):** new `packages/database/src/prisma/db_main/seed/11e-consultation-summary-trigger-setting.ts`, a copy of the `11d` shape: `key`, `name` = the descriptor `label` verbatim, `value: 'manual'`, namespace `registry`, `tenantId: SYSTEM_TENANT_ID`, idempotent upsert that refreshes metadata and never overwrites an operator `value`. Registered in `seed/index.ts` after `seedSttDiarizationDefaultSetting`. **No tenant rows are seeded or migrated** (every tenant flips to manual).

**Department column (OD-2a):** `enum SummaryTriggerMode { MANUAL AUTO_ON_STOP }` in `enums.prisma`, `summaryTrigger SummaryTriggerMode?` on `Department`. Null means no opinion. Migration authored by the orchestrator in the primary checkout.

**Resolver** `SummaryTriggerService.resolve({tenantId, departmentId})` returns `{mode, source}` via `walkCascade` (`settings-registry/scope-cascade.ts:25`) over [department row → `TenantSettingsService.resolve(key, tenantId)`] with the descriptor default as the code default. The department read goes through `DepartmentRepository` (tenant-scoped), so a foreign `departmentId` is no opinion. A department read failure propagates (registry rule: `failMode` covers only an ABSENT value). The same service exposes `effectiveFor(consultation)` (stamp, else live resolve) and `assertRequestable(consultation)` (the OD-4 check).

**Stamp** in `ConsultationService.createEpisode` (`consultation.service.ts:1683`, reached from `openEpisode` :1496), only on creation: `metadata.summaryTrigger = { mode, source, resolvedAt }`. A re-open returns the existing row untouched. `readSummaryTrigger(metadata)` lives beside `governing-engine.ts`. Mapper `consultation.dto.mapper.ts` adds `summaryTrigger` to the response (stamp, or live resolve for unstamped rows; read-only).

**Gates (manual mode only):**
| Site | Change |
|---|---|
| `consultation-event.handler.ts:236` | `if (!config.autoSummaryEnabled \|\| manual) return` (log `Manual summary trigger — note waits for an explicit request`). The resumed-supersede branches (`refinaliseGovernedResume`) are skipped too. |
| `EncounterRefinalizeService.refinalize` (:302) and `onEncounterStopped` (:208) | `trigger==='stop' && manual` returns `{kind:'not-refinalize', reason:'manual-trigger'}` **before** `markGovernedFirstSummarizing` (:218, :379) and before the claim. |
| `lifecycle.stop` restore (:283) and `completePendingStop` (`transcript-record.service.ts:893`) | when the restored processing is IDLE and the mode is manual: `processingReason = 'TRANSCRIPT_READY'` in the same compare-and-set |
| `readLiveHandoff` (:9915), after the `stillLive` check (:9930-9931) | `if (manual && !(await this.isReleased(consultationId, runId, stateKey))) return { ended:false, outputs:{}, context:{}, pendingReason:'SUMMARY_TRIGGER_MANUAL' }` |
| `explicitFirstRequest` (:1019) / `refinalize` explicit (:354) | manual + governed + run RUNNING + not written: **release** (Redis `SET summary-release:{consultationId}` = `{stateKey, runId?}`, TTL 7200; durable copy in `metadata.summaryRelease` via a versioned write) + `SUMMARIZING` + register the caller's jobId as the governed job. Otherwise the existing supersede path (`refinalizeGoverned` :476), with the new `runId` released. |
| governed-run settle on handoff expiry (`workflow.py:1335` degrade → gateway settle site, pinned by L2's first RED test T8) | a manual consultation whose run ends with the handoff never released becomes `IDLE + TRANSCRIPT_READY`, never FAILED, and no draft is persisted |

**OD-4 409 (now default behaviour).** `generateSummaryAsync` (`consultation.controller.ts:2496`) calls `summaryTrigger.assertRequestable(owned)` right after `verifyConsultationOwnership` and **before** `runIdempotent` / `startHarnessSummaryJob`, so a refusal persists nothing (not even the TASK-1102 sticky template choice). It throws 409 `CONSULTATION_NOT_STOPPED` when the effective mode is `manual` and `status ∈ LIVE_CAPTURE_STATUSES` (OPEN, RECORDING, PAUSED). STOPPED, CLOSED_* and every `auto_on_stop` row pass unchanged. Order: 404 ownership → 409 state → 400 template (`TEMPLATE_NOT_SELECTABLE`) → start.

**Write paths and authz narrowing (OD-1, OD-2; tenancy/authz risk flag).** Two dedicated routes carry the widened writer set; the generic routes keep their gates.
| Route | Gate | Body (whitelist, `forbidNonWhitelisted`) | Does |
|---|---|---|---|
| `GET admin/settings/summary-trigger` | `@AuthorizeAny(['read','GlobalSetting'],['manage','Agent'],['manage','WorkflowDefinition'])` | — | effective tenant value + `source` + row `version` (ETag) |
| `PUT admin/settings/summary-trigger` | `@AuthorizeAny(['manage','GlobalSetting'],['manage','Agent'],['manage','WorkflowDefinition'])` | `{ mode: 'manual'\|'auto_on_stop' }` | `SettingsRegistryWriteService.write(CONSULTATION_SUMMARY_TRIGGER_KEY, mode, { scope:'tenant', expectedVersion })`. Key is a constant and scope is pinned to `tenant`: no `key`/`scope` field exists, so neither another setting nor the SYSTEM row is reachable. Existing OCC (If-Match when a row exists, 412/428) and `ResourceUpdated` sys-event. |
| `DELETE admin/settings/summary-trigger` | as PUT | — | reset the tenant row (inherit SYSTEM) via the write service's reset |
| `PATCH admin/departments/:id/summary-trigger` | method-level `@AuthorizeAny(['manage','Department'],['manage','Agent'],['manage','WorkflowDefinition'],['manage','WorkflowAssignment'])` (overrides the class `@CanManage('Department')`; class `@ForbidApiKey` + `svc:admin:department:manage` still apply) + `@RequiresIfMatch()` | `{ summaryTrigger: 'MANUAL'\|'AUTO_ON_STOP'\|null }` | `DepartmentService.updateSummaryTrigger(id, dto)`: tenant-scoped load (foreign → 404) → `IDepartmentAdminGuard.assertMayManageDepartment(tenantId, id)` (department-limited caller outside its `departmentIds` → 403 `DEPARTMENT_ADMIN_SCOPE`) → CAS write of **only** `summaryTrigger` + `version` → `ResourceUpdated` (Department). |

- The tenant controller is a new `apps/api/src/modules/settings-catalog/settings-summary-trigger.controller.ts`, mounted at `admin/settings` with the class decorators of `settings-registry-write.controller.ts` (`@ForbidApiKey`, `@RequiredSvcScopes('svc:admin:settings:manage')`), registered in `settings-catalog.module.ts` before `GlobalSettingModule` so the static segment wins over `admin/settings/:id` (precedent: `settings-note-parallel.controller.ts`). Its PUT/DELETE call `IDepartmentAdminGuard.assertMayManageTenantTier(tenantId)` first (row-independent), so a department-limited caller cannot write the tenant row.
- `manage:WorkflowAssignment` is the department-admin marker: it is the write grant `department-admin-manage` carries (`01-policy.ts:697-702`); TENANT_ADMIN holds it tenant-wide. CASL conditions are type-only at the guard, so the service's `assertMayManageDepartment` is the real row check.
- `UpdateDepartmentRequest` / `CreateDepartmentRequest` do **not** gain the field: one write path, one audit shape. `DepartmentResponse` exposes it.
- Why not widen `PUT registry/:key` or the department PATCH with an any-of: both take arbitrary keys / fields, so an Agent author would gain every tenant setting or every department field.

**Wire examples**
```http
GET /api/v1/consultations/{id}         (X-Hope-Lifecycle: 2)
→ 200 { "status":"STOPPED", "processing":"IDLE", "processingReason":"TRANSCRIPT_READY",
        "summaryTrigger": { "mode":"manual", "source":"system" }, ... }

POST /api/v1/consultations/{id}/summary/async   Idempotency-Key: k1   {}
→ 201 { "jobId":"harness-doc-…", "status":"pending", "consultationId":"…" }
→ 409 { "code":"CONSULTATION_NOT_STOPPED" }      (manual mode, status OPEN/RECORDING/PAUSED)

PUT /api/v1/admin/settings/summary-trigger              { "mode": "auto_on_stop" }   (If-Match once a row exists)
PATCH /api/v1/admin/departments/{id}/summary-trigger   If-Match: "7"   { "summaryTrigger": "AUTO_ON_STOP" }   (null clears)
```

### Layer order (files)
1. **Database (orchestrator + L1):** `packages/database/src/prisma/db_main/enums.prisma` (enum), `department.prisma` (column); migration `<ts>_task_1101_department_summary_trigger` authored on the shadow DB by the orchestrator in the primary checkout; `seed/11e-consultation-summary-trigger-setting.ts` + `seed/index.ts` registration (L1).
2. **Domain (L1):** `pnpm gen:model`; hand-edit `DepartmentEntity.ts`, `DepartmentFactory.ts`, `DepartmentEntityMapper.ts` (keep `FIELDS_NOT_WRITABLE`); domain enum in `packages/domains/src/enums/`.
3. **Services:** L1: `department/{department.service.ts (updateSummaryTrigger + IDepartmentAdminGuard injection), IDepartmentService.ts, department.service.module.ts, department.dto.mapper.ts, dto/update-department-summary-trigger.request.ts, dto/department.response.ts}`. L2: `settings-registry/descriptors/consultation-summary-trigger.descriptors.ts` + `registry.ts`; `consultation/summary-trigger/{summary-trigger.service.ts,summary-trigger.ts,index.ts}` + module wiring; `consultation/consultation/consultation.service.ts` (`createEpisode` only); `consultation/consultation/consultation.dto.mapper.ts` + `dto/consultation.response.ts` (`summaryTrigger` field only); `lifecycle/consultation-lifecycle.service.ts`; `transcript-record/transcript-record.service.ts`; `events/consultation-event.handler.ts`; `workflow-dispatch/encounter-refinalize.service.ts`; `live-documentation/live-documentation.service.ts`; `note-generation/note-generation.service.ts` (`MANUAL_REQUEST` metadata); the governed-settle site.
4. **API (L3):** `consultation.controller.ts` (`generateSummaryAsync` + constructor + `@ApiResponse(409)` only); `department.controller.ts` (`updateSummaryTrigger` route); new `settings-catalog/settings-summary-trigger.controller.ts` + `dto/summary-trigger-setting.dto.ts` + `settings-catalog.module.ts`. Orchestrator regenerates all five artifacts.
5. **Types/SDKs (L4):** `packages/types/src/consultation-lifecycle.ts`; `packages/vox-node/src/types/consultation-lifecycle.ts`, `resources/consultation-handle.ts`; `packages/agentic-sdk-v2/src/hooks/useConsultation.ts`; `.changeset/task-1101-summary-trigger.md` (minor; separate file from TASK-1103's changeset).
6. **Admin console (L5):** department edit form field (inherit / Manual / Auto on stop) calling the department sub-route, under `apps/admin-console/src/features/departments/**`. The tenant/system value shows in the registry-driven catalog with no code.
7. **Docs:** this README.

### TDD test list (RED first)
Paths without a package prefix are under `packages/applications/src/services/`. One RED test per AC; every row is new unless marked.
| # | AC | Level | File | Asserts |
|---|---|---|---|---|
| T1 | AC-1 | unit | `settings-registry/__tests__/consultation-summary-trigger.descriptor.test.ts` | registered; validate rejects `'auto'`; **default `'manual'`**; `maxScope` tenant; `label` equals the seed row `name` |
| T1s | AC-1, AC-13 | unit | `packages/database/src/prisma/db_main/seed/__tests__/consultation-summary-trigger-seed.task1101.test.ts` | SYSTEM row: `tenantId = SYSTEM_TENANT_ID`, namespace `registry`, value `'manual'`; re-run does not overwrite an operator value; **no** tenant-scoped row is written |
| T2 | AC-2 | unit | `consultation/summary-trigger/__tests__/summary-trigger.service.test.ts` | dept MANUAL beats tenant auto; dept AUTO_ON_STOP beats tenant manual; dept null leads to tenant; dept read error propagates; foreign dept is no opinion |
| T2d | AC-13 | unit | same file, `describe('default flip')` | tenant with no row and SYSTEM row present → `{manual, system}`; both absent → `{manual, code-default}` |
| T3 | AC-3, AC-13 | unit | `consultation/consultation/__tests__/open-summary-trigger.task1101.test.ts` | stamp written once in `createEpisode`, not on re-open; unstamped row maps live; response field shape |
| T4 | AC-4 | unit | `consultation/lifecycle/__tests__/stop-transcript-ready.task1101.test.ts` | manual: IDLE + TRANSCRIPT_READY via CAS; auto: reason null (unchanged); pending stop completed by `completePendingStop` with the same reason |
| T5 | AC-4 | unit | `consultation/events/__tests__/consultation-event.handler.manual.task1101.test.ts` | manual: `generate` never called (first stop, resume-supersede, resume-governed) |
| T6 | AC-4, AC-6 | unit | `consultation/workflow-dispatch/__tests__/encounter-refinalize.manual.task1101.test.ts` | stop → `not-refinalize/manual-trigger`, no SUMMARIZING, no claim; explicit + governed RUNNING → release + join; explicit after expiry → supersede; double explicit coalesces; encounter-2 explicit re-finalises once over the whole visit |
| T7 | AC-5 | unit | `consultation/live-documentation/__tests__/live-handoff.manual.task1101.test.ts` | STOPPED + manual + unreleased → `ended:false, pendingReason:SUMMARY_TRIGGER_MANUAL`; release for a stale stateKey stays held; released → ended |
| T8 | AC-8 | unit | governed settle test at the site L2 pins first (named in L2's report) | expiry → IDLE + TRANSCRIPT_READY, never FAILED, no draft persisted |
| T9 | OD-4 | unit | `apps/api/src/modules/consultation/__tests__/summary-async-not-stopped.task1101.test.ts` | manual + OPEN/RECORDING/PAUSED → 409 `CONSULTATION_NOT_STOPPED`, `runIdempotent` and `applyChoice` never called; manual + STOPPED passes; auto + OPEN passes (unchanged) |
| T10 | AC-9 | unit | `packages/types` + `packages/vox-node/src/__tests__/transcript-ready.task1101.test.ts` | helper semantics + types/vox-node parity |
| T11 | AC-10 | unit | `packages/agentic-sdk-v2/src/hooks/__tests__/useConsultation.summaryTrigger.test.ts`; vox-node handle getters test | `canGenerateSummary` truth table; `summaryTrigger` / `transcriptReady` getters |
| T11a | AC-11 | unit | `consultation/note-generation/__tests__/note-generation.manual-request.task1101.test.ts` | explicit request in manual mode stamps `trigger:'MANUAL_REQUEST'`; seam trigger stays `SUMMARY_REGENERATE` |
| AZ1 | AC-12 | unit | `apps/api/src/modules/settings-catalog/__tests__/settings-summary-trigger.controller.task1101.test.ts` | route metadata is exactly the `AuthorizeAny` set above; DTO has no `key`/`scope`; write is called with the constant key and `scope:'tenant'`; `assertMayManageTenantTier` runs before the write |
| AZ2 | AC-12 | unit | `apps/api/src/modules/department/__tests__/department-summary-trigger.controller.task1101.test.ts` | handler metadata `AuthorizeAny` overrides the class gate for this route only; `PATCH :id` and `:id/prompt-config` still read `manage:Department` (pins no widening); `@RequiresIfMatch` present |
| AZ3 | AC-12, AC-2 | unit | `department/__tests__/department-summary-trigger.service.task1101.test.ts` | update data contains only `summaryTrigger` (+ version CAS); foreign id → 404; department-limited caller outside scope → 403 `DEPARTMENT_ADMIN_SCOPE`; `ResourceUpdated` emitted |
| T12 | AC-4..6, AC-13, OD-4 | e2e | `apps/api/tests/e2e/task-1101-summary-trigger.spec.ts` | **no setting written** (default manual): open/start/stop → TRANSCRIPT_READY, no job; `summary/async` while RECORDING → 409; after stop (tenant-admin JWT, service account with `clinicianUserId`) → NOTE_READY; encounter-2 stop → no re-finalise; a spec-owned department set AUTO_ON_STOP → note on stop |
| T13 | AC-2, AC-12 | e2e | `apps/api/tests/e2e/department-summary-trigger-cross-tenant.spec.ts` | PATCH `:id/summary-trigger` on another tenant's department → 404; If-Match missing → 428, drift → 412; tenant PUT cannot reach another tenant |
| T13a | AC-12 | e2e | `apps/api/tests/e2e/task-1101-summary-trigger-authz.spec.ts` | agent author (tenant role with only `manage:Agent`, created in `beforeAll`), workflow author (`manage:WorkflowDefinition` only): narrow routes 200; `PUT registry/consultation.summaryTrigger` 403; `PUT registry/<another key>` 403; `PATCH admin/departments/:id` (`name`) 403; `:id/prompt-config` 403; body with `scope:'system'` or `key` → 400. DEPARTMENT_ADMIN of D1 (`task-1102.helper.ts` grant): D1 200, D2 403 `DEPARTMENT_ADMIN_SCOPE`, tenant PUT 403. Plain doctor: 403 on all. If tenant admins cannot author a narrow policy through the RBAC routes, the agent/workflow legs run at AZ1/AZ2 level and this leg is reported NOT RUN with the reason |
| T14 | AC-12 | e2e | existing `task-776-route-authz-matrix.spec.ts`, `task-776-credential-classes.spec.ts` | green after manifest regen; the matrix walks the two new routes from the manifest |
| T15 | AC-7 | regression | see Test-impact map | auto-mode suites unchanged in assertions once the resolver stub returns `auto_on_stop` |

### Test-impact map
Found by grepping `autoSummaryEnabled`, `onEncounterStopped`, `onTranscriptionCreated`, `markGovernedFirstSummarizing`, `readLiveHandoff`, `recording/stop`, `summary/async`, `waitForLatestSummary`, `NOTE_READY` and the constructors gaining a dependency. Rule for every unit row: inject the shared stub `consultation/summary-trigger/__tests__/summary-trigger.test-stub.ts` (`summaryTriggerStub('auto_on_stop')`); assertions stay as they are. "Twin" means: add one `manual` case beside the pinned stop path.

| File | Why it changes | Change | Lane |
|---|---|---|---|
| `packages/applications/src/services/consultation/events/__tests__/consultation-event.handler.test.ts` | handler gains resolver | stub + twin | L2 |
| `.../events/__tests__/consultation-event.handler.{resume.task1001,governed-resume.task1022,full-transcript.task1092,dna-chain.task1102}.test.ts` | same constructor | stub | L2 |
| `.../workflow-dispatch/__tests__/encounter-refinalize.task1045.test.ts`, `encounter-refinalize.governed-first-summarizing.task1045.test.ts` | stop path + SUMMARIZING | stub + twin | L2 |
| `.../workflow-dispatch/__tests__/encounter-refinalize.{late-final.task1092,pending-final.task1045,final-before-stop.task1066,regenerate-review.task1074,pending-request.bug412}.test.ts`, `refinalize-handover.task1045.test.ts` | same constructor | stub | L2 |
| `.../workflow-dispatch/__tests__/encounter-refinalize.{dna-chain-wiring.task1102,safety-check-retry.task1092}.test.ts`, `refinalize-start-context.dna-chain.task1102.test.ts` | verify: stub only if they construct `EncounterRefinalizeService` | stub or none | L2 |
| `.../lifecycle/__tests__/consultation-lifecycle.service.task1045.test.ts` | stop restore reason | stub + twin | L2 |
| `.../transcript-record/__tests__/transcript-record.service.task1045.test.ts`, `transcript-record.session-encounter.task1092.test.ts` | `completePendingStop` reason | stub (verify) | L2 |
| `.../live-documentation/__tests__/live-documentation.live-handoff.task932.test.ts` | handoff gate | stub + twin | L2 |
| `.../live-documentation/__tests__/live-documentation.{stop-lifecycle.task1003,handoff-stale-record.task1022}.test.ts`, `live-documentation.handoff-*.test.ts` (8 files) | same constructor | stub | L2 |
| `.../consultation/consultation/__tests__/consultation.service.open-episode.task1045.test.ts`, `consultation.service.open-encounter.task1020.test.ts` (and other `ConsultationService` constructors in that dir) | `createEpisode` resolves | stub | L2 |
| `.../department/__tests__/department.service.test.ts`, `department-prompt-config.service.test.ts`, `department.dto.mapper.test.ts` | new guard dependency, response field | stub guard; mapper expects `summaryTrigger` | L1 |
| `apps/api/src/modules/consultation/__tests__/consultation.controller.test.ts`, `consultation.controller.document-template.task1102.test.ts`, `consultation.controller.svc-plane.task1045.test.ts`, `consultation-job-starts.initiator.task1045.test.ts`, `consultation-job-starts.idempotency.task1038.test.ts`, `consultation-summary-regenerate.task1074.test.ts` | controller gains `SummaryTriggerService` | stub whose `assertRequestable` passes | L3 |
| `apps/api/src/modules/department/__tests__/department.controller.test.ts` | new route on the class | none expected; verify | L3 |
| `apps/api/tests/helpers/test-app-module.ts` | defaults-only `IAppSettingsService` stub → resolves `manual` | none: no consumer reaches open/stop/summary-async (grepped); add the provider for the new service if the module graph needs it | L3 |
| e2e `task-932-finalize.spec.ts:219-232` | expects a note after stop | open in a spec-owned department set `AUTO_ON_STOP` in `beforeAll` (helper `e2e/helpers/summary-trigger.helper.ts`) | L3 |
| e2e `task-939-note-accumulation-replay.spec.ts:196-201` | waits for the live-summary plane `closed:true` after stop; verify whether finalize must run | same helper if the plane needs the finalize | L3 |
| e2e `task-779-core-business.spec.ts:274-292` | `summary/async` on an OPEN consultation → would be 409 | open in the auto department (keeps its fail-closed contract) | L3 |
| e2e `task-1102-personalization.spec.ts:915-929` (§9) | `summary/async` on an OPEN consultation expects 400; 409 now runs first | open in the auto department | L3 |
| e2e `consultation-lifecycle-task1045.spec.ts:294-305` (case 8c) | `summary/async` on a just-opened row → 409 → the `test.skip` would hide it | add the OD-4 assertion (manual OPEN → 409 `CONSULTATION_NOT_STOPPED`), then run the svc-plane leg on an auto-department row | L3 |
| e2e unaffected (verified): `consultation-state-machine` (note via internal draft write), `task-709-note-occ`, `task-933-service-account-consultation`, `harness-gate`, `streaming-resume-after-drop`, `task-704-generator-seam` (seed row is CLOSED_COMPLETE, not capture-live), `task-708-apikey-scope-contract` (zero-uuid → 404 first), `task-1102-personalization-cross-tenant` (404 first), `consultation-job-cross-tenant` (pre-summary) | — | run at stage ③ | — |
| integration, contracts, cross-tenant suites other than T13, admin-console tests | no reference to the changed symbols | none | — |

**Why a department fixture, not a tenant flip:** e2e runs `fullyParallel` locally, so a tenant-wide `auto_on_stop` written in one spec's `beforeAll` would race T12, which relies on the default. A department created by the spec and set `AUTO_ON_STOP` changes nothing for other specs (department beats tenant).

### Agent execution plan
Worktrees `../hope-v2-task-1101-<lane>` on branches `task-1101/<lane>`, each branched from `dev-2.3` at the merge point it depends on. Lanes run gate ② only (related tests + typecheck + lint of touched packages) and paste output; gate ③ is the orchestrator's, once. No lane runs `pnpm install`, `db:*`, `test:db:reset`, Docker, artifact regen or merges.

| Lane | Agent type | Tier / effort | Worktree / branch | Starts after | Files OWNED | Must NOT touch | Gate ② |
|---|---|---|---|---|---|---|---|
| L1 department + seed | hope-lane | sonnet / medium | `../hope-v2-task-1101-l1` / `task-1101/l1` | orchestrator migration committed | `packages/database/src/prisma/db_main/{enums.prisma,department.prisma}` (schema text only), `seed/11e-consultation-summary-trigger-setting.ts`, `seed/index.ts` (one import + one call), `seed/__tests__/consultation-summary-trigger-seed.task1101.test.ts`; `packages/domains/**` Department entity/factory/mapper/model + enum; `packages/applications/src/services/department/**` (service `updateSummaryTrigger`, interface, module, mapper, new request DTO, response) + its `__tests__` | `migrations/**`, `pnpm gen:mapper`, every consultation service, `apps/**` | `pnpm --filter @arcaai/domains build && pnpm --filter @arcaai/domains test`; `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`; `pnpm --filter @arcaai/applications typecheck lint`; `gen:model:check gen:entity:check gen:factory:check` |
| L2 core behaviour | hope-lane-deep | opus / high | `../hope-v2-task-1101-l2` / `task-1101/l2` | L1 merged | `settings-registry/descriptors/consultation-summary-trigger.descriptors.ts`, `settings-registry/registry.ts`; `consultation/summary-trigger/**`; `consultation/consultation/consultation.service.ts` (**`createEpisode` only** + constructor); `consultation/consultation/consultation.dto.mapper.ts` (**`summaryTrigger` field only**), `dto/consultation.response.ts` (one field); `lifecycle/consultation-lifecycle.service.ts`; `transcript-record/transcript-record.service.ts`; `events/consultation-event.handler.ts`; `workflow-dispatch/encounter-refinalize.service.ts`; `live-documentation/live-documentation.service.ts`; `note-generation/note-generation.service.ts`; the governed-settle site; every applications unit row of the Test-impact map | `apps/harness/**`, `apps/api/**`, SDKs, `department/**`, list/history/version functions of `consultation.service.ts` (TASK-1103) | `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`; `pnpm --filter @arcaai/applications typecheck lint` |
| L3 API + e2e | hope-lane | sonnet / medium | `../hope-v2-task-1101-l3` / `task-1101/l3` | L2 merged (TASK-1103's controller edits merged first if ready) | `apps/api/src/modules/consultation/consultation.controller.ts` (**`generateSummaryAsync`, constructor, one `@ApiResponse(409)`**); `apps/api/src/modules/department/department.controller.ts` (new `updateSummaryTrigger` route); `apps/api/src/modules/settings-catalog/{settings-summary-trigger.controller.ts,dto/summary-trigger-setting.dto.ts,settings-catalog.module.ts}`; api `__tests__` rows of the map + AZ1/AZ2/T9; `apps/api/tests/e2e/{task-1101-summary-trigger,task-1101-summary-trigger-authz,department-summary-trigger-cross-tenant}.spec.ts`, `e2e/helpers/summary-trigger.helper.ts`, and the e2e rows of the map | the five generated artifacts (orchestrator), services, every other controller method | `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`; `pnpm api:build`; `pnpm --filter @arcaai/api typecheck lint`; e2e authored but not run (stage ③) |
| L4 SDK/types | hope-lane | sonnet / medium | `../hope-v2-task-1101-l4` / `task-1101/l4` | frozen contract (parallel with L2/L3) | `packages/types/src/consultation-lifecycle.ts`; `packages/vox-node/src/types/consultation-lifecycle.ts`, `src/resources/consultation-handle.ts`, its tests; `packages/agentic-sdk-v2/src/hooks/useConsultation.ts` + test; `.changeset/task-1101-summary-trigger.md` | `packages/vox-node/src/resources/admin/**` (generated), `resources/consultations.ts` (TASK-1103) | `pnpm --filter @arcaai/vox-node build test typecheck`; `pnpm --filter @arcaai/vox build test lint typecheck` |
| L5 console | hope-lane | sonnet / low | `../hope-v2-task-1101-l5` / `task-1101/l5` | L3 merged + artifacts regenerated | `apps/admin-console/src/features/departments/**` | `packages/ui`, other features | `pnpm --filter @arcaai/admin-console build lint test` |
| R1 correctness | hope-reviewer | opus / high | none | merged wave | lens: exactly-once / races (stop vs request, late final, expiry, resume), default flip on in-flight visits | — | findings with failure scenario |
| R2 security/tenancy | hope-reviewer | opus / high | none | merged wave | lens: AC-12 narrowing (no other setting, no other Department field, no SYSTEM row), dept-admin scope, cross-tenant 404, credential classes, OCC | — | findings |
| R3 contract/SDK | hope-reviewer | sonnet / medium | none | merged wave | lens: wire vocabulary, parity, artifacts, changeset, legacy projection | — | findings |

**Shared-file serialisation with wave-1 siblings.** TASK-1101 touches `consultation.controller.ts` only in `generateSummaryAsync` + constructor, `consultation.service.ts` only in `createEpisode` + constructor, and `consultation.dto.mapper.ts` only to add `summaryTrigger`; TASK-1103 edits the list/history/version functions and the mapper's `visitType` (:50-55). Same files, disjoint functions: the orchestrator merges one ticket's lane first and rebases the other's worktree before its lane starts. Both tickets bump the SDK family minor in separate changeset files; the five artifacts are regenerated once after both merge. No overlap with TASK-1104 is known.

Tier rationale (rule 14 §1): L1, L3, L4, L5 are mechanical edits against the frozen contract (sonnet). L2 holds every runtime decision (lane exclusivity, claim/supersede interplay, release semantics), so opus high. R2 is opus high because AC-12 is a deliberate authz widening and its verdict decides mergeability. The orchestrator owns the migration (shadow DB), `pnpm install` per worktree, `db:push`, merges into `dev-2.3`, and the artifact regen.

### Instructions for implementers
1. Rules to read: L1 reads 02 and 03; L2 reads 04 and 06 (for the do-not-touch harness reasoning); L3 reads 05; L4 reads 08; L5 reads 07, 10, 11 and 13. Everyone reads 00, 01 and 14.
2. **Never run `pnpm gen:mapper`.** Hand-edit `DepartmentEntityMapper` and keep `FIELDS_NOT_WRITABLE=['version']`. Department already emits sys-events, so ResourceType needs no new value. Verify with `resourceType.enum-parity.test.ts`.
3. Migration: follow the shadow-DB recipe in rule 02, with name `task_1101_department_summary_trigger`. Never stage an unapplied folder under `migrations/`. The orchestrator runs it.
4. Registering the descriptor (plus the SYSTEM seed row) is the only step needed to govern the key. Do not add an allow-list or an env var, and do not hardcode a default anywhere except the descriptor `default` and the seed row value.
5. Resolution is department → tenant → SYSTEM. It never reads the Global tenant `50000000-…` and never treats a customer tenant as a fallback. Cache keys, if any, include `tenantId`.
6. `processingReason` changes go through the existing compare-and-set `setProcessing` (`onlyIfProcessing`). Never write it unconditionally, or a note that landed during the wait is overwritten.
7. Do **not** edit `apps/harness/**`. OD-3a is gateway-only. If OD-3c is chosen, the lane must add `workflow.patched("task-1101-manual-handoff")`, extend `test_replay_compat.py`, and the deploy must drain the harness (rule 06).
8. API artifacts, all five regenerated together by the orchestrator: `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin` (the department DTO changes the admin area).
9. Machine callers: a service account opens with `clinicianUserId` (TASK-933). `summary/async` already sets `userId = owned.doctorId` for machine callers (`consultation.controller.ts:2505`). Keep that.
10. 404-over-403: the department sub-route on a foreign id returns 404 (row lookup before `assertMayManageDepartment`). The settings write lane's SYSTEM-tier 403 stays as it is.

### Best practices / references
- Descriptor exemplar: `.../settings-registry/descriptors/consultation-lifecycle.descriptors.ts`. Cascade primitive: `settings-registry/scope-cascade.ts`.
- OCC + sub-route exemplar: `apps/api/src/modules/department/department.controller.ts#updatePromptConfig`. Narrow settings controller exemplar: `settings-catalog/settings-note-parallel.controller.ts`. Row-scoped dept-admin check exemplar: `workflow-assignment.service.ts` (`assertMayManageDepartment`).
- Hold-with-declared-reason precedent: `LIVE_HANDOFF_PENDING_NOTE_PLAN` (`live-documentation.service.ts:1546`).
- Claim and supersede exactly-once: the class doc above `encounter-refinalize.service.ts:123`.

### Verification criteria
Stage ③, run once by the orchestrator after the final merge. Prerequisites: `pnpm setup:test`, `pnpm test:up:api` (harness worker up for the note-producing legs).
| Gate | Command | Green means |
|---|---|---|
| Affected packages | `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]` | T1–T11a, AZ1–AZ3 and every Test-impact unit row pass; lint zero errors |
| DB schema | migration authored per `02-database-prisma.md` (drift diff empty); `pnpm gen:model:check && pnpm gen:entity:check && pnpm gen:factory:check` | no drift; seed T1s passes |
| API artifacts | `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`, then `pnpm api:openapi:check && pnpm api:portal:check && pnpm --filter @arcaai/vox-node gen:admin:check` | regenerated and committed; checks show no diff; 409 + two new routes documented |
| E2E (new) | `RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1101 department-summary-trigger` | T12, T13, T13a pass (or T13a's agent leg NOT RUN with reason) |
| E2E (impacted) | `RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-932-finalize task-939-note-accumulation-replay task-779-core-business task-1102-personalization consultation-lifecycle-task1045` | pass with the department fixture; case 8c shows the 409 |
| E2E (regression + authz) | `RESET_DB=false npx dotenv -e .env.test -- npx playwright test consultation-state-machine task-709-note-occ task-933-service-account-consultation harness-gate streaming-resume-after-drop task-704-generator-seam task-708-apikey-scope-contract task-1102-personalization-cross-tenant consultation-job-cross-tenant task-776-route-authz-matrix task-776-credential-classes` | unchanged results |
| Console (UI) | `pnpm --filter @arcaai/admin-console build lint test`; runtime check per `13-nextjs-apps.md` | axe 0 violations on the department form; both themes |
| Harness untouched | `git diff --stat <wave-1 base sha>..dev-2.3 -- apps/harness` (base sha recorded by the orchestrator before the first merge) | empty (OD-3a) |

### Rollout & compatibility
- OD-1 (owner): the default is `manual` and every tenant flips at deploy. Tenants that want today's behaviour (or departments) must write `auto_on_stop` after deploy via `PUT admin/settings/summary-trigger` or the department sub-route; no rows are written for them.
- Consultations opened before deploy have no stamp and resolve live, so they too become `manual` (see Risks R-7).
- SDK: a changeset `minor` for the fixed group (additive fields and helper), published locally per `docs/operations/vox-sdk-release/`.
- ALaaS: read `consultation.summaryTrigger.mode` from `open`; enable Generate on `canGenerateSummary`; call `handle.generateSummary({ wait:true })` or watch `jobs.subscribe`. Treat `isTranscriptReadyForNote` as the "Generate" call-to-action state, and expect 409 `CONSULTATION_NOT_STOPPED` before Stop.
- US-25 follow-up: its EOD job selects the TRANSCRIPT_READY predicate and calls the same explicit path with a new trigger value.

### Risks
| ID | Risk | Mitigation |
|---|---|---|
| R-1 | The handoff hold leaves a governed run parked for up to 2 h per manual visit (Temporal history and timers) | The poll is cheap (15 s activity). AC-8 expiry → supersede on request. Capacity is checked with TASK-1098 load numbers. |
| R-2 | Release-versus-stateKey race: a late final folds new speech after the release | The release names `stateKey`. A newer transcript state is still held (T7), and the claim path re-finalises once. |
| R-3 | The expiry settle site is not yet pinned (the degrade may currently mark FAILED) | Wave 0 L0 confirms it before L2 starts. T8 is RED-first. |
| R-4 | A department value changed mid-visit is ignored | This is intended (stamped at open) and documented in the descriptor `description`. |
| R-5 | The ALaaS expectation "no tokens until click" also covers the live lane | Out of scope. State it in the ALaaS integration note, and point to the `consultation.realtime.*` settings and graph realtime nodes. |
| R-6 | OD-4a introduces a mode-dependent 409, now on by default | Documented in OpenAPI; SDK error type mapped; impacted e2e listed in the Test-impact map. |
| R-7 | Default flip hits in-flight visits: an unstamped consultation RECORDING at deploy stops into manual and gets no note | Announce the deploy; ALaaS/console show Generate on TRANSCRIPT_READY; US-25 fallback later. Owner question OQ-1. |
| R-8 | **Tenancy/authz:** AC-12 lets `manage:Agent` / `manage:WorkflowDefinition` holders write a tenant setting and a Department column | Dedicated routes with a constant key, pinned tenant scope, single-column DTO under `forbidNonWhitelisted`; generic routes keep their gates; dept-admin row check in the service; AZ1–AZ3 + T13/T13a pin each edge; R2 reviews at opus high. |

## Owner Decisions (approved 2026-10-31, owner Tap Huynh, in chat with Claude)
- OD-1: **CHANGED from the recommendation.** The SYSTEM default is `manual`, and ALL existing tenants flip to manual too (no auto_on_stop rows are written for them). Tenant admins, department admins and users with agent/workflow write permission may set `auto_on_stop`. Test impact: every e2e/integration fixture that expects a note on stop must set its tenant to `auto_on_stop` explicitly.
- OD-2: **(a)** nullable `Department.summaryTrigger` column. The write path must also admit agent/workflow authors (see OD-1).
- OD-3: **(a)** hold at the gateway, with supersede after the 2 h ceiling.
- OD-4: **(a)** 409 `CONSULTATION_NOT_STOPPED` in manual mode only. With OD-1 this is now the default behaviour.
- OD-5: **(a)** `DRAINING` for legacy clients.

### Open questions for the owner (Phase B gate)
- **OQ-1** In-flight visits at deploy: unstamped rows resolve live and so become `manual` (R-7). Accept, or treat unstamped rows as `auto_on_stop` (a legacy rule, not a second default)?
- **OQ-2** A user who is both a DEPARTMENT_ADMIN (limited) and an agent/workflow author: the plan applies the department-admin scope (`assertMayManageDepartment`, `assertMayManageTenantTier`), so that user cannot write the tenant row or other departments. Accept, or let `manage:Agent`/`manage:WorkflowDefinition` lift the department limit for this one setting?
- **OQ-3** Agent/workflow authors have no console surface for the tenant value (the registry catalog is `GlobalSetting`-gated). API-only in this ticket, or add a small control (extra L5 scope)?


### Phase B answers (owner, 2026-11-01)
- PB-1 (deploy-time visits with no recorded mode): no special handling. There is no production data yet, so an unstamped consultation simply resolves through the cascade (manual by default). No grandfathering.
- PB-2: update the e2e specs that call `summary/async` on OPEN consultations (task-779, task-1102 §9, lifecycle-1045 case 8c) so they stop first.
- PB-3: a department admin who is also an agent/workflow author stays limited to their own departments.
- PB-4: authors set the tenant value through the API only. No console screen in this ticket.

## Implementation Summary
W1 implemented: SummaryTriggerMode column + SYSTEM `manual` seed; resolver department → tenant → SYSTEM with the stamp at open; manual stop paths, governed handoff hold/release, the pending-request path during FINALIZING, the expiry settle; 409 CONSULTATION_NOT_STOPPED; narrow-writer routes (AC-12); TRANSCRIPT_READY in types + both SDKs; console department field. Console runtime check done 2026-11-01 on the test stack (localhost:5179 → API 8968): the field renders in light and dark themes; choosing 'Automatic on stop' and saving sent `PATCH admin/departments/:id/summary-trigger → 200`, and restoring 'Inherit from tenant' sent a second PATCH → 200 (no 412, so the version is refreshed); keyboard selection works; vitest-axe on the field: 0 violations. Note: a CDN-loaded axe in the live page was not run (blocked); the component axe is the evidence.

**Gate ③ evidence (2026-11-01, dev-2.3 @ c170ce86e):**
- Unit: applications 22,349 passed | 4 skipped; api 5,646 passed | 5 skipped; vox 3,588; vox-node 935; types 284. `vitest related` over the last mapper fix: 1,341 files / 16,908 tests passed.
- Typecheck green (api, applications, types, vox-node, vox, admin-console). Generator checks `gen:model|entity|factory:check` 0 errors. Artifacts regenerated; `api:openapi:check`, `api:portal:check`, `vox-node gen:admin:check` green.
- Integration: `notification-inbox.integration.test.ts` 3/3 passed (real Vault-backed SecretsService).
- e2e (live test gateway 8968, `RESET_DB=false`, after a `RUN_SEED=all` reset): **275 passed, 1 failed, 17 skipped**. The failure is `task-933-service-account-consultation` "recording/start must record the governing run": an environment gap already recorded in TASK-1112 before this work (no Temporal harness worker locally). With the harness down, `task-779-core-business` passes 8/8; with the harness up but no worker, its summary test gets a 502 (environment-dependent).
- Boot audits (service-account surface, API-key exemptions) passed: the test gateway booted with the new routes.
- Reviews: correctness and security/tenancy/PHI found no blockers. Two majors and five minors were fixed TDD (see Change History).
- NOT RUN: harness pytest (no harness change); full-stack e2e with the Temporal worker and STT weights.

## Change History
- 2026-10-26: Drafted from ALaaS coverage assessment G-02 (planning only, no code). Code verified on `dev-2.3`. Backlog evidence corrected: per-stop re-finalisation is in `EncounterRefinalizeService`, not `consultation-event.handler.ts:200-220`. The settings registry has no department scope.
- 2026-10-31 — Owner ruled on all ODs (see Owner Decisions). Owner approved the five-ticket program plan: Phase A re-verification, Phase B detailed plans with a second approval gate, waves 1104+1103+1101 → 1100 → 1105, merges into `dev-2.3`, pushes to `origin`. Implementation not yet approved.
- 2026-10-31 — Phase B plan refresh: folded in the owner rulings (SYSTEM default `manual` seeded as a SYSTEM registry row, all tenants flip; OD-4 409 is default; widened writers via two narrow routes, AC-12/AC-13 added); re-verified every citation at HEAD; added the Test-impact map, the authz narrowing tests (AZ1–AZ3, T13a), per-lane file ownership with `task-1101/<lane>` branches and wave-1 serialisation notes, and stage-③ e2e filters. Status stays Pending (awaiting the Phase B approval gate).
- 2026-11-01 — Owner approved the Phase B plan and the W0–W5 wave order (`~/agent-hub/work/hope-v2/plans/alaas-gap-program-1100-1115.md`). Implementation approved.
- 2026-11-01 — W1 L1 (`da6b7eadd`) + L2 (`e478a0382`) merged. Deviations accepted by the orchestrator: (1) consumers take the resolver as an optional last constructor argument and default to auto_on_stop when absent; a wiring test pins that all 7 consumer modules import `SummaryTriggerModule` (reviewer focus). (2) AC-11 trigger is stored on the RAW_SUMMARY ContextItem `metaData.generationTrigger = 'MANUAL_REQUEST'`, because SummaryMeta has no field for it and a schema change was out of scope; this satisfies 'summary metadata'. (3) A manual-mode batch upload also starts no note (pinned by a test).
- 2026-11-01 — W1 review fixes merged (`task-1101/w1-fix` @ 41ea6f234): (1) MAJOR: a request during FINALIZING_TRANSCRIPT is now recorded as the BUG-412 pending note request and released on the state the late final writes; `heldForRequest` is IDLE only; the held-expired branch of `failGovernedRun` settles SUMMARIZING back to IDLE + TRANSCRIPT_READY. (2) Sandbox consultations are stamped `auto_on_stop` (source code-default) at creation. (3) `recordManualRequest` now runs before start/release; its versioned write still bumps the consultation version (documented). Console L5 (`4ca62fa02`) merged: department form 'Note generation trigger' field.
- 2026-11-01 — Owner confirmed closure. Status: Completed; README moved to docs/archive/.
