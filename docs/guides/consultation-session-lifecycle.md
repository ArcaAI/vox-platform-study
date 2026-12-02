# Consultation Session Lifecycle

How a HOPE consultation moves from "open" to "done", what your integration sends at each step, and
what happens when nobody finishes it. For **tenant admins** who configure the behaviour and for
**integration engineers** who drive it from an EMR, a clinical app or a server.

Last verified: 2026-11-30 against `hope-v2@9454ba28f`. Sources of truth: the vocabulary
([`CONSULTATION_STATUSES`](../../packages/types/src/consultation-lifecycle.ts)), the transition matrix
(`CONSULTATION_TRANSITIONS` in [`ConsultationEntity`](../../packages/domains/src/entities/generated/core/ConsultationEntity.ts)),
the routes ([`ConsultationController`](../../apps/api/src/modules/consultation/consultation.controller.ts)) and the settings
([`CONSULTATION_AUTO_CLOSE_KEY`](../../packages/applications/src/services/settings-registry/descriptors/consultation-lifecycle.descriptors.ts),
[`CONSULTATION_GATE_DEFAULTS`](../../packages/applications/src/services/consultation/consultation-gates.constants.ts)).

See also: [Client-side Development & Integration Guide](client-integration-guide.md) (the SDK
calls in full) · [Tenant Admin User Guide](tenant-admin-user-guide.md) (the console).

Contents: [Two fields: where it is, what the platform is doing](#1-two-fields-where-it-is-what-the-platform-is-doing) · [The commands](#2-the-commands) · [Following a consultation](#3-following-a-consultation) · [When the note is written](#4-when-the-note-is-written) · [Timers and settings](#5-timers-and-settings) · [Troubleshooting](#6-troubleshooting)

---

## 1. Two fields: where it is, what the platform is doing

A consultation carries **seven statuses** — where it is — and an orthogonal **`processing`** marker —
what the platform is doing in the background. Background work never changes `status`.

```mermaid
stateDiagram-v2
    [*] --> OPEN: open()
    OPEN --> RECORDING: start
    RECORDING --> PAUSED: pause
    PAUSED --> RECORDING: start (resume)
    RECORDING --> STOPPED: stop
    PAUSED --> STOPPED: stop
    STOPPED --> RECORDING: start (same encounter)
    STOPPED --> OPEN: open() again (next encounter)
    STOPPED --> APPROVED: approve
    APPROVED --> CLOSED_COMPLETE: close
    OPEN --> CLOSED_INCOMPLETE: close / auto-close
    RECORDING --> CLOSED_INCOMPLETE: close / auto-close
    PAUSED --> CLOSED_INCOMPLETE: close / auto-close
    STOPPED --> CLOSED_INCOMPLETE: close / auto-close
    CLOSED_INCOMPLETE --> OPEN: reopen
    CLOSED_INCOMPLETE --> CLOSED_COMPLETE: approve (late sign-off)
    CLOSED_COMPLETE --> OPEN: reopen (only if the tenant allows it)
```

Any pair not in the picture is refused with **409 `CONSULTATION_TRANSITION_ILLEGAL`**. A repeat of
the state you are already in (a second `stop`, `approve` on an approved consultation, `close` on a
closed one) is an idempotent no-op, so a retry never fails.

| Status              | Meaning                                                                          |
| ------------------- | -------------------------------------------------------------------------------- |
| `OPEN`              | Exists; nothing is being captured. Also the state after a reopen or a new encounter |
| `RECORDING`         | Audio is being captured and the live note is being written                       |
| `PAUSED`            | Capture paused; the transcript so far was flushed                                |
| `STOPPED`           | Capture ended; the transcript is finalized and the note is produced or awaited   |
| `APPROVED`          | A clinician signed the record; content is locked                                 |
| `CLOSED_COMPLETE`   | Closed after approval (`closedReason: APPROVED`)                                 |
| `CLOSED_INCOMPLETE` | Closed without approval (`closedReason: AUTO` or `MANUAL`)                       |

`processing` is one of `IDLE`, `FINALIZING_TRANSCRIPT`, `SUMMARIZING`, `PROCESSING_ATTACHMENT`,
`AWAITING_REVIEW`, `FAILED`, with a free-text `processingReason` on `IDLE`, `AWAITING_REVIEW` and
`FAILED`. The reasons you branch on:

| `status` + `processing` + `processingReason`            | Meaning                                                                     |
| ------------------------------------------------------- | --------------------------------------------------------------------------- |
| `STOPPED` + `FINALIZING_TRANSCRIPT`                     | The final transcript is being rebuilt                                       |
| `STOPPED` + `IDLE` + `TRANSCRIPT_READY`                 | Transcript is final, **no note requested yet** (manual trigger, section 4)  |
| `STOPPED` + `SUMMARIZING`                               | The note is being written                                                   |
| `STOPPED` + `IDLE` + `NOTE_READY`                       | The note is written and readable                                            |
| `STOPPED` + `AWAITING_REVIEW`                           | A note exists but a human must look (coverage gaps or an escalation)        |
| `PAUSED` + `AWAITING_REVIEW` + `GUARDRAIL_HOLD` / `EGRESS_REDACTION_UNAVAILABLE` | A resumable hold: a guardrail blocked content, or patient details could not be protected before a cloud call. Never "ready" |

"Is the note ready" is never a status. Use `isNoteReady(state)` from `@arcaai/types` (mirrored in
`@arcaai/vox-node`) — `STOPPED` with `IDLE` + `NOTE_READY`, or `AWAITING_REVIEW` that is not a hold —
instead of inferring it from `status`. `approve` is refused while `processing` is
`FINALIZING_TRANSCRIPT` or `SUMMARIZING` (409 `CONSULTATION_PROCESSING_IN_FLIGHT`).

> **Send `X-Hope-Lifecycle: 2`.** Without it the gateway projects `status` onto the pre-5.0 twelve
> values (`PRIMED`, `DRAINING`, `PENDING_REVIEW`, `SIGNED`, `TIMED_OUT`, …). Both SDKs send it on
> every lifecycle call (`ConsultationHandle` in `@arcaai/vox-node`, `useConsultation()` in
> `@arcaai/vox`); a hand-written client must send it itself. The twelve-value vocabulary is
> deprecated (`docs/operations/deprecation-register.md`, TASK-1045).

---

## 2. The commands

Capture commands move the recording; review commands move the record. Review commands are
`If-Match` verbs — the handle sends the version it last saw, and re-reads once on a stale `412`.

| Handle verb (`@arcaai/vox-node`) | Route                              | Legal from                                      | Result                                                                  |
| -------------------------------- | ---------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------- |
| `consultations.open(…)`          | `POST consultations/open`          | —; again on a `STOPPED` one                     | the consultation (get-or-create); on `STOPPED`, stages the next encounter |
| `start()`                        | `POST :id/start`                   | `OPEN`, `PAUSED`, `STOPPED`                     | `RECORDING`                                                             |
| `pause()`                        | `POST :id/pause`                   | `RECORDING`                                     | `PAUSED`                                                                |
| `stop()`                         | `POST :id/stop`                    | `RECORDING`, `PAUSED` (repeat on `STOPPED` polls) | `STOPPED`; waits for the final transcript by default                  |
| `generateSummary()`              | `POST :id/summary/async`           | `STOPPED`                                       | a queued job; `wait: true` also returns the note                        |
| `approve()`                      | `POST :id/approve` (`If-Match`)    | `STOPPED`; `CLOSED_INCOMPLETE` (late sign-off)  | `APPROVED`; from `CLOSED_INCOMPLETE` straight to `CLOSED_COMPLETE`      |
| `close()`                        | `POST :id/close` (`If-Match`)      | `APPROVED`; any of `OPEN`/`RECORDING`/`PAUSED`/`STOPPED` | `CLOSED_COMPLETE` / `CLOSED_INCOMPLETE`                        |
| `reopen()`                       | `POST :id/reopen` (`If-Match`)     | `CLOSED_INCOMPLETE`; `CLOSED_COMPLETE` if allowed | `OPEN` (clears the approval)                                          |

Notes that decide whether the call works:

- **`start` from `STOPPED` continues the same encounter.** To document a **new visit**, `open()` again
  instead. With the tenant setting *Stop is final* on, `start` after `stop` is refused (409
  `CONSULTATION_STOP_FINAL`); open again or reopen.
- **A text-only note** needs `start` (no `sessionId`), then `addContext({ type: 'TRANSCRIPT', … })`,
  then `stop`, then `generateSummary()`. `stop` on an `OPEN` consultation is a 409.
- **`approve` is one approval of the whole record**: every item's current version is pinned in an
  immutable snapshot and the final note is signed in the same act. It is not refused because of
  guardrail warnings — pass `acknowledgeGuardrailNotices: true` when your UI showed them, or
  `resolveHold` to resolve a hold and approve in one call.
- **`close()` before `approve()` closes incomplete.** A machine integration approves, then closes.
- **`clinicianUserId`**: a service account or API key must name the clinician on `approve`, `close`
  and `reopen` (a machine is never recorded as the clinician); a human caller omits it. A clinician
  outside the tenant is a 404.
- **Reopening an approved consultation** needs the tenant setting *Allow reopening a completed
  consultation* (409 `CONSULTATION_REOPEN_NOT_ALLOWED` otherwise). `reopenAllowed` on the
  consultation says which.
- **Exclusive capture** (tenant setting, off by default): while on, a `start` from a second tab or
  device is refused with 409 `CONSULTATION_CAPTURE_HELD`; retry with `start({ takeover: true })`.
  The loser's socket is closed with `4409 CAPTURE_TAKEN_OVER` and is never auto-resumed.

---

## 3. Following a consultation

- **Poll or hold the handle.** `handle.refresh()` re-reads; `handle.on('status', …)` subscribes
  lazily to `GET consultations/:id/events`.
- **`GET consultations/:id/events`** is SSE, replayable with `?since=<seq>`, and always speaks the
  seven-value vocabulary. Frames are state only, never content: `opened`, `encounter_appended`,
  `started`, `paused`, `stopped`, `transcript_final`, `processing_changed`, `approved`, `closed`,
  `reopened`. A `{"type":"heartbeat"}` frame keeps the connection alive and is not an event.
- **The row** carries `status`, `processing`, `processingReason`, `closedReason`, `closedAt`,
  `lastActivityAt`, `autoCloseAt`, `reopenCount`, `reopenAllowed`, `currentEncounterSeq`,
  `encounters`, `approval` and `version`. `autoCloseAt` is when the sweep will close it if nothing
  happens.
- The finish sequence from code is in [integration guide, chapter 7](client-integration-guide.md#7-stop-generate-approve-close).

---

## 4. When the note is written

After `stop`, the **note generation trigger** decides who starts the note:

| Mode           | What happens                                                                                              |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| `auto_on_stop` | The stop starts the note; `processing` goes `SUMMARIZING` then `IDLE` + `NOTE_READY`                       |
| `manual`       | The stop starts nothing. `processing` rests at `IDLE` + `TRANSCRIPT_READY` until `generateSummary()` runs |

The mode is stamped on the consultation when it is opened (`handle.summaryTrigger` =
`{ mode, source }`, `source` being `department`, `tenant`, `system` or `code-default`). A tenant admin
sets it per department (**Tenancy → Departments →** a department **→ Note generation trigger**:
*Manual*, *Automatic on stop*, or *Inherit*, which uses the tenant setting).
`handle.isAwaitingSummaryRequest()` is the test for "show the Generate button".
`generateSummary()` while capture is live is a 409 `CONSULTATION_NOT_STOPPED`; with nothing captured
for the current encounter it is a 409 `CONSULTATION_NO_ENCOUNTER_INPUT`. It takes **no transcript
text** (a body carrying `transcription` is a 400 `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED`) — the note is
built from what the consultation holds. It is refused once the consultation is `APPROVED`.

Starting to record again (`start` from `STOPPED`) re-opens the encounter; the next stop produces the
note over the whole visit and replaces the unsigned draft in place. A signed note is never replaced
automatically: `reopen()` first.

---

## 5. Timers and settings

Settings live in **Platform Ops → Settings registry**, category *Consultation Pipeline*. A **tenant**
admin can set the tenant-scoped ones for their tenant (resolution: tenant value → platform value →
code default; *Reset* returns to inheriting). The platform-scoped ones are platform-admin only.
A sweep runs on the cron `consultation.state.sessionTimeoutSweep.cron` (default every 15 minutes), so
every threshold below is honoured to the sweep's granularity.

| Setting (key)                                                         | Scope    | Default                | Effect                                                                                       |
| --------------------------------------------------------------------- | -------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| Consultation auto-close (`consultation.autoClose`)                    | tenant   | idle after 720 min (12 h) | Closes an untouched, non-closed consultation. `mode: "idle"` after `idleMinutes` (15–10 080) of no activity; `mode: "daily"` once the tenant clock passes `dailyAt` (`HH:mm` in `consultation.appointmentDay.timeZone`). An approved one closes complete, any other incomplete. The console edits it in hours or as a time of day |
| Allow reopening a completed consultation (`consultation.reopen.allowClosedComplete`) | tenant | off | Whether `CLOSED_COMPLETE` may be reopened. `CLOSED_INCOMPLETE` can always be |
| Exclusive capture (`consultation.capture.exclusive`)                  | tenant   | off                    | One live recording session at a time (see section 2)                                          |
| Stop is final (`consultation.capture.stopIsFinal`)                    | tenant   | off                    | `start` after `stop` is refused for the same encounter                                        |
| Recording auto-pause after (`consultation.state.recordingStaleMinutes`) | platform | 30 min               | A `RECORDING` consultation with no activity is paused (nothing stopped or lost)               |
| Paused recording auto-stop after (`consultation.state.pausedAutoStopMinutes`) | platform | 60 min (0 = off) | A paused one is stopped and drained as if the clinician pressed Stop                          |
| Maximum recording length (`consultation.state.recordingMaxMinutes`)   | platform | 240 min (0 = off)      | A recording running this long is stopped and drained                                          |
| Stop: final transcript wait (`consultation.stop.finalTranscriptTimeoutSeconds`) | platform | 30 s (5–120)  | How long `stop` waits before answering with the transcript still pending                      |
| Exclusive capture lease (`consultation.capture.leaseSeconds`)         | platform | 180 s (20–300)         | How long a capture lease outlives its last renewal                                            |

The clinician-gate wait of the harness is derived from `idleMinutes`; the **Harness policy** screen
shows it read-only. A change applies to consultations evaluated by a later sweep.

**Retired settings.** `consultation.session.completionTimeoutMinutes`,
`consultation.state.sessionTimeoutMinutes`, `consultation.state.reviewTimeoutMinutes`,
`consultation.state.openTimeoutMinutes` and `consultation.state.requirePrimedBeforeRecording` are
marked *(Deprecated)* in the registry and are **no longer read** — `consultation.autoClose`
replaced the open, review, session and completion clocks. A late approval still signs a closed
consultation (`CLOSED_INCOMPLETE` → `CLOSED_COMPLETE`), and the clinician can reopen it.

By API (admin plane: a tenant admin's session, or a service account with `svc:admin:settings:manage`):

```http
GET    /api/v1/admin/settings/registry/consultation.autoClose?scope=tenant
PUT    /api/v1/admin/settings/registry/consultation.autoClose
       { "value": { "mode": "idle", "idleMinutes": 480, "dailyAt": null }, "scope": "tenant" }
       # If-Match: the version from the GET, once a value exists
DELETE /api/v1/admin/settings/registry/consultation.autoClose?scope=tenant   # follow the platform default again
```

---

## 6. Troubleshooting

| Symptom                                                                 | Cause                                                                                  | What to do                                                                                             |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Consultations end up `CLOSED_INCOMPLETE` without anyone closing them    | Auto-close fired (`closedReason: AUTO`) before anyone approved                          | Make the clinician's sign-off call `approve`; lengthen `consultation.autoClose`; a late `approve` still signs |
| `approve` answers 409 `CONSULTATION_PROCESSING_IN_FLIGHT`               | The transcript is finalizing or the note is being written                              | Wait for `processing` `IDLE` (`isNoteReady`), then retry                                               |
| `approve` / `close` answers 409 `CONSULTATION_TRANSITION_ILLEGAL`       | Wrong status (for example `approve` while still `RECORDING`)                           | `stop` first; `close` on a closed consultation is a no-op, not an error                                 |
| Status values like `PENDING_REVIEW` or `SIGNED` appear                  | The client did not send `X-Hope-Lifecycle: 2`                                          | Use the SDK handle, or send the header                                                                  |
| The note never starts after `stop`                                      | The department/tenant trigger is `manual`                                              | Call `generateSummary()` when `isAwaitingSummaryRequest()` is true                                      |
| `generateSummary` answers 409 `CONSULTATION_NOT_STOPPED`                | Capture is still live                                                                  | `stop` first                                                                                            |
| `start` answers 409 `CONSULTATION_CAPTURE_HELD`                         | Exclusive capture is on and another session holds it                                   | Stop the other session, wait for its lease, or `start({ takeover: true })`                              |
| `start` answers 409 `CONSULTATION_STOP_FINAL`                           | *Stop is final* is on                                                                  | `open()` again for a new encounter, or `reopen()`                                                       |
| `start` answers 409 `CONSULTATION_NOT_RECORDABLE`                       | The consultation is `APPROVED` or closed                                               | `reopen()` it, or open a new consultation                                                               |
| `reopen` answers 409 `CONSULTATION_REOPEN_NOT_ALLOWED`                  | The consultation is `CLOSED_COMPLETE` and the tenant does not allow reopening           | A tenant admin enables *Allow reopening a completed consultation*, or open a new consultation           |
| `412` on `approve`/`close`/`reopen`; `428` if `If-Match` is missing     | Stale or missing version                                                               | Re-read the consultation and retry (the SDK handle does this once)                                      |
| The final note misses what was said after a resume                      | The note is regenerated when the **resumed recording stops**                           | `stop`, then read the latest note after processing returns to `IDLE`                                    |
