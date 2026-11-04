# TASK-1143 — Consultation live monitor and session detail

| Field | Value |
|---|---|
| Status | Review |
| Type | feature |
| Tier | Major. Risk flags: tenancy and authz, PHI, public API routes, config tier |
| Branch | `task-1143`, off `dev-2.3`; merge target confirmed with the owner before merging |
| Design source | HOPE Platform Designs, Clinical page, "Live monitoring and session detail": https://claude.ai/artifact/HKEpqiKxZPZvMbByQQqQSH, `~/agent-hub/designs/hope-v2/platform-console/` |
| Design review | `~/agent-hub/designs/hope-v2/platform-console/REVIEW.md` |

## Requirement Analysis

An admin must be able to watch a tenant's consultation sessions as they happen, and open any session to see its timeline, play its recording, and read its full context: attachments, encounter recaps and the final summary.

### Acceptance criteria

**Live monitor**
- **AC-1 Active sessions.** Given a tenant admin, when they open Consultations > Live, then they see every non-terminal session of the working tenant, grouped as needs attention, in session and after the session.
- **AC-2 Realtime.** Given the Live view is open, when a session in the tenant changes state, then its row and the change feed update without a page reload or polling.
- **AC-3 Tenant isolation.** Given a session in tenant B, when an admin of tenant A is subscribed, then no frame for it arrives; a cross-tenant ticket or id answers 404.
- **AC-4 State only.** Given any frame on the tenant stream, then it carries state and ids only, never names or clinical text.
- **AC-5 Reconnect.** Given a dropped connection, then the page says how old its data is, reconnects with the last `seq`, replays what it missed, and re-reads the list when the buffer cannot cover the gap.
- **AC-6 Pause.** Given updates are paused, when changes arrive, then rows do not move, the waiting count rises, and resuming applies them in order.
- **AC-7 Silent session.** Given a RECORDING session with no finalized transcript segment for longer than the configured threshold, then it moves to needs attention with that reason, and returns when segments resume.
- **AC-8 Hide names.** Given "Hide patient names", then names become initials in the rows and the feed, for that viewer only.

**Session detail**
- **AC-9 Timeline.** Given a consultation, when the Timeline tab opens, then lifecycle moves, processing moves, attachments, notes, recaps, guardrail items and approvals appear in time order, grouped by encounter, each with its actor.
- **AC-10 Timeline and recording.** Given an event inside a recorded part, then it shows its recording offset and "Play from" seeks there.
- **AC-11 Playback access.** Given a tenant admin or super admin, when they open a recording, then they get its parts through an admin route; any other role gets 403 and a cross-tenant id gets 404.
- **AC-12 Playback audit.** Given a recording is opened, then one audit row records who, which consultation and which parts, with no content.
- **AC-13 Playback failures.** Given a part with `url: null`, then that part is marked, playback skips it and its transcript stays readable. Given an expired link, then a new one is fetched and playback continues from the same position. Given no audio, then the "no recording" state shows.
- **AC-14 Transcript sync.** Given playback, then the current segment is marked; selecting a segment seeks to it; search filters segments; "Follow playback" keeps the current one in view without moving the page.
- **AC-15 Live transcript.** Given a tenant admin opens a RECORDING session, then finalized segments appear as they are produced, shown by default (OD-1).
- **AC-16 Live transcript audit.** Given that stream opens, then one audit row records the reader and consultation, with no content.
- **AC-17 Context.** Given a consultation, when the Context tab opens, then the final summary, encounter recaps, pre-summary, case note, structured fields and attachments are each readable there, and every read is audited.
- **AC-18 Source time.** Given a summary claim citing a segment, then it shows that segment's time and plays it. A claim with no source says so, on a signed note too.
- **AC-19 Attachments.** Given an attachment, then its kind, encounter, status and failure reason show. A READY file can be previewed and opened, and opening is audited.
- **AC-20 Encounters tab removed.** Given an old link with `?tab=encounters`, then the Timeline tab opens (OD-3).
- **AC-21 Quality.** Given the new screens, then they pass in both themes and at WCAG 2.2 AA: keyboard seek, polite announcements for state changes, no motion under `prefers-reduced-motion`.

### Out of scope
- Cross-tenant monitoring: one working tenant at a time, as the design's "no working tenant" state shows.
- Any action on a live session. The monitor is read-only.
- Per-microphone audio. `AudioRecording` has one mixed recording per part.
- Recording retention. No retention field exists, and that policy is a separate question.
- Stored waveform peaks (OD-5).
- The `-Responsive` boards for these screens, which still show the earlier design.

### Assumptions
- `TranscriptSegment.t0Ms` and `t1Ms` can be placed on the consultation-wide recording timeline using the part's `startMs`. To be proved first in lane L-READ; the player and AC-18 depend on it.
- Finalized segments are stored while recording is in progress (`transcript-record.service.ts:177`, `ingestSegments`). To be proved in lane L-READ; AC-7 and AC-15 depend on it.

### Open questions (each changes the design; recommended answer first)
- **Q1 Who may use these screens?** Recommended: super admin and tenant admin only, matching the admin history service (`consultation-history.service.ts:93`). Department admins would need a new department-scoped filter on the stream.
- **Q2 Waveform?** Recommended: a plain track with event markers now, and peaks as a follow-up. The design's bars are placeholders, and no peaks are stored.
- **Q3 Silent-session threshold?** Recommended: a registered tenant setting defaulting through SYSTEM to 3 minutes, per the configuration rules. It is not a literal in code.
- **Q4 Live transcript content?** Recommended: finalized segments only. Partials change as they are spoken and would be audited as if final.
- **Q5 Audit granularity for streams?** Recommended: one row per stream opened, not per line.

## Current State Evaluation

Checked in code on 2026-11-04. Paths under `apps/api/src/modules/` unless stated.

| Need | What exists | Gap |
|---|---|---|
| Tenant live feed | Per-consultation SSE `consultation/consultation-lifecycle-events.controller.ts:25`. Requires `consultation:session:write`. The publisher appends to a replay list and publishes on `consultation:lifecycle:<id>` atomically (`packages/applications/src/services/consultation/lifecycle/lifecycle-event.publisher.ts:34,52-56`) | No tenant channel, no tenant replay buffer, no read-scoped route. `@StreamScope` and `@TenantOwnedResource` are keyed on a consultation id |
| Active-session list | `GET admin/consultations` filters by one `status` and one `processing` (`consultation/admin-consultation.controller.ts:80-92`) | No multi-status "active" filter |
| Stream auth from the console | `POST /api/v1/auth/stream-ticket`, BFF route `apps/admin-console/src/app/api/auth/stream-ticket/route.ts` | The new tenant scope must be accepted and checked |
| Timeline | **Mostly exists.** `GET admin/consultations/:id/activity` merges items, encounters, approvals, feedback and durable lifecycle rows from the audit log (`consultation-history.service.ts:269-280`, mapper `:141`). Kinds include `ATTACHMENT` and `RECORDING` (`packages/types/src/consultation-lifecycle.ts:456`) | `processing_changed` and `transcript_final` are left out on purpose (mapper `:138`). No recording offset on entries. Attachment rows: confirm they cover failed uploads |
| Recording | `GET consultations/:id/recording` returns parts with `startMs`, `durationMs`, `url`, `expiresAt` (`consultation/consultation.controller.ts:1431`) | Business-plane route using `verifyConsultationAccess`. No admin route, and it does not audit the read |
| Read audit | Pattern exists: `ResourceViewed` with `forceAuditLog: true`, ids and counts only (`consultation-history.service.ts:962`) | Not called for recordings, attachments' file access or live transcript |
| Transcript | `TranscriptSegment` has `t0Ms`, `t1Ms`, `speaker`, `idx`. `TRANSCRIPT_SEGMENT` is an activity kind | No read shaped for a player. No admin live stream. `stt:result:<sessionId>` carries raw STT frames and is not the source to expose |
| Silent-session signal | None in the schema | Derive from the newest segment time, with a setting descriptor under `packages/applications/src/services/settings-registry/descriptors/` |
| Attachments | `GET consultations/:id/attachments` and `/:attachmentId`, class scope `consultation:session:write` (`consultation/consultation-attachment.controller.ts:48,129,140`) | No admin read route |
| Recaps and notes | `consultations/:id/encounters/:seq/recap`, admin item versions, coverage gaps | Confirm an admin read exists for every recap |
| Source time | `citationsMap` carries `segmentId` (`apps/admin-console/src/features/consultation-review/api/types.ts:12-13`), provenance at `consultation/consultation.controller.ts:2658` | Resolve segment id to time |
| Console | `/consultations`, `/consultations/[id]` with tabs at `apps/admin-console/src/features/consultations/components/activity/consultation-activity-screen.tsx:81`. `Timeline` exists in `@arcaai/ui`. No player | Live view, player, Recording and Context tabs; remove `encounters-tab.tsx` |

## Implementation Plan

Nothing here starts before approval. Phase gates: this README's plan, then Q1 to Q5 answered and recorded below.

### Slices, each shippable on its own
1. **Detail, read-only:** Timeline upgrade, Recording tab, Context tab, Encounters removal. Delivers requirement 2.
2. **Live monitor:** tenant stream, active list, Live view. Delivers requirement 1.
3. **Live session:** live transcript and the running-session view.

Slice 1 comes first: it has the fewest unknowns and proves the two assumptions the later slices need.

### Lanes (worktrees off the active branch; one writer per file)
| Lane | Owns | Output |
|---|---|---|
| L-READ | `consultation-history/` admin controller and `packages/applications/src/services/consultation/history/**` | Admin recording, attachment and recap reads, segment read with timeline offsets, offsets on activity entries, read audits |
| L-STREAM | `lifecycle-event.publisher.ts`, new `consultation/admin-consultation-live.controller.ts`, stream-ticket scope | Tenant channel and replay, active list filter, silent-session derivation and setting |
| L-LIVETX | `transcript-record/**`, new admin transcript stream route | Finalized-segment stream, audited on open |
| L-UI-DETAIL | `apps/admin-console/src/features/consultations/components/activity/**` | Player, Timeline, Recording, Context; `encounters-tab.tsx` deleted |
| L-UI-LIVE | new `apps/admin-console/src/features/consultations/live/**`, `consultations-screen.tsx` tabs | Live view and running-session view |

Merge order: L-READ, L-UI-DETAIL, then L-STREAM, L-UI-LIVE, then L-LIVETX. The contract each UI lane builds on is frozen in `@arcaai/types` by its API lane first. The orchestrator owns merges, `pnpm install`, DB commands and the generated artifacts.

### File order
No schema change is expected: audit rows and settings use existing tables. If L-READ disproves an assumption and a column is needed, the plan returns for approval. Then: Services, then API, then console, per the layer chain.

### Test list (one failing test first per criterion)
| AC | Layer | Test |
|---|---|---|
| AC-1, AC-7 | Unit, applications | Active-list filter; silent derivation below, at and above the threshold; threshold cascades tenant then SYSTEM |
| AC-2, AC-4 | Unit, applications | Publisher writes the tenant channel atomically with the consultation one; frame has no name or text fields |
| AC-3 | E2E | New `consultation-live-cross-tenant.spec.ts`: ticket and frames isolated, 404-over-403 |
| AC-5, AC-6, AC-8 | Unit, console | Live hook: replay from `seq`, list re-read on gap, pause queue order, masked names |
| AC-9, AC-10 | Unit, applications | Processing moves included for the admin plane, business plane unchanged; offset set inside a part, absent outside |
| AC-11 | E2E | New admin routes in `task-776-route-authz-matrix.spec.ts`; cross-tenant in `consultation-history-cross-tenant.spec.ts` |
| AC-12, AC-16, AC-19 | Unit, applications | Audit row on read, ids and counts only; phrase scrub as in `task-776-audit-phi-scrub.spec.ts` |
| AC-13, AC-14 | Unit, console | Player: skip null part, re-sign on expiry at the same position, current segment, seek, search, follow |
| AC-15 | Integration | Segment ingested while recording reaches the stream; partials do not |
| AC-17, AC-18 | Unit, console and applications | Context sections render; segment id resolves to time; no-source claim labelled |
| AC-20 | Unit, console | `?tab=encounters` opens Timeline |
| AC-21 | Runtime | Both themes, axe, keyboard seek, reduced motion, per `13-nextjs-apps.md` quality gates |

### Test-impact map
| Existing test or artifact | Why it changes |
|---|---|
| `consultations/components/__tests__/consultation-activity-screen.task1045.test.tsx`, `consultation-activity-redesign.task1079.test.tsx`, `consultation-activity-master-detail.task1078.test.tsx`, `consultation-activity-guardrail.task1050.test.tsx` | Tab set changes, Encounters removed, Timeline row shape changes |
| `activity/__tests__/activity-item-row.task1059.test.tsx`, `consultation-header-meta.test.tsx` | Row and header layout |
| `consultations/components/__tests__/consultations-screen.test.tsx`, `consultations-screen.task1059.test.tsx` | New Live and All tabs |
| `consultation-activity-header-encounter.test.tsx`, `consultation-status-reason-encounter.test.tsx` | Check: both reference encounters; keep if they cover the header only |
| `packages/applications/src/services/webhook/__tests__/webhook-lifecycle-fanout.task1045.test.ts` | Must stay green: the tenant channel adds no second webhook |
| `apps/api/tests/e2e/consultation-lifecycle-task1045.spec.ts`, `consultation-history-cross-tenant.spec.ts`, `consultation-history-list-cross-tenant.spec.ts` | Extended, not weakened |
| `packages/types/src/__tests__/consultation-lifecycle.task1045.test.ts` | If the activity kinds or entry shape change |
| `apps/api/route-manifest.json`, `openapi.json`, portal, `packages/vox-node/src/resources/admin/**` | Regenerated together for new routes |

### Stage-③ gates this change requires
- `pnpm turbo run build lint typecheck test --filter=...[<base-branch>]`
- API routes: the affected e2e specs, the authz matrix, all five generated artifacts and their checks (`05-nestjs-api.md` §Definition of Done).
- Integration: `pnpm test:integration`.
- UI: `13-nextjs-apps.md` quality gates, runtime check in both themes, axe.
- Live proof: one real session from open to approval, watched on the monitor, then played back, per the owner's realistic e2e standard.

### Decisions
| Id | Date | By | Decision |
|---|---|---|---|
| OD-1 | 2026-11-04 | Owner | Admins may see the live transcript of a session in progress. Shown by default, the read audited |
| OD-2 | 2026-11-04 | Owner | Playback needs no stated reason. It is still logged |
| OD-3 | 2026-11-04 | Owner | Remove the Encounters tab; the Timeline and Context cover it |

| OD-4 | 2026-11-04 | Owner (Q1) | Super admin and tenant admin only |
| OD-5 | 2026-11-04 | Owner, investigated (Q2) | Speech-activity track, not an amplitude waveform. See below |
| OD-6 | 2026-11-04 | Owner (Q3) | Silent-session threshold is a registered tenant setting, 3 minutes through SYSTEM |
| OD-7 | 2026-11-04 | Owner (Q4) | Live transcript carries finalized segments only |
| OD-8 | 2026-11-04 | Owner (Q5) | One audit row per stream opened |

| OD-9 | 2026-11-04 | Orchestrator, for owner review | AC-8 not built. The data holds a patient id, no name, so rows show the masked id and there is nothing to hide |
| OD-10 | 2026-11-04 | Orchestrator, under OD-4 | Service accounts are refused on the live routes and the six new detail routes |
| OD-11 | 2026-11-04 | Orchestrator, for owner review | No "Review evidence" link: the screen's API route does not exist on any ref, so it always says Not found. Follow-up |

### OD-5: waveform investigation
The owner asked whether to show a waveform or a plain progress control.

- **Already in the repo, no new dependency:** `packages/ui/src/components/elevenlabs/waveform.tsx` (`Waveform` draws bars from `data: number[]`; `AudioScrubber` adds pointer seek), `elevenlabs/audio-player.tsx` (`AudioPlayerProvider`, and `AudioPlayerProgress` on the Radix slider with keyboard seek), `elevenlabs/scrub-bar.tsx`, `elevenlabs/transcript-viewer.tsx`. `AudioScrubber` has no keyboard handling, so it cannot be the only seek control (WCAG 2.2 AA).
- **Amplitude data is the cost:** browser decoding can exhaust memory on large files, and the wavesurfer.js maintainers point to pre-generated peaks for that case. Our recordings run 46 minutes and more, and no peaks are stored. Peaks would need a processing step and a migration.
- **What review products do:** Gong, Avoma, Ovida and Salesmate use a timeline that shows speakers or topics, with flagged moments as markers, and clicking text seeks. It answers "where should I listen?", which amplitude does not.

**Decision:** the seek control is the Radix slider, for keyboard and screen reader support. Behind it, `Waveform` draws bars computed from `TranscriptSegment` timing, showing when speech happened across each part, with event markers above. It needs no audio download and no stored data, and silence shows as silence. If real peaks are stored later, only the `data` array changes.

Sources: [wavesurfer.js discussion on large files](https://github.com/katspaugh/wavesurfer.js/discussions/3573), [wavesurfer.js README](https://cdn.jsdelivr.net/gh/katspaugh/wavesurfer.js@main/README.md), [Gong call page](https://help.gong.io/docs/review-what-happened-in-a-call), [Avoma playback](https://help.avoma.com/video-call-playback), [Ovida meeting review](https://ovida-knowledge-base.help.usepylon.com/articles/7878270074-what-s-on-the-meeting-review-page), [Salesmate call player](https://support.salesmate.io/hc/en-us/articles/40968230770073-Call-Transcription-Player).

### Plan approval
Approved 2026-11-04 by the owner, in chat, with lanes or subsessions as needed: "approve and go". Q1, Q3, Q4 and Q5 follow the recommendations. Q2 was investigated, as recorded above. The merge target is confirmed with the owner before merging into the active branch; lanes merge into `task-1143` until then.

## Implementation Summary

Status: merged into `dev-2.3` as `00d9dc3fc`, target confirmed by the owner on 2026-11-04. Awaiting the owner's closure; the NOT RUN items below still stand.

Post-merge stage ③, `pnpm turbo run build lint typecheck test --filter=...[HEAD^1]`, from the primary checkout:

- Run 1 at `00d9dc3fc`: 42 of 43 tasks passed. `@arcaai/applications#test` failed on one test of 23547: `audit-correlation.test.ts`, `TenantService.updateTenantConfigs`, "Test timed out in 30000ms", with load averages near 50. The merge changes nothing under `tenant/`, and the file then passed 3 of 3 runs alone in about 3 s.
- Run 2: `@arcaai/applications` 1798 files passed, 1 skipped; 23543 tests passed, 4 skipped. 30 of 30 tasks passed. Commits for TASK-1142 and TASK-1138 landed on `dev-2.3` during this run, so `HEAD^1` moved and the filter covered 13 fewer tasks. Those 13 passed in run 1.
- Not re-run after the merge: integration, e2e and artifact checks. The merged tree was identical to `task-1143`, whose only later commit is this README, so the evidence below carries over.

### What shipped
- **Live monitor:** `/consultations?view=live`. Active sessions in three groups, real-time feed, pause, reconnect from `seq`, silent-session and failed-workflow attention, role-gated tab.
- **Running session:** stage tracker, live transcript shown by default (OD-1), finished parts playable.
- **Session detail:** Timeline, Recording and Context tabs, a persistent player. Encounters tab removed (OD-3).
- **API:** `admin/consultations/live`, `live/events`, `:id/transcript/live`, `:id/recording`, `:id/transcript`, `:id/attachments`, `:id/attachments/:attachmentId`, `:id/encounters/:seq/recap`, `:id/notes/:noteId/provenance`. No schema change. Setting `consultation.live.silentAfterSeconds`, 180 through SYSTEM.

### Defect found and fixed: recordings could not be saved
`POST internal/stt/audio-records` failed with `Unknown argument version` because `AudioRecordingEntityMapper` passed base fields the table lacks (`version`, `updatedAt`, `createdBy`, `updatedBy`). It is the only writer of the recording manifest, and `ContextService.addAudioRecording` shared the failure. By code reading it has failed since 2026-03-21 (`d10c1775b`); old commits were not run. Fixed in the mapper with no migration.

### Assumptions
Both held. `t0Ms` is session-relative on `TranscriptSegment`; the mapping is `part.startMs + (t0Ms - job.recordingOffsetMs)`, which matters for capture groups. Finalized segments are stored during recording, within about 1.5 s of an utterance closing.

### Gate evidence (2026-11-04, head before this README commit `7fbce2ae6`)
```
turbo build lint typecheck test --filter=...[dev-2.3] --filter=!@arcaai/ui   Tasks: 43 successful, 43 total
pnpm test:integration     Test Files 15 passed | 2 skipped (17); Tests 139 passed | 33 skipped (172)
playwright (authz matrix, PHI scrub, live and history cross-tenant, lifecycle, session detail)   55 passed, 1 skipped
api:openapi:check   OK; api:portal:check   no drift; vox-node gen:admin:check   no drift
real routes: 2 parts saved, admin recording 200, both signed links GET 200
```
Console suite, last run before the final merge: 722 files, 6422 tests passed. Accessibility: axe 0 violations in both themes on Live, paused, detail, player and running view, fixture only.

Real gateway browser pass, PASS: live SSE, silent attention at a lowered threshold, pause and reconnect, roles, running session with live transcript and close, Timeline and Play from, real audio with seek, search and keyboard, re-sign, attachment open, audit rows with no text or file names, `?tab=encounters`, both themes, 390 wide.

### NOT RUN
- A real clinical session with STT, Text and Harness: those services and the dev stack were not running, so segments and media went through the real internal routes with compressed timing.
- A failed governing run end to end, encounter recaps and cited source times in the browser: they need Harness. Unit tests only.
- Live-in-browser replay of the last fixes to player resume and `online` recovery on a real gateway: unit tests and a fixture.
- No-webhook-on-read end to end: 0 subscriptions in the test DB. Unit test only.

### Known behaviour
Opening Timeline reads `recording`, which writes one audit row without Play being pressed: the row means links were issued, not that someone listened.

### Follow-ups
1. Consultation review screen has no API route, and nothing links to it. Needs a new audited route, or the client re-pointed at provenance and transcript.
2. `redisSubscriber.service.ts:85` stops retrying after about 1.2 s with no re-init: a longer Redis outage leaves that process unable to subscribe until restart, which affects these streams. Fixed by TASK-1145.
3. Patient names on the monitor (`patientDisplay`, TASK-1104), then AC-8.
4. Pre-existing `consultation_history_read` still fires webhooks; per-consultation stream drops lowered `seq`; a superseding RUNNING run sends no frame.
5. `TranscriptionJob` has no `updatedBy` column; a tracked update would fail.
6. Next-step banner; `entryActor` and agent names show humanised slugs; `consultations-screen.tsx:214` shows `doctorId`; the hold banner button clips at 320 wide.
7. `-Responsive` boards still show the earlier screens.

## Change History

| Date | Change |
|---|---|
| 2026-11-04 | Ticket drafted from the approved direction on the design boards |
| 2026-11-04 | Plan approved. Five lanes built. Three independent reviews, then two fix lanes. Browser pass on a real gateway found the recording writer defect, the dead review route and a playback resume bug; all handled |
| 2026-11-04 | Owner confirmed the target. Merged into `dev-2.3` as `00d9dc3fc`; post-merge gates passed, one timeout under load re-run. Status Review |
