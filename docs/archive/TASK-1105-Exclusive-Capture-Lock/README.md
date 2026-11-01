# TASK-1105 — Exclusive capture lock (opt-in) and "stop is final" (opt-in)

**Status:** Completed · **Type:** feature · **Branch:** dev-2.3 · **Source:** ALaaS coverage gap G-06 (+ G-09) (2026-10-26) · **Stories:** US-14 (AC1–AC3), US-10-AC3

## Summary
- Problem: a second tab or device that posts `consultations/:id/start` with its own STT session silently takes the capture (last writer wins); ALaaS US-14 needs a refusal, and US-10-AC3 needs "stop is final".
- Decided (2026-10-31): Redis lease with a derived-check fallback; `consultation.capture.exclusive` (tenant, default off); refuse `start` only; a start without `sessionId` is refused unless the caller is the holder's principal; `takeover: true` by any caller passing `verifyConsultationOwnership`, audited; `consultation.capture.stopIsFinal` (tenant, default off), AC-13..15 in scope.
- Plan: the lease lives in a new `ConsultationCaptureLockService` with owner-checked (compare-and-set Lua) claim, renew and release; the WS gateway renews and releases; the start guard sits before `appendStagedEncounter`; takeover reuses `STT_SESSION_SUPERSEDED_EVENT`.
- Order: TASK-1105 is wave 3, after TASK-1100 (capture groups) is merged; lanes rebase on that tree. Nothing is deployed behind a flag that is on.
- Next step: second approval gate on this plan, then L0 freezes the contract. Status stays Pending.

## Requirement Analysis

### Problem (ALaaS PRD, `ALaaSDocs/docs/technical/04-consultation-lifecycle.md` §Concurrent tabs; `rtm.csv` rows US-14-AC1..3, US-10-AC3)
| AC | PRD text (paraphrased) | Coverage today (`hope-coverage-assessment/03-…md:20,38-40`) |
|---|---|---|
| US-14-AC1 | A secondary tab detects the primary's active recording within 200 ms | PARTIAL: status + SSE exist, but there is no lock and nothing is measured |
| US-14-AC2 | The secondary tab disables Start and shows "Consultation recording active in another window." | CLIENT (needs the server signal from AC1) |
| US-14-AC3 | Finalizing or closing the primary releases the lock | PARTIAL: release is only implicit, through the status change |
| US-10-AC3 | Stop permanently finalizes capture, so the stream cannot be re-opened by accident | PARTIAL/CONFLICT C-02: STOPPED → RECORDING is legal |

Consumers: the ALaaS server through `@arcaai/vox-node` (`hope.consultations.*` handle, service account plus `clinicianUserId`), the ALaaS browser UI through `@arcaai/vox` `useConsultation()`, and the admin console Playground consultation screen (read-only use of `captureHeld`). Same-browser detection within 200 ms stays the client's job (BroadcastChannel, `core/SimpleCrossTabSync.ts`). HOPE supplies the cross-device, cross-pod truth.

### Acceptance criteria
**Set A: exclusive capture (setting `consultation.capture.exclusive`, default off)**
- AC-1 With the setting **off**, every current behaviour is unchanged, byte for byte: supersede, idempotent start, events and response shapes. Existing lifecycle tests pass unmodified.
- AC-2 With it **on**, `start { sessionId: B }` while a *different* session A holds a live lease → **409** `{ code: "CONSULTATION_CAPTURE_HELD", holder: {...} }`. Nothing is written: no status change, no encounter staged or begun, no consent row, no supersede event, no live-documentation re-bind. Session B stays open, and the client closes it.
- AC-3 `holder` carries only `{ heldSince, leaseExpiresAt, credentialClass: "user"|"service_account"|"api_key", heldByCaller: boolean, status }`. It never carries a session id, user id, name, device or any PHI.
- AC-4 `start { sessionId: B, takeover: true }`, from any caller who passes `verifyConsultationOwnership` (OD-5), claims the lease for B. The old session A is finalized through the existing `STT_SESSION_SUPERSEDED_EVENT` path (flush and upload; nothing is lost), and its socket closes with **4409** and a new reason `CAPTURE_TAKEN_OVER`. One lifecycle event `capture_taken_over` is published (state-only), and a sys-event audit row names the actor.
- AC-5 `start { sessionId: A }` by the current holder (a resume, a reconnect, or an idempotent repeat) is never refused.
- AC-6 A start with **no** `sessionId` while another session holds the lease → 409 `CONSULTATION_CAPTURE_HELD`, **unless** the caller is the holder's principal (OD-4), in which case it resumes the holder's session (`heldByCaller: true`). With no holder it behaves as today.
- AC-7 Lease expiry: if the holder stops renewing (tab crash, pod loss), the lease lapses within `consultation.capture.leaseSeconds` (default 45 s, which is ≥ 3× the 15 s resume grace). The next `start` claims it without `takeover`. If the lease is present but the holder's session is reported not `active` by apps/stt, the lease counts as stale and is claimed the same way (compare-and-swap).
- AC-8 Release: `stop`, `close`, `approve`, a supersede/takeover of the holder, and the WS finalize of the holder session (grace expiry or client close) delete the lease (compare-and-delete on the holder id). They publish `capture_released` only when no `stopped`/`closed`/`approved` frame already says so.
- AC-9 `LifecycleEvent` frames and `CaptureState` carry `captureHeld: boolean` (only while exclusive mode is on; otherwise the field is absent). `GET consultations/:id` exposes `capture: { held, heldSince, leaseExpiresAt, heldByCaller }`, so a tab that opens late can render AC2 without waiting for a frame.
- AC-10 If Redis is unavailable, the guard falls back to the durable check: refuse if a *verified-active* bound STREAMING session other than the caller's exists (`verifiedActiveSessions`). It never answers 500 and never silently allows a known-live competitor.
- AC-11 Cross-tenant: a start on another tenant's consultation is still **404**, and `holder` is never computed for it. All four credential classes behave as today plus the new 409. A service account that holds the lease for clinician X and a JWT of clinician X are *different holders* (`heldByCaller` compares the credential principal).
- AC-12 Two concurrent `start` calls with different sessions on a free consultation (both pods, same ms) → exactly one 200, one 409 (Redis `SET NX` arbitration). This is covered by an integration test.

**Set B: stop is final (setting `consultation.capture.stopIsFinal`, default off)**
- AC-13 With it on, `start` on a STOPPED consultation whose current encounter has ended and **no staged encounter** (`readPendingEncounter` null) → **409** `CONSULTATION_STOP_FINAL`, with a message pointing to `open` (next encounter) or `reopen`.
- AC-14 With it on, `start` from STOPPED **with** a staged encounter (a re-visit `open` happened) is allowed. It begins the new encounter, not the stopped one. `start` from OPEN/PAUSED is unaffected. `reopen` (CLOSED_* → OPEN, If-Match) is unaffected (OD-6).
- AC-15 Set B is independent of Set A. Each combination of the two flags is tested.

### Out of scope
- Gating `pause` / `stop` / `close` by lock holder (OD-3 recommends no gate).
- Client UI (the ALaaS disabled button and message, BroadcastChannel). The admin console only shows a read-only "Capture held elsewhere" badge, if anything (optional, Lane 4).
- Multi-session binding per consultation for dual-mic (G-01 = TASK-1100, merged first, OD-7 of that ticket). TASK-1100 makes a consultation's live bindings a capture group; this ticket's lease therefore holds a *group*: see "Design deltas" (the value carries `captureGroupId`, and a start naming a session of the SAME group is not a competitor).
- Measuring the 200 ms client detection. HOPE measures SSE frame latency only.

### Owner decisions required (original options; SUPERSEDED by "Owner Decisions" below, which override every recommendation here)
| OD | Question | Options | Recommendation |
|---|---|---|---|
| OD-1 | Lock store | A. Derived only: no store, check verified-active bound sessions (race window at start). B. **Redis lease** `consultation:capture:{id}` = holder, TTL, renewed by the WS gateway. C. DB columns `captureHolderSessionId`, `captureLeaseUntil` on `Consultation` (migration, a hot row written every renewal, OCC noise) | **B**, with A as the Redis-down fallback (AC-10). Redis is non-persistent (PHI posture), so a flush only drops leases. The fallback still refuses a known-live competitor. |
| OD-2 | Setting scope and default | `consultation.capture.exclusive`: boolean, `maxScope: 'department'` or `'tenant'`, default `false` | **tenant**, default **false** (opt-in; no behaviour change for existing tenants). Settles C-11 "G-06 later". |
| OD-3 | Do pause/stop from a non-holder get refused? | Gate all capture commands, or only `start` | **Only `start`.** A forgotten tab must still be stoppable from another device, and US-14 only names Start. |
| OD-4 | A start without `sessionId` on a held consultation | Allow (it resumes the holder's session) or 409 | **409** unless the caller is the holder's principal. This prevents tab 2 from resuming tab 1's paused capture. |
| OD-5 | Who may `takeover` | Any caller with session write, or the same principal / admin only | **Any caller who passes `verifyConsultationOwnership`.** Takeover is explicit and audited. A clinician who moves rooms must be able to recover. |
| OD-6 | "Stop is final" (C-02): HOPE flag or client-only | A. ALaaS just hides Start after Stop. B. **HOPE flag `consultation.capture.stopIsFinal`** (tenant, default false). `reopen` stays the deliberate escape hatch. | **B**, the cheap guard (Set B). If the owner picks A, drop AC-13..15 and Lane 1's Set B items. |

## Current State Evaluation
| Area | Evidence (dev-2.3, read 2026-10-26) | Gap |
|---|---|---|
| `start` guard order | `packages/applications/src/services/consultation/lifecycle/consultation-lifecycle.service.ts:119-168` (re-verified 2026-10-31; line numbers shift once TASK-1101 and TASK-1100 merge): `start()` signature (119), `isRecordable` (121), guardrail hold (129-136), `assertSttSessionLive` (138; method 723-747), `appendStagedEncounter` (141; method 182), transition, `touchActivity` (150), supersede (162-163), `publish('started')` only if the status changed (~165) | No holder check. The insertion point for both A and B is between 138 and 141, *before* any consent or encounter write |
| Last-writer-wins, durable | same file, `supersedeByDurableBinding` (private, `:749`; sole caller `:162-163`; the option is declared in `start()` `:119`) emits `STT_SESSION_SUPERSEDED_EVENT` for older verified-active bindings | Set A must skip this when a lease is held (refuse first) and route takeover through it |
| Last-writer-wins, in-process | `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts` `announceSupersededSttSession` (call `:2472` inside the `start()` re-bind block, method `:6811`) | The re-bind happens in `liveDocumentationService.start` *after* the lifecycle returns (`apps/api/src/modules/consultation/consultation.controller.ts` `beginLiveCapture` `:1491-1510`; the `supersedeByDurableBinding` option is `!liveDocumentationService.isActive(id)`, set at `:1134-1135` and `:1534-1535`: the DURABLE supersede runs only when no in-process live session exists), so a lifecycle 409 already prevents it. A test must pin that |
| Supersede consumer | `apps/api/src/modules/streaming/stt-ws.gateway.ts:2255` `onSttSessionSuperseded` (to ~`:2310`) finalizes (`RECORDING_SUPERSEDED_FINALIZE_REASON`, `:102`) and closes 4409 with `WS_RECORDING_SUPERSEDED_REASON = 'Superseded by a new recording session'` (`:99`, close at `:2276`). `WS_SESSION_SUPERSEDED_REASON = 'Session resumed elsewhere'` (`:96`) is the reconnect-displacement reason (`:1451`), not this path. `WS_CLOSE_CODES.SESSION_SUPERSEDED = 4409` (`:77`) | Correction of the 2026-10-26 text: the loser already gets a "new recording session" reason; a takeover needs its own `CAPTURE_TAKEN_OVER` reason |
| WS session finalize | `stt-ws.gateway.ts:1976` `finalizeSession` (grace timer `:1959`), resume grace 15 s (`:204-210`; `packages/applications/src/services/settings-registry/descriptors/stt-gateway.descriptors.ts:97`) | Release hook point plus the renewal timer owner |
| Routes | `consultation.controller.ts:1112-1136` `POST :id/start` (`@RequiresConsent`, `svc:consultation:session:write`; `start()` `:1133`); deprecated alias `:1519-1535` (`recording/start`) delegates through `ConsultationService.startRecording` → lifecycle (`packages/applications/src/services/consultation/consultation/consultation.service.ts:2598-2604`) | One guard covers both. The alias gets no `takeover` field (deprecated) |
| DTO | `apps/api/src/modules/consultation/dto/lifecycle-command.request.ts:7-15` `StartConsultationRequest { sessionId? }` | Add `takeover?: boolean` |
| Error codes | `.../lifecycle/lifecycle-errors.ts:15-29` | Add `CONSULTATION_CAPTURE_HELD`, `CONSULTATION_STOP_FINAL` |
| Event vocabulary | `packages/types/src/consultation-lifecycle.ts:139-166` (`LIFECYCLE_EVENT_TYPES` `:139-151`, `LifecycleEvent` `:153`, `CaptureState` `:168`); publisher `.../lifecycle/lifecycle-event.publisher.ts:94-138` | No capture-ownership events. A takeover while RECORDING emits **no** lifecycle frame today (`changed=false`) |
| Settings | `.../settings-registry/descriptors/consultation-lifecycle.descriptors.ts:18-20,71-130`; `readSetting` resolves tenant/department/doctor (`consultation-lifecycle.service.ts` `readSetting`) | Add 3 descriptors (the only step needed to govern a key) |
| Stale sweep | `packages/applications/src/services/consultation/timeout-sweep/consultation-timeout-sweep.service.ts:200-228` pauses RECORDING rows whose `lastActivityAt` is older than `consultation.state.recordingStaleMinutes` (30, `consultation-gates.constants.ts:219`; descriptor `consultation-gates.descriptors.ts:228-242`) | Independent of the lease. It must not release the lease (the paused session is still live), and lease expiry must not change status |
| Activity heartbeat | `transcript-record.service.ts:158` `touchActivity` on every segment batch | apps/stt's outbox flushes on finals only (`apps/stt/src/stt/streaming/segment_outbox.py:46`). No periodic empty-batch heartbeat was found, so it is **not** a usable lease renewal source |
| STT liveness | STT session idle reaper 60 s, audio idle 300 s (`apps/stt/src/stt/core/config/settings.py:612-618`) | The natural backstop for a stale lease (AC-7 CAS check) |
| SDKs | vox-node `packages/vox-node/src/resources/consultation-handle.ts` `start()` `:445-487` (creates the session `:476`, posts start via `#startCommand` `:527`, closes the session on error `:481`), `startCapture` `:503-512` (changed since 2026-10-26 by `2f0a1d27c`; re-measure after TASK-1101 and TASK-1100 merge); browser `packages/agentic-sdk-v2/src/hooks/useConsultation.ts` `start` `:326-337` (opens mic `:334` + session **before** posting start `:337`; changed by `9b8f6b507`) | No `takeover` option. Browser must release the mic and session on 409. Neither surfaces `holder` / `captureHeld` |
| Stop finality | `start` from STOPPED continues the encounter (`consultation-lifecycle.service.ts:153-155`); staged next encounter `appendStagedEncounter` `:182`, `open-markers.ts:152` | Set B guard must use "no staged encounter" as the refusal condition |

Backlog check: G-06 evidence (`:162-163`) is accurate. It **understates** three things: supersede also happens in-process in live-documentation (`:6711-6735`), a takeover publishes no lifecycle frame, and the loser's WS reason says "resumed elsewhere". The G-09 "refuse from STOPPED" would wrongly block the staged re-visit encounter unless it is keyed on `readPendingEncounter`. The `recordingStaleMinutes` descriptor text mentions a "capture heartbeat" that apps/stt does not appear to send.

Related tickets: TASK-1045 (seven-value lifecycle, deprecation register), TASK-1094 (staged encounters + per-encounter consent, `docs/implementation/TASK-1094-E2E-Fixes/`), TASK-1072 (guardrail-hold pause marker), BUG-036 (close stream session / supersede path), TASK-1098 (100-concurrent scaling: Redis key budget), TASK-933 (machine `clinicianUserId` posture).

## Implementation Plan

### Design
**Settings** (`consultation-lifecycle.descriptors.ts`, `tier: 'global-kv'`, `editableBy: 'GlobalSetting'`, category `CONSULTATION_PIPELINE_CATEGORY`):
| Key | Type | maxScope | Default | failMode | Notes |
|---|---|---|---|---|---|
| `consultation.capture.exclusive` | boolean | tenant | `false` | open-to-default | Set A switch |
| `consultation.capture.leaseSeconds` | number 20–300 | system, `globalOnly` | `45` | open-to-default | `validate`: must be ≥ 2 × `sttStreaming.resumeGraceMs`/1000 |
| `consultation.capture.stopIsFinal` | boolean | tenant | `false` | open-to-default | Set B switch |

**Lease** (Redis, through `IRedisCacheService.eval`, the same pattern as `claimEncounterStopped`):
- Key `consultation:capture:{tenantId}:{consultationId}`; value JSON `{ sid, principalId, credentialClass, since }`; PX = leaseSeconds.
- New service `ConsultationCaptureLockService` (`packages/applications/src/services/consultation/capture-lock/`) with `claim(c, sid, {takeover, principal}) → {ok} | {held: Holder}`, `renew(c, sid)`, `release(c, sid?)`, `peek(c)`. Claim is a Lua script: absent or same-sid → SET; other-sid + takeover → SET and return the previous holder; other-sid otherwise → return the holder. Stale holder: the service asks `getSessionStatus(prev.sid)`. If it is not `active`, it runs a CAS Lua (`GET == prev` → SET).
- Renewal: `stt-ws.gateway.ts` sets a per-session timer every `leaseSeconds/3` while the socket is open or in resume grace, and only when `SessionInfo` has a consultationId and exclusive is on (cached per session at handshake). Cancel the timer and `release` in `finalizeSession`.
- Release in the lifecycle: `stop` / `close` / `approve`, after persist, call `release(c)` with no sid (unconditional delete).

**Contract**
```http
POST /api/v1/consultations/{id}/start
{ "sessionId": "stt_b", "takeover": false }

409 {
  "code": "CONSULTATION_CAPTURE_HELD",
  "message": "Capture is held by another live session. Retry with takeover: true to take it over.",
  "holder": { "heldSince": "2026-10-26T09:14:02.120Z", "leaseExpiresAt": "2026-10-26T09:15:40.000Z",
              "credentialClass": "user", "heldByCaller": false, "status": "RECORDING" }
}
409 { "code": "CONSULTATION_STOP_FINAL", "message": "Capture was stopped and is final for this encounter. Open the consultation again to start a new encounter, or reopen it.", "status": "STOPPED" }
```
- `CaptureState` + `LifecycleEvent`: optional `captureHeld?: boolean` (present only when exclusive is on).
- `LIFECYCLE_EVENT_TYPES` += `capture_taken_over`, `capture_released` (state-only, no ids beyond the consultation).
- `ConsultationResponse.capture?: { held: boolean; heldSince?: string; leaseExpiresAt?: string; heldByCaller?: boolean }` (only when exclusive is on).
- WS: new reason constant `WS_CAPTURE_TAKEN_OVER_REASON = 'CAPTURE_TAKEN_OVER'` on close 4409 when `SttSessionSupersededEvent.reason === 'takeover'` (add an optional `reason` to the event).
- No DB schema change and no new `ResourceType` (audit through the existing `Consultation` sys-event with `action: 'captureTakeover'`).

**Guard placement** (`start`, after `assertSttSessionLive`, before `appendStagedEncounter`):
1. Set B: `stopIsFinal && status === STOPPED && !readPendingEncounter(metadata)` → 409 `CONSULTATION_STOP_FINAL`.
2. Set A: `exclusive` → `claim()`. If held → 409. On takeover → after persist, `supersedeByDurableBinding(…, reason:'takeover')` runs unconditionally (not only when `supersedeByDurableBinding` is set), then `publish('capture_taken_over')`.
3. If anything after the claim throws (consent, encounter, persist), `release(c, sid)` is called only if this call created the lease (no holder was replaced).

### Design deltas from the Owner Decisions (2026-10-31)
| OD | Delta against the Design above |
|---|---|
| OD-1 | Redis lease with the derived check as the Redis-down fallback (AC-10). Redis Lua through `IRedisCacheService.eval` (`packages/applications/src/services/baseServices/redis/redis-cache.service.ts:171`; the interface also has `expire` `:149`, but no `SET NX PX`, no `pexpire`, no redlock anywhere in the repo, so leases use `SET ... EX` and `EXPIRE` in Lua). |
| OD-2 | Setting `consultation.capture.exclusive`: boolean, `maxScope: 'tenant'`, default `false`, `failMode: 'open-to-default'`. Settles C-11. `consultation.capture.leaseSeconds` stays `globalOnly` (super-admin). |
| OD-3 | Only `start` is gated. `pause`, `stop`, `close`, `approve` are never refused by a lease (a forgotten tab stays stoppable from another device). |
| OD-4 | `start` with no `sessionId` on a held consultation: 409 unless the caller's principal equals the holder's (`ClinicalCaller` = `{credentialClass, principalId}` resolved by the controller, see `consultation.controller.ts` `~:465-470`; the same principal TASK-1092/TASK-933 use). The principal is passed into `start()` as a new option `capturePrincipal` (the lifecycle service does not read the credential class itself). The holder record stores `principalId` + `credentialClass`; `heldByCaller` compares both. The wire `holder.credentialClass` reuses the existing `ClinicalCredentialClass` vocabulary (`jwt`, `service-account`, `api-key`), not the `user\|service_account\|api_key` spelling of AC-3: one vocabulary, no mapper. |
| OD-5 | `takeover: true` is allowed for any caller who passes `verifyConsultationOwnership` (`consultation.controller.ts:671`, already run first by `beginLiveCapture`). The takeover is audited by one `Consultation` sys-event (`action: 'captureTakeover'`, actor = the request actor, ids only) in addition to the state-only `capture_taken_over` frame. |
| OD-6 | `consultation.capture.stopIsFinal`: boolean, tenant, default `false`. AC-13..15 stay in scope; Lane L1 owns the refusal, keyed on `readPendingEncounter(metadata) == null` so a staged re-visit encounter (TASK-1094) is still startable. |
| TASK-1100 interplay | After 1100 a consultation may have a live capture group of up to 4 sessions with one `captureGroupId`. The lease value gains `captureGroupId?` (the holder's group): a start whose `sessionIds`/`sessionId` belongs to the holder's group is NOT a competitor and is allowed without `takeover`; a start for another group (or an ungrouped session) is. `claim()` therefore takes `{ sid, captureGroupId? }`. Renewal is per session but the key is per consultation: any member's renew refreshes the TTL, and `release(sid)` removes the lease only when no sibling still holds it (the gateway release passes the session id; the script deletes only if the stored `sid` list is empty after removal). The value becomes `{ sids: string[], captureGroupId?, principalId, credentialClass, since }`. |
| Supersede reuse | `start` supersedes only when `supersedeByDurableBinding` is set, and the controller sets it only when `!liveDocumentationService.isActive(id)` (`consultation.controller.ts:1134-1135`, `:1534-1535`); with a live in-process session the supersede is announced by `LiveDocumentationService.start` AFTER the lifecycle returns (`live-documentation.service.ts:2472`). A takeover must therefore emit its own `STT_SESSION_SUPERSEDED_EVENT` with `reason: 'takeover'` from the lifecycle service unconditionally, before the controller reaches live-documentation; the later in-process announcement for the same pair is a no-op in the gateway (`session.finalizing` / missing binding, `stt-ws.gateway.ts:2255+`). A test pins that the takeover reason wins. |

**Coordination (2026-10-31).** TASK-1114 edits `run-protocol.ts`, `agent-run.service.ts`, `admin-transcription-job.controller.ts` and `services/stt/job/**`: this ticket touches none of them. TASK-1101 (wave 1) and TASK-1100 (wave 2) also edit `consultation-lifecycle.service.ts`, `consultation.controller.ts`, `live-documentation.service.ts`, vox-node `consultation-handle.ts`, agentic-sdk-v2 `useConsultation.ts` and `packages/types/src/consultation-lifecycle.ts`, plus (1100) `lifecycle-command.request.ts`, `lifecycle-errors.ts` and `stt-ws.gateway.ts`: every TASK-1105 lane branches from the merged wave-2 tree and re-measures its citations before the first edit.

### Lease helper decision (shared or private)
**Private to the lock service.** There is no shared Redis lease helper in the repo: six services each carry a private `acquireLock()` doing a bare `SET NX EX` (`consultation/attachment/attachment-reaper.service.ts:166`, `consultation/feedback/feedback-rollup.service.ts:194`, `workflow-run/workflow-run-result-retention.service.ts:174`, `composed-prompt/composed-prompt.service.ts:168`, `tenant-checkpoint/export/sweeper.ts:184`, `tenant-bucket/retention/tenant-storage-purge.service.ts:305`). They are fire-and-forget sweeper mutexes with no owner check, no renew and no release-by-owner, so none can be reused. The capture lease needs owner-checked renew and release (compare-and-set Lua), a structured JSON value, takeover and stale-steal branches, all specific to this feature; a generic helper would have one consumer and would invite migrating six unrelated sweepers. The CAS pattern is the one `claimEncounterStopped` already uses (`consultation-lifecycle.service.ts:564`, `markers.eval(...)`). The scripts therefore live in `capture-lock/capture-lock.scripts.ts` as exported string constants (claim, renew, release, steal) so a later extraction into `packages/applications/src/common` is mechanical if a second consumer appears; this ticket does not create it. Lua semantics (`cjson` decode of the value, `sid` membership, `EXPIRE` on renew, absent key on renew = re-create if free) cannot be proved with a mocked `eval`, so T9 against the real test Redis (6380) is a required gate, not an option.

### Layer order (files, in order)
| # | Layer | Files |
|---|---|---|
| 0 | Contract (types) | `packages/types/src/consultation-lifecycle.ts` (events, `captureHeld`, `CaptureHeldHolder`); `lifecycle-errors.ts` codes; `capture-lock/consultation-capture-lock.interface.ts` (the `IConsultationCaptureLockService` token + types, so the gateway lane can code against it in parallel); `stt-session-superseded.event.ts` (`reason?: 'takeover'`); vox-node `src/types/consultation-lifecycle.ts` mirror |
| 1 | Settings | `.../descriptors/consultation-lifecycle.descriptors.ts` (+ registry test snapshot) |
| 2 | Service | new `.../consultation/capture-lock/{consultation-capture-lock.service.ts,capture-lock.scripts.ts,capture-lock.keys.ts,index.ts,__tests__/}` (private Lua scripts, see the lease decision); `consultation-lifecycle.service.ts` (start guard, stop/close release, `toCaptureState` flag); `approval` release in `consultation-approval.service.ts`; `stt-session-superseded.event.ts` (`reason?`); module registration in the consultation service module |
| 3 | Response | `consultation.dto.mapper.ts` / `consultation.response.ts` (`capture` block); `capture-state.ts` |
| 4 | API | `lifecycle-command.request.ts` (`takeover` with `@IsOptional() @IsBoolean() @ApiPropertyOptional`); `consultation.controller.ts` `start` (pass `takeover`, 409 docs); `stt-ws.gateway.ts` (renew timer, release in `finalizeSession` `:1976`, takeover close reason in `onSttSessionSuperseded` `:2255`) |
| 5 | Artifacts | regenerate `route-manifest.json`, `openapi.json`, portal, vox-node `gen:admin` (no admin route change is expected, but run the check) |
| 6 | SDK | vox-node `consultation-handle.ts` (`start({ takeover })`, `startCapture(id, { takeover })`, typed `CaptureHeldError` exposing `holder`, `capture-taken-over` emit when its socket closes with 4409 + reason); browser `useConsultation.ts` / `useArcaAudio` (`start({ takeover })`, on 409 stop audio + close session, expose `captureHeld` from SSE/state); `CONSULTATION_ENDPOINTS` unchanged |
| 7 | Docs | `docs/operations/deprecation-register.md` (none removed; note the reason change), consultation lifecycle doc, `.changeset/*.md` (minor, fixed group) |

### TDD test list (RED first)
| # | Level | File (new unless noted) | Asserts |
|---|---|---|---|
| T1 | unit | `capture-lock/__tests__/consultation-capture-lock.service.test.ts` | claim free / same-sid / other-sid → held / takeover returns prev / stale CAS / release CAD / Redis error → `unavailable` |
| T2 | unit | `lifecycle/__tests__/consultation-lifecycle.capture-exclusive.test.ts` | AC-1 (flag off: supersede path unchanged), AC-2 (no write, no consent, no encounter, no emit), AC-4, AC-5, AC-6, AC-10 fallback, release on claim-then-throw |
| T3 | unit | `lifecycle/__tests__/consultation-lifecycle.stop-final.test.ts` | AC-13, AC-14 (staged encounter allowed; PAUSED/OPEN unaffected), AC-15 matrix |
| T4 | unit | same lifecycle tests | stop/close/approve call `release`; `capture_released` not doubled with `stopped` |
| T5 | unit | `descriptors/__tests__/…` (existing registry tests) | three keys registered, defaults, `leaseSeconds` validate vs resume grace |
| T6 | unit | `apps/api/src/modules/streaming/__tests__/stt-ws.gateway.capture-lease.test.ts` | renew cadence (fake timers), no renew when flag off, release on finalize and on grace expiry, takeover close reason |
| T7 | unit | `apps/api/src/modules/consultation/__tests__/consultation.controller.start-takeover.test.ts` | `takeover` forwarded; live-doc `start` NOT called on 409 (pins the in-process supersede) |
| T8 | unit | `packages/types` / publisher test | new event types sequenced and buffered; `captureHeld` present only when on |
| T9 | integration | `packages/applications/src/**/integration/capture-lock.redis.test.ts` (live test Redis 6380) | AC-12 concurrent claim: exactly one winner; TTL expiry → claim succeeds |
| T10 | e2e | `apps/api/tests/e2e/consultation-capture-lock.spec.ts` | AC-2/3/4/7/8 through HTTP with a tenant setting row; holder has no PHI keys (allow-list assertion) |
| T11 | e2e | `apps/api/tests/e2e/consultation-capture-lock-cross-tenant.spec.ts` | AC-11: foreign consultation → 404 (no holder); four credential classes: super-admin JWT, tenant-admin JWT, API key, service account (`heldByCaller` differs between SA and the JWT of the same clinician) |
| T12 | e2e | `consultation-stop-final.spec.ts` | AC-13/14 end to end incl. `open` → staged → start OK |
| T13 | SDK | `packages/vox-node/src/__tests__/consultation-handle.capture-lock.test.ts` | `CaptureHeldError.holder`, session closed on 409, `takeover` body, 4409+reason → `capture-state` lost event |
| T14 | SDK | `packages/agentic-sdk-v2/src/hooks/__tests__/useConsultation.capture-lock.test.ts` | 409 → audio stopped + session closed, `captureHeld` from SSE frame, `start({takeover:true})` |
| T15 | authz | `task-776-route-authz-matrix.spec.ts` (existing, no edit) | stays green; route manifest unchanged except the DTO |

| T16 | unit | M `lifecycle/__tests__/consultation-lifecycle.capture-exclusive.test.ts` (same file as T2) | OD-4: no-`sessionId` start refused for a different principal and allowed for the holder's principal; OD-5 takeover audited (sys-event `captureTakeover`); TASK-1100 interplay: a sibling of the holder's group is not a competitor; takeover emits `reason: 'takeover'` even when `supersedeByDurableBinding` is false (live-doc active) |
| T17 | unit | `packages/types/src/__tests__/consultation-lifecycle.task1045.test.ts` (existing, **edit**) and `packages/applications/src/services/webhook/__tests__/webhook-lifecycle-filter.task1045.test.ts` | the exact `LIFECYCLE_EVENT_TYPES` list gains `capture_taken_over`, `capture_released`; the webhook egress allow-list (`webhook-delivery.processor.ts:146`) does NOT deliver them |

### Test-impact map (found by grepping the changed symbols, routes, error codes and strings, 2026-10-31)
| Changed behaviour / symbol | Existing tests that pin it | Action |
|---|---|---|
| `LIFECYCLE_EVENT_TYPES` (+2) | `packages/types/src/__tests__/consultation-lifecycle.task1045.test.ts:58` asserts the exact list | **Update** (adds the two types; say why in the commit) |
| Webhook egress set (`webhook-delivery.processor.ts:146` has its own copy of the event names) | `webhook/__tests__/webhook-lifecycle-filter.task1045.test.ts`, `webhook-lifecycle-fanout.task1045.test.ts`, `webhook-delivery.processor.test.ts` | Keep green; add one case: capture events are not delivered. No edit expected |
| `start()` guard + `capturePrincipal` option + `takeover` option | `lifecycle/__tests__/consultation-lifecycle.service.task1045.test.ts` (incl. STOPPED -> RECORDING continue cases at `:258,:279,:295,:319`, which Set B must NOT change with the flag off), `...start-staged-encounter.task1094.test.ts` | Unmodified, must pass (AC-1). The new lock is `@Optional()` like `markers`, so the harnesses that omit it keep working |
| Approve / stop / close release | `lifecycle/__tests__/consultation-approval.service.task1045.test.ts`, `...approval.processing-reset.task1059.test.ts`, `...approval.guardrail.task1050.test.ts` | Unmodified; add a release assertion in the new file only |
| `ConsultationService.startRecording` option type | `consultation/consultation/__tests__/consultation.service.recording.test.ts`, `...recording-stt-guard.task1001.test.ts`, `...stt-supersede.task1003.test.ts`, `...open-episode.task1045.test.ts` | Unmodified |
| `STT_SESSION_SUPERSEDED_EVENT` payload `reason?` | `consultation.service.stt-supersede.task1003.test.ts`, `live-documentation/__tests__/live-documentation.stop-lifecycle.task1003.test.ts`, `apps/api/src/modules/streaming/__tests__/stt-ws.gateway.task1003.test.ts` | Unmodified (optional field); the gateway test gains the takeover-reason case in T6 |
| `StartConsultationRequest.takeover`, 409 `CONSULTATION_CAPTURE_HELD` / `CONSULTATION_STOP_FINAL` | `apps/api/src/modules/consultation/__tests__/consultation.controller.lifecycle.task1045.test.ts`, `...recording-lifecycle.task1003.test.ts`, `...substrate-gate.test.ts`, `...service-account.task933.test.ts`; e2e `consultation-lifecycle-task1045.spec.ts`, `consultation-state-machine.spec.ts`, `task-933-service-account-consultation.spec.ts`, `consent-abac.spec.ts`, `task-932-finalize.spec.ts` (each posts `/start` or `recording/start`) | Unmodified with the flags off; grep of the two new codes finds no existing hits |
| `ConsultationResponse.capture` (only when exclusive is on) | `consultation.dto.mapper` snapshot-style tests in `consultation/consultation/__tests__/`, `apps/api/tests/e2e/consultation-read-schema`-type contract fixture `tests/contracts/consultation-read-schema.fixture.json` | Optional field absent when off: expect no change; if the read-schema contract enumerates keys, update it |
| Route manifest / OpenAPI (DTO field) | `apps/api/tests/e2e/task-776-route-authz-matrix.spec.ts` | Regenerate the five artifacts, run, no edit expected |
| Gateway `finalizeSession`, renew timer | `stt-ws.gateway.test.ts`, `...reliability.task985.test.ts`, `...reconnect-auth.bug066.test.ts`, `...pause-capture.task1045.test.ts`, `...tenant-lock.test.ts`, `...task1003.test.ts` (fake timers and `finalizeSession` ordering) | Re-run unmodified: the timer is created only when the flag is on, so these must not see it |
| Settings descriptors | `settings-registry/__tests__/consumed-by-resolvability.governance.test.ts`, `console-route.governance.task1033.test.ts`, `consultation-gate-seed-parity.test.ts`; any test counting `consultation-lifecycle.descriptors` keys (`harness-policy.gate-sla.task1045.test.ts`, `consultation-auto-close.*task1045/task1068` import them) | Run; update a count or snapshot in the same commit if one exists |
| Stale sweep | `timeout-sweep/__tests__/consultation-auto-close.sweep.task1045.test.ts` | Unmodified; add one case that the sweep neither releases nor requires the lease |
| vox-node handle | `resources/__tests__/consultation-handle.task1045.test.ts`, `...task1059.test.ts`, `...guardrail.task1050.test.ts`, `task933-consultation-realtime.test.ts`, `__tests__/consultation-handle.external-capture.task1045.test.ts`; `core/__tests__/errors.test.ts` | Unmodified; `CaptureHeldError extends ConflictError` so existing `instanceof ConflictError` branches still match |
| agentic-sdk-v2 | `hooks/__tests__/useConsultation.task1045.test.tsx` (409 handling, `start` ordering) | Re-run; add T14 in a new file |
| Admin console | `apps/admin-console/src/features/playground-consultation/components/__tests__/consultation-demo-screen.test.tsx` | Only if the optional read-only badge is built (open question Q4) |

### Agent execution plan
All lanes branch from the merged wave-2 tree (1104 + 1103 + 1101, then 1100) on `dev-2.3`, in `../hope-v2-task-1105-<lane>`, with `.env.dev`/`.env.test` copied in and `pnpm install` run by the orchestrator. Lanes stop at gate (2): `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run` plus `typecheck` and `lint` of the touched packages. Gate (3) runs once, in the orchestrator, after the final merge. Every lane's final message is DATA for the orchestrator: files changed, RED and GREEN lines pasted, gate (2) output pasted, deviations.

| Lane | Agent / tier / effort | Branch | Owns | Must NOT touch | Gate (2) |
|---|---|---|---|---|---|
| L0 Contract freeze (W1) | orchestrator inline / opus / high | `dev-2.3` commit | `packages/types/src/consultation-lifecycle.ts`, `consultation/lifecycle/lifecycle-errors.ts`, `consultation/capture-lock/consultation-capture-lock.interface.ts`, `consultation/consultation/stt-session-superseded.event.ts`, vox-node `src/types/consultation-lifecycle.ts` | everything else | `pnpm --filter @arcaai/types build typecheck`; `pnpm --filter @arcaai/vox-node typecheck`; `packages/types/src/__tests__/consultation-lifecycle.task1045.test.ts` updated and green |
| L1 Lock + lifecycle (W2, deciding) | `hope-lane-deep` / opus / high | `task-1105/lock` | `consultation/capture-lock/**` (service, scripts, keys, tests), `consultation-lifecycle.service.ts`, `IConsultationLifecycleService.ts`, `consultation-approval.service.ts`, `capture-state.ts`, `lifecycle-event.publisher.ts` (only if the new frames need it), `consultation.service.ts` (`startRecording` option types), `settings-registry/descriptors/consultation-lifecycle.descriptors.ts`, `consultation.dto.mapper.ts` + `consultation.response.ts` (`capture` block), `lifecycle.module.ts` / consultation service module registration | `apps/**`, SDKs, Redis infra, `services/stt/job/**` | `vitest related` on the files; the task1045/1094/1050/1059 lifecycle and approval suites; `pnpm --filter @arcaai/applications typecheck lint` |
| L2 WS gateway lease (W2) | `hope-lane-deep` / opus / medium | `task-1105/gateway` | `apps/api/src/modules/streaming/stt-ws.gateway.ts` + `stt-ws.gateway.capture-lease.test.ts` (new) | lifecycle service, controller, `admin-transcription-job.controller.ts` | `vitest related`; all `stt-ws.gateway.*` suites; `pnpm --filter @arcaai/api typecheck lint` |
| L4 SDKs (W2, after the contract) | `hope-lane` / sonnet / medium | `task-1105/sdk` | vox-node `resources/consultation-handle.ts`, `core/errors.ts` (`CaptureHeldError`), agentic-sdk-v2 `hooks/useConsultation.ts`, the `useArcaAudio` call site only if required, `.changeset/*.md` | gateway, services, `run-protocol.ts` | `pnpm --filter @arcaai/vox-node build typecheck lint`, `vitest related`; `pnpm --filter @arcaai/vox typecheck lint`, `vitest related` |
| L3 API route + e2e (W3, after the L1 merge) | `hope-lane` / sonnet / medium | `task-1105/api` | `apps/api/src/modules/consultation/dto/lifecycle-command.request.ts`, `dto/lifecycle.response.ts`, `consultation.controller.ts` (`start`, `beginLiveCapture`, `capturePrincipal`), `apps/api/tests/e2e/consultation-capture-lock.spec.ts`, `consultation-capture-lock-cross-tenant.spec.ts`, `consultation-stop-final.spec.ts`, `consultation.controller.start-takeover.test.ts` | artifact regen (orchestrator), gateway | `vitest related`; `pnpm --filter @arcaai/api typecheck lint`; specs typecheck only (the orchestrator runs them) |
| R1 / R2 / R3 (W5) | `hope-reviewer` / opus-high (lease races, CAS, ordering vs consent/encounter writes), opus-medium (tenancy, 404-over-403, `holder` allow-list, `tenantId` in the key), sonnet-medium (openapi/types/SDK parity, changeset) | read-only | - | - | findings with `file:line` and a failure scenario |

Waves: **W1** L0 -> **W2** L1 || L2 || L4 (disjoint files; L2 and L4 code against the frozen interface) -> **W3** L3 (needs L1's service) -> **W4** orchestrator: five artifacts, `pnpm infra:test:up` + integration + e2e, gate (3) -> **W5** reviews. L1 is never downshifted: it decides lock semantics and the start-guard order against consent and encounter writes. L2 is timer and finalize work in a 2.6k-line gateway: opus/medium. L3 and L4 are mechanical on a frozen contract: sonnet. Only the orchestrator runs merges, `pnpm install`, Docker infra, e2e and artifact regen.

### Instructions for implementers
1. Read rules 00, 01, 04, 05, 08, 14 (+ 09 §Config caches for the Redis key: `tenantId` **must** be in the key).
2. Insert both guards **before** `appendStagedEncounter` (`consultation-lifecycle.service.ts:141`, re-measure after the earlier waves). Consent is recorded there (TASK-1094), and a refused start must leave no consent row.
3. Do not add a new env var or a hardcoded lease. The three descriptors are the only governance step (no allow-list). `leaseSeconds` is `globalOnly` (super-admin), the two switches are tenant-scoped (tenant → SYSTEM cascade via `effectiveSettings.resolveEffective`).
4. Redis Lua via `IRedisCacheService.eval` (as `claimEncounterStopped`). Never `KEYS`/`SCAN`. One key per consultation. The value holds no PHI.
5. Takeover reuses `STT_SESSION_SUPERSEDED_EVENT`. Do not add a second teardown path, and **finalize, never cancel**.
6. `holder` serialisation: build it from an explicit allow-list object. A test asserts the exact key set.
7. Keep the deprecated `recording/start` alias working: it inherits the guard and has no `takeover` (documented 409).
8. The API change regenerates all **five** artifacts: `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`. Only the orchestrator does this.
9. No Prisma change: no migration, no `gen:*`. Never run `gen:mapper`.
10. Adding event types changes `LIFECYCLE_EVENT_TYPES`: grep both SDKs for exhaustive `switch` on `type` and add the cases (unknown types must be ignored, not thrown).
11. Browser: `useConsultation.start` opens the mic and STT session before POST start (`useConsultation.ts:334`). On 409 it must `audio.stop()` and close the session, or the mic LED stays on.

12. Lease scripts (private to the lock service): claim, renew, release and steal are compare-and-set Lua; renew and release must check the stored `sid`; renewing a lease another session now holds returns "lost", on which the gateway closes 4409 `CAPTURE_TAKEN_OVER`. Only L1 edits `capture-lock/**`.
13. Rebase on the merged wave-2 tree first and re-measure every `file:line` here (1101 and 1100 both move the lifecycle service, controller, live-doc, `consultation-handle.ts`, `useConsultation.ts`, `consultation-lifecycle.ts`).
14. Stay out of TASK-1114 files (`run-protocol.ts`, `agent-run.service.ts`, `admin-transcription-job.controller.ts`, `services/stt/job/**`).

### Best practices / references
- Redis claim/CAS: `consultation-lifecycle.service.ts` `claimEncounterStopped` (`:564`) + `transcript-record.keys.ts` (SET NX marker with TTL).
- Settings descriptor shape: `consultation.reopen.allowClosedComplete` (`consultation-lifecycle.descriptors.ts`).
- Coded 409 pattern: `lifecycleConflict(...)` in `lifecycle-errors.ts`.
- State-only SSE frames with pointer fields: TASK-1050 `noticeId` in `lifecycle-event.publisher.ts:98-110`.
- Lease semantics: Redis `SET key val NX PX` single-instance lock (redis.io "Distributed locks", single-node variant). Redlock is unnecessary because there is one Redis and the fencing is the STT-session liveness check.

### Verification criteria (stage 3, orchestrator, once after the final merge)
| Gate | Command | Green means |
|---|---|---|
| Changed packages | `pnpm turbo run build lint typecheck test --filter=...[<wave base branch>]` | 0 failures; T1-T5, T7, T8, T16, T17 included |
| Integration (`**/integration/**` flag) | `pnpm infra:test:up` then `pnpm test:integration -- capture-lock` | T9: one winner across 50 concurrent claims; non-holder renew/release are no-ops; TTL expiry frees the lease |
| Artifacts (route/authz flag) | `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`, then `pnpm api:openapi:check && pnpm api:portal:check && pnpm --filter @arcaai/vox-node gen:admin:check` | no drift after the regen commit |
| E2E | terminal 1 `pnpm test:up:api`; terminal 2 `RESET_DB=false npx dotenv -e .env.test -- npx playwright test consultation-capture-lock consultation-capture-lock-cross-tenant consultation-stop-final task-776-route-authz-matrix consultation-lifecycle-task1045 consultation-state-machine task-933-service-account-consultation` | T10-T12, T15 pass; the pre-existing lifecycle specs pass unmodified (flags off) |
| SDKs | `pnpm --filter @arcaai/vox-node build test lint typecheck`; `pnpm --filter @arcaai/vox build test lint typecheck` | T13, T14 pass |
| Aggregate | `pnpm lint:all && pnpm typecheck:all` | green (`packages/ui` failures reported out of scope) |

Risk flags raised: tenancy / authz (holder disclosure, 404-over-403, takeover), public API / route / SDK contract, config tier (three new descriptors). Not raised: DB schema (none), PHI (holder is allow-listed), infra.

### Rollout & compatibility
- Both switches default **off**. With them off, no code path changes (AC-1), so deploying is safe before any tenant opts in. ALaaS's tenant sets `consultation.capture.exclusive = true` (and `stopIsFinal` per OD-6) on the tenant tier.
- SDK: **minor** bump of the fixed family (5.1.0 → 5.2.0) via one changeset. All additions are optional (`takeover`, `captureHeld`, `capture`, new event types, `CaptureHeldError` extends the existing `ConflictError`).
- Old clients on a tenant with exclusive on get a plain 409 they already handle as `ConflictError`. The session they opened is reaped by apps/stt's idle timer (60 s).
- ALaaS integration: server → `visit.start({ takeover })` after a confirm dialog. Browser → keep BroadcastChannel for the 200 ms same-browser case, and use `captureHeld` / `capture_taken_over` for cross-device.
- Nothing is deprecated. The WS 4409 reason text changes only for takeovers.

### Risks
| Risk | Mitigation |
|---|---|
| Lease lapses during a long resume grace or a GC pause → tab 2 claims while tab 1 reconnects | `leaseSeconds` ≥ 2× grace (validated); the reconnecting holder's next renew sees another sid and closes with 4409 `CAPTURE_TAKEN_OVER` (L2 test) |
| Redis flush or failover drops all leases | AC-10 fallback (the derived live-binding check) refuses known-live competitors on every claim path (`free`, `acquired`, `unavailable`) and lets `takeover: true` supersede them. `renew` does NOT re-create an absent lease (the gateway has no credential principal), so `GET capture.held` reads false until the next start re-claims; corrected 2026-11-01 after the W5 review |
| G-01 (dual-mic, N sessions per consultation) conflicts with "one holder" | Resolved by ordering (TASK-1100 merges first): the lease value carries `sids[]` + `captureGroupId` from the start (see Design deltas); a same-group start is not a competitor |
| Takeover race with an in-flight `stop` on tab 1 | `stop` releases unconditionally after persist. A takeover that lands after STOPPED is just a new start (Set B may refuse it) |
| Extra Redis ops at 100 concurrent (TASK-1098) | One `PEXPIRE` per session every 15 s ≈ 7 ops/s at 100 sessions: negligible |

### Open questions for the second approval gate
| # | Question | Default taken in this plan |
|---|---|---|
| Q1 | `holder.credentialClass` spelling: AC-3 says `user\|service_account\|api_key`, the code's `ClinicalCredentialClass` is `jwt\|service-account\|api-key` | Reuse the code's vocabulary (one vocabulary, no mapper) |
| Q2 | When the Redis lease is absent but a verified-active bound session of the SAME principal exists (flush, failover), may a start with a different session proceed? | Fallback refuses any known-live competitor (AC-10); only the same principal's own session passes |
| Q3 | Should `capture_taken_over` / `capture_released` reach webhooks? | No: state-only SSE frames, outside the webhook egress allow-list |
| Q4 | Build the optional read-only "Capture held elsewhere" badge in the admin-console Playground consultation screen? | No (out of scope; the response block `capture` makes it a later one-file change) |

## Owner Decisions (approved 2026-10-31, owner Tap Huynh, in chat with Claude)
- OD-1: **B** Redis lease, with the derived check as the Redis-down fallback.
- OD-2: `consultation.capture.exclusive`, tenant scope, default `false`.
- OD-3: refuse `start` only.
- OD-4: 409 unless the caller is the holder's principal.
- OD-5: any caller who passes `verifyConsultationOwnership`, audited.
- OD-6: **B** HOPE flag `consultation.capture.stopIsFinal` (tenant, default false). AC-13..15 stay in scope.


### Phase B answers (owner, 2026-11-01)
- PB-1: `holder.credentialClass` reuses `jwt` / `service-account` / `api-key`.
- PB-2: capture events do not reach webhooks.
- PB-3: when the lease is absent but a live session exists, a start from the same principal is allowed.
- PB-4: no admin 'capture held' badge.

## Implementation Summary
Implemented, reviewed and pushed (origin/dev-2.3 = 6f5cabf39):
- L0 frozen contract: holder allow-list; 409 CONSULTATION_CAPTURE_HELD and 409 CONSULTATION_STOP_FINAL; the lock interface (never throws); capture_taken_over / capture_released; 4409 CAPTURE_TAKEN_OVER. A TASK-1100 capture group is ONE holder (`group:<id>`, else `session:<sid>`).
- L1: Redis lease with owner-checked Lua; real-Redis integration test 10/10 (50 concurrent claims → one winner). Derived live-binding fallback; audited takeover; stop, close and approve release; stopIsFinal.
- L2: the gateway renews at leaseSeconds/3 while live, releases on finalize, closes 4409 on lost or takeover, and publishes capture_released.
- L3: `takeover` on start, the capture view on GET :id, three e2e specs.
- L4: SDK typed errors, captureHeld / canStart, and no reconnect on a CAPTURE_TAKEN_OVER 4409.
- Console: a "capture taken over" banner.
- Wiring: StreamingModule imports the lock and lifecycle-gate modules.

Review fixes (two reviews: 4 majors and the minors), plus a PRODUCT bug found by e2e: EffectiveSettingsService was never injected (an `@Optional() Pick<>` without `@Inject`), so the settings could not be enabled. See Change History.

**Gate ③ evidence (2026-11-01):**
- Unit: applications 22,848, api 5,799, vox 3,613, vox-node 991, types 307. Typecheck clean across api, applications, types, both SDKs and admin-console; artifact checks green.
- Lock integration 10/10.
- e2e (API 8968 + STT 8961): 1,647 passed, 3 environment failures (task-933; agentic-policy C and workflow-run live audio, both 503 with no harness/text worker). The three TASK-1105 specs pass 12/12.

Residual: a lease created through a foreign sessionId while NO lease exists relies on the derived live-competitor check.

## Change History
- 2026-10-26 — Drafted from the ALaaS coverage assessment G-06 (US-14), with G-09 / C-02 (US-10-AC3) as an optional second AC set. Code evidence re-verified on `dev-2.3`.
- 2026-10-31 — Owner ruled on all ODs (see Owner Decisions). Owner approved the five-ticket program plan: Phase A re-verification, Phase B detailed plans with a second approval gate, waves 1104+1103+1101 → 1100 → 1105, merges into `dev-2.3`, pushes to `origin`. Implementation not yet approved.
- 2026-10-31 — Phase B plan refresh: citations re-verified against `dev-2.3` (corrected the loser's WS close reason, the `supersedeByDurableBinding` option semantics and the six `acquireLock` sites), design deltas from OD-1..OD-6 plus the TASK-1100 group interplay, lease-helper decision (private to the lock service), test-impact map, lane plan (L0..L4, waves W1..W5), stage-3 gates. Status stays Pending; implementation awaits the second approval gate.
- 2026-11-01 — Owner approved the Phase B plan and the W0–W5 wave order (`~/agent-hub/work/hope-v2/plans/alaas-gap-program-1100-1115.md`). Implementation approved.
- 2026-11-01 — W5 review fixes merged: (1) MAJOR: only a 4409 with reason CAPTURE_TAKEN_OVER is a takeover in both SDKs (4409 is also the pre-existing SESSION_SUPERSEDED code); pre-TASK-1105 reconnect behaviour is pinned. (2) takeover works with no lease (flush, failover, Redis down), superseding derived live competitors. (3) a failed start after a takeover claim still leaves an audited takeover: announce and audit come before the fallible writes, with no restore. (4) `joined` checks the principal; a foreign principal gets 409. (5) a start with no sessionId runs the derived check on a free lease too. (6) capture audits are skipped by the webhook matcher (PB-2). (7) gateway renewal re-arms after a late bind. (8) captureView checks the flag first. Residual: a lease created through a foreign sessionId while NO lease exists relies on the derived live-competitor check.
- 2026-11-01 — e2e found a PRODUCT bug: the capture-lock service and the lifecycle took `EffectiveSettingsService` as `@Optional() Pick<…>` with no `@Inject`, so Nest injected `undefined` and exclusive / stopIsFinal could never be enabled for any tenant. Fixed with `@Inject(EffectiveSettingsService)` (`task-1105/fix-settings`, DI test reproducing the emitted metadata). The lifecycle param predates TASK-1105 (TASK-1045, 2026-10-05), so this also restores `reopen.allowClosedComplete` and the stop final-transcript timeout settings. The same pattern leaves the lifecycle's `audioBridge` and `harnessAudit` undefined (pre-existing, proposed as its own session). Spec fixes: no-op setting writes treated as already set; the AC-14 re-visit open names a new encounter (open stages, never appends: TASK-1094 OD-4). TASK-1105 e2e 12/12.
- 2026-11-01 — Implemented, reviewed and pushed (6f5cabf39). Awaiting owner closure.
- 2026-11-01 — Owner confirmed closure. Status: Completed; README moved to docs/archive/.
