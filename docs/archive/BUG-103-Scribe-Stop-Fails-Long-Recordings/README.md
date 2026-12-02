# BUG-103: Consultation Scribe Stop fails for long recordings

| Field | Value |
|---|---|
| Status | Review (merged to `dev-2.3`; Stop on a real 30-minute impersonated recording verified on the dev cluster 2026-11-11; identity-switch follow-up implemented, not yet committed or deployed) |
| Type | bugfix |
| Tier | Major (risk flag: authz / impersonation session handling) |
| Source | https://github.com/ArcaAI/project-hope/issues/103 |
| Reporter | Indumatibv |

## Requirement Analysis

On `admin.taphuynh.dev/playground`, Stop fails on a recording of about 14 minutes with "Only the assigned doctor can modify this consultation." Stop works at 2 to 3 minutes. Also reported: the transcript disappears on refresh, and it cannot be edited or pasted in.

## Current State Evaluation

### Root cause (confirmed)

Recording length is not the cause. The failure depends on **time since impersonation started**. The impersonation token expires after 30 minutes. The console BFF then silently ends impersonation and retries as the operator, and the operator is not the consultation's doctor, so the gateway answers 403.

1. Impersonation is the only clinical persona in the playground (`apps/admin-console/src/features/playground-consultation/api/client.ts:42`).
2. A super admin's act-as token defaults to 30m (`apps/api/src/modules/auth/admin-impersonation.controller.ts:212`). The tenant-admin route defaults to 15m (`apps/api/src/modules/auth/auth.controller.ts:773`). Neither can be refreshed.
3. On a gateway 401 while impersonating, the BFF clears `impersonation`, reseals the cookie and replays the request with the operator's token (`apps/admin-console/src/server/hope-proxy.ts:168-175`, retry at `:180`). Nothing tells the user.
4. The replay carries the operator's working tenant (`hope-proxy.ts:95`), so it reaches the right tenant as the wrong person.
5. `verifyConsultationOwnership` compares `consultation.doctorId` with the operator's id, the `manage` check does not pass, and it throws (`apps/api/src/modules/consultation/consultation.controller.ts:742`). `stopRecording` calls it first (`:1769`).
6. The banner still says "Impersonating" because it renders from the session loaded with the page (`apps/admin-console/src/shared/layout/session-banners.tsx:60`), so the error reads as nonsense to the user.

### Evidence (Loki, hope-v2-dev, 2026-11-05 UTC, tenant `01a17699-…`)

Doctor = `01a176c6-…`, operator = super admin `70000000-…0001`.

| Time | Event |
|---|---|
| 09:01:03 | `POST admin/users/:id/impersonate` 200 by the operator |
| 09:13:44 to 09:14:20 | Recording as doctor, stop 200 (36 s) |
| 09:18:18 to 09:20:00 | Recording as doctor, stop 200 (1 m 42 s) |
| 09:24:04 | Recording start 200 as doctor |
| 09:31:05 | **First 403, 30 m 02 s after impersonation**, on `POST :id/context`, userId is now the operator |
| 09:34:03 to 09:36:10 | `recording/stop` 403 as operator, 30 times |
| 09:36:26 | Operator impersonates again |
| 09:36:34 | `recording/stop` 200 as doctor, same session |
| 09:37:39 | Revoke impersonation |
| 09:42:27 to 09:42:43 | New impersonation, record and stop 200 (`hope-api-79974745cc-smgb7`) |

The 09:36:34 success, 8 seconds after a fresh token, rules out buffers, payload size and finalize duration. The stop request itself fails in about 40 ms at the ownership check, and no upload or STT work is involved. A recording fails whenever it crosses the expiry, which is why long ones hit it and 2 to 3 minute ones rarely do. This run failed about 7 minutes in; "14 minutes" reflects when that tester's token ran out.

Totals for the operator in this tenant, 09:30 to 09:37: `:id/context` 403 x54, `recording/stop` 403 x30, `:id/guardrail-notices` 403 x18.

### Confirmed versus suspected

| Claim | State |
|---|---|
| Identity flips from doctor to operator at token expiry, and that causes the 403 | Confirmed by logs plus code |
| Fresh impersonation makes Stop work | Confirmed by logs |
| The flip happens through the `hope-proxy.ts:168` branch | Strongly inferred: it is the only downgrade path found, but the 401 itself did not appear in my log search |
| Why the super admin fails `manage:Consultation` in the working tenant | Not established, and no longer matters: the fix removes the operator replay (OD-2) |
| The reporter's own 14-minute run is this same event | Suspected. The 09:24 run matches the error and the time, but the logs do not name the tester |
| The 54 `:id/context` 403s lost transcript items | Suspected. I did not confirm which SDK call sends them, or inspect the DB row |
| Transcript disappears on refresh | Suspected, separate cause. Live segments exist only in SDK memory, selection is plain `useState` (`consultation-demo-screen.tsx:274`), and the persisted read runs only once a draft exists (`:434`) and renders only for exactly one item (`:462`). A consultation whose Stop failed has no draft, so nothing is shown. Not reproduced |
| Transcript cannot be edited or pasted | Confirmed by code as a missing feature, not a defect: both views are read-only (`scribe/live-session-column.tsx:78`, `:312-320`). `add-detail-control.tsx` only adds a case note |

Ruled out: BUG-058 (Sarvam 30 s batch limit) and audio or finalize size, since the failing request never reaches that work. BUG-066 was not read in detail. It concerns streaming session drops and may share the same expiry, which is worth checking during the fix.

## Owner Decisions (2026-11-06)

- **OD-1:** an expired impersonation MUST be renewable during a recording.
- **OD-2:** while impersonating, the session uses all permissions assigned to the impersonated user.
- **OD-3:** consultations stuck in RECORDING MUST be repaired automatically: stop, drain, close after a while.
- **OD-4:** the reporter cannot supply more detail; proceed on the evidence above.

OD-2 already holds while the token is valid: the ability is built from the token's user id (`packages/applications/src/authorization/unified-auth.guard.ts:924`). It breaks only at the silent downgrade, so removing that downgrade delivers it. No super-admin `manage:Consultation` widening is needed.

## Implementation Plan (approved by the owner, 2026-11-06, with the proposed limits)

### A. Impersonation (OD-1, OD-2)

1. **Gateway:** add a renewal route that mints a new act-as token. It requires a live operator session and the same operator and target as the current token. It re-checks that the operator may still impersonate and the target is still enabled, and writes an audit row. Set an absolute cap per impersonation (proposal: 8 hours, a setting, not a literal).
2. **BFF:** renew ahead of expiry, and on a 401 while impersonating renew and retry as the same target. If renewal is refused, end impersonation and return a distinct `IMPERSONATION_EXPIRED` response. Never replay a request as the operator (`hope-proxy.ts:168`).
3. **Console:** the heartbeat also renews. Show the state in the banner, and if renewal fails keep the recording state so Stop can be retried.

Open point: renew only during a recording, or for any active impersonation? Recommendation: any active impersonation, up to the cap. This is simpler, and it also protects the review and sign steps that follow a recording.

### B. Stuck recordings (OD-3)

What exists today, in `packages/applications/src/services/consultation/timeout-sweep/consultation-timeout-sweep.service.ts` (every 15 minutes):

| Step | Trigger | Behaviour |
|---|---|---|
| Auto-pause | RECORDING, no activity for `consultation.state.recordingStaleMinutes` (30) | Pauses; seen working on the cluster (`paused: 1` at 09:30 and 09:45 on 2026-11-05) |
| Auto-close | Any non-closed state idle past `consultation.autoClose` (720 min) | `lifecycle.close`: sends STT `finalize`, ends as CLOSED_INCOMPLETE |

So nothing stays stuck forever, but there are two gaps. It takes 12 hours, and the close path does not run what `recording/stop` runs: the live-note drain and the loop's ending signal (`consultation.controller.ts:1804`). From the code, a swept consultation closes without its final note. Not yet proven on a live row.

Proposed design, following these practices:

1. **Reuse the real stop path.** Move the stop, drain and signal sequence out of the controller into one lifecycle method, and call it from both the route and the sweep. A repair that follows a different path produces different results.
2. **Escalate in stages.** RECORDING to PAUSED at 30 min (exists), PAUSED to stopped and draining at a new `consultation.state.pausedAutoStopMinutes` (proposal 60), then the existing auto-close. The clinician gets a window to resume before anything ends.
3. **Judge liveness from real signals.** Use audio or transcript activity and the capture heartbeat, not `updatedAt`. Never stop a consultation whose STT session is still receiving audio.
4. **Add a hard ceiling.** A maximum recording length (proposal 4 hours), for a client that keeps sending heartbeats with no real speech.
5. **Keep it safe to repeat.** Each row is its own guarded transition with optimistic locking; a race is skipped and retried at the next tick. The sweep already does this for pause and close.
6. **Never lose data.** Keep transcript and audio, drain before closing, and leave the row reopenable (CLOSED_INCOMPLETE already is).
7. **Bound the drain.** A consultation left in DRAINING by a failed drain must still reach a terminal state, with the failure recorded. Auto-close covers this if drain failures do not refresh `lastActivityAt`; to be checked.
8. **Attribute and audit.** Record the actor as the system with a reason such as `auto_stop_stale`, in the existing WORM trail. Never attribute it to the clinician.
9. **Tell the clinician.** Show "stopped automatically" with the reason in the consultation, and notify the owner.
10. **Configure by tier.** Windows are settings resolved tenant then platform default, per the configuration rules. No literals.
11. **Measure.** Count auto-stops by reason and alert on a spike or on any row past the ceiling. A rising count means a client bug, not healthy cleanup.

Existing stuck rows need no separate migration: the new stage picks them up on its first run. Dry-run it first by logging what it would stop.

### C. Separate changes

1. **Transcript after refresh:** restore the selected consultation and read persisted transcripts without requiring a draft.
2. **Transcript editing and paste:** new feature, its own ticket.

### Layers, risk and tests

Layers: `apps/api` auth and consultation, `packages/applications` lifecycle and sweep, settings registry, `apps/admin-console` BFF and UI. Risk flags: authz, impersonation audit, PHI, config tier. Major tier, with separate gates after Phases 2 and 3.

First failing tests: a 401 while impersonating never replays as the operator (`hope-proxy.test.ts`; its existing recovery expectation changes); renewal refused for a disabled target or past the cap; a stale PAUSED row runs the same drain as a manual stop; a row with live audio is not stopped.

### Open questions

1. Are the proposed numbers right: 8 hour impersonation cap, 60 minutes paused before auto-stop, 4 hour recording ceiling?
2. Should an auto-stopped consultation generate its final note automatically, which spends inference on an abandoned session? Recommendation: yes, for any consultation with transcript content, since the note is what the clinician needs.

## Implementation Summary

**OD-5 (2026-11-06):** a platform admin must be able to change the limits from the admin console. All three are `global-kv`, `globalOnly` settings on the Settings Registry screen, and 0 turns off either auto-stop leg.

| Setting | Default |
|---|---|
| `auth.impersonation.maxSessionMinutes` | 480 |
| `consultation.state.pausedAutoStopMinutes` | 60 |
| `consultation.state.recordingMaxMinutes` | 240 |

- **New route** `POST auth/impersonate/renew`: called with the operator's token, carrying the act-as token. It re-checks every impersonation rule, keeps the original start time, caps the total length and writes a `USER_IMPERSONATION_RENEWED` forced audit row. All five API artifacts are regenerated.
- **BFF:** a 401 while impersonating renews and retries as the same target. If renewal is refused, impersonation ends with `IMPERSONATION_EXPIRED` and the request is not replayed as the operator (`apps/admin-console/src/server/impersonation.ts`, `hope-proxy.ts`). The session heartbeat also renews.
- **Shared stop:** `stopAndDrain` (`packages/applications/src/services/consultation/lifecycle/stop-and-drain.ts`) now serves both stop routes and the sweep.
- **Sweep:** `sweepAutoStop` stops stale PAUSED rows (`auto_stop_stale`) and overlong RECORDING rows (`auto_stop_max_duration`).

### Not done from the plan

- The banner shows no expiry or warning, and after a refused renewal it stays until the next page load. The clinician gets the error message instead.
- Auto-stop has no clinician-facing message or notification, and no metric or alert. The reason is recorded on the transition and logged.
- No log-only dry run for the first sweep.
- `stream-ticket` does not renew on a 401; it relies on the heartbeat. With the 15m tenant-admin token, a stream could fail between heartbeats.
- A clinician-paused consultation is also stopped after 60 idle minutes.
- Section C (transcript after refresh, transcript editing) remains separate.

### Gates

- Stage ②: `vitest related` 19864 passed, 6 failed, 12 files failed, all in `packages/stt`, which this change does not touch (see the report). API `tsc --noEmit` clean; API lint 0 errors; BFF tests 71 passed.
- RED seen: both new proxy tests fail on the old `hope-proxy.ts` (`Tests 2 failed | 18 passed`). The sweep and renewal tests were written with the code, so their RED was not observed.
- E2E on the test stack, 2026-11-06: `task-776`, `user-impersonation`, `auth-advanced`, `task-950-consultation-identity`, `task-972-consultation-finish-plane`, `task-932-settings-visibility`: 189 passed. New `bug-103-impersonation-renewal.spec.ts`: 6 passed, with a token that had really expired.
- Console on the test stack, 2026-11-06: all three limits appear on Settings Registry with their defaults, and editing `consultation.state.pausedAutoStopMinutes` to 75 saved at system scope. No console errors.
- NOT RUN: the BFF renew-and-retry in a browser session, Stop on a real recording, the sweep against live rows, the full stage ③ command. `packages/stt` failures in the worktree are unexplained.

## Follow-up (2026-11-11): post-deploy log review and identity switch during a recording

### What the dev-cluster logs show (Loki, `hope-v2-dev`, `app=hope-api`, 2026-11-04 → 2026-11-11 UTC)

- **The renewal works.** The 15-minute heartbeat renews the act-as token for hours (e.g. 2026-11-06 04:12–10:26 UTC, every call 200). No 401 falls back to the operator any more. The 84 Stop 403s on 2026-11-05 all came from a build without the renew route.
- **Long real recording verified.** 2026-11-11: impersonation 09:51:30 UTC, `recording/start` 10:09:29 as the doctor, renewals 10:05 / 10:20 / 10:35 / 10:50 (all 200), `recording/stop` 10:39:36 **200 as the doctor** after 30 minutes, longer than the token's lifetime. This closes the "Stop on a real recording" NOT RUN item above.
- **A remaining failure, with a different cause.** Three Stop 403s after the fix (2026-11-06 04:28:43 and 20:50:32, 2026-11-07 00:22:17 UTC). Each came 3–12 s after a `POST auth/revoke-impersonation` sent with the doctor's token about a minute into a live recording, with no failed renewal before it. That is the operator clicking "Stop acting" (persona control) or "Revoke impersonation" (global banner). The recording screen did not react: the recording kept running, its Stop went out with the operator's bearer (`userId` 70000000-…0001, `SEED_USER_IDS.SUPER_ADMIN`) and was refused. The screen also kept reading the consultation: about 65 "You do not have access to this consultation" 403s on 2026-11-09/10, each within a second of a "Stop acting" click.
- Also seen, not changed here: one renewal refused on 2026-11-09 08:00 UTC by the 480-minute cap (by design); a `GET auth/impersonate/status` 404 that no code in this repo sends; three `auth/refresh` 401 "Invalid refresh token" on 2026-11-10 14:36/14:59 UTC with no impersonation active (two in the same millisecond, which suggests two tabs rotating a single-use token).

### Fix (approved by the owner in chat, 2026-11-11)

- `apps/admin-console/src/shared/auth/identity-switch-guard.ts` (new): screens register `beforeSwitch` (finish work owned by the current identity; false blocks the switch) and `afterSwitch` (drop that identity's state).
- `persona-control.tsx` ("Stop acting" and switching to another user) and `session-banners.tsx` ("Revoke impersonation") call `prepareIdentitySwitch()` before the BFF call. If it fails they show an error and do not switch. After a successful switch they call `completeIdentitySwitch()` before the query cache is refetched.
- `consultation-demo-screen.tsx`: while a consultation is RECORDING, `beforeSwitch` runs the screen's own Stop as the current identity. `handleStop` now returns whether the stop succeeded. `afterSwitch` deselects the consultation synchronously (`flushSync`), so its queries are disabled before the refetch.

### Gates (2026-11-11)

- RED seen: guard module missing; then 5 button tests failing on behaviour (`Tests 5 failed | 29 passed`); then 3 screen tests failing (`Tests 3 failed | 1 passed`). The deselect test was also confirmed RED with `afterSwitch` disabled.
- Stage ②: `vitest related` over the four changed source files, `Test Files 9 passed (9)`, `Tests 184 passed (184)`; `pnpm typecheck` (admin-console) clean; `eslint` on the 8 changed files, 0 problems.
- NOT RUN: a browser check on a live recording (needs a working microphone stream and the dev stack), and stage ③. Not committed, not deployed.

## Change History

- 2026-11-05: Ticket created from the GitHub issue audit.
- 2026-11-06: Root cause confirmed from cluster logs and code: impersonation token expiry and silent downgrade to the operator. Fix proposed, awaiting decision.
- 2026-11-06: Owner decisions OD-1 to OD-4 recorded; renewal and auto-stop design proposed.
- 2026-11-06: Implemented on `agent/bug-103-impersonation-renewal` (OD-1 to OD-5), committed on that branch.
- 2026-11-06: Merged to `dev-2.3`. Added the renewal e2e spec and recorded the e2e and console results.
- 2026-11-11: Dev-cluster log review: renewal confirmed working, including a 30-minute impersonated recording. Remaining Stop 403s traced to ending the impersonation during a live recording. Added the identity-switch guard (console only).
