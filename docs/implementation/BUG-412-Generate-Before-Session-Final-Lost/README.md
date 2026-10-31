# BUG-412 — Generate clicked before the STT session final is silently lost; its job stays RUNNING

- **Status:** Pending
- **Type:** bugfix
- **Source:** Found during the local reproduction of BUG-009 on 2026-10-31 (no GitHub issue yet). Local-only number.
- **Severity:** High. The clinician's explicit Generate does nothing, and the UI is told it is running. No error ever surfaces.
- **Related:** BUG-009 (where it was found), BUG-066 (streaming session drops; a dropped session never delivers its final), TASK-1092 (N2/N3/N4 encounter re-finalisation), TASK-1101 (summary trigger mode)

## Requirement Analysis

Expected: after Stop, clicking Generate always ends in a note or a visible failure, whether or not the STT session final has arrived. The ALaaS PRD (`ALaaSDocs/docs/technical/07-note-generation.md`) makes `DECOUPLED` the default: Stop never generates, and the click is the only trigger. A click must not be absorbed by a stop-path generation that this mode never runs.

Actual (reproduced locally):

1. Stop on a governed consultation. The STT final has not arrived yet, so there is no `FULL_TRANSCRIPT`, while `segmentSeqHead > 0`.
2. `POST consultations/:id/summary/async` returns **201** with a `harness-doc-…` jobId.
3. Gateway log: "Note request joins the stop — its session final has not folded the new speech into the transcript yet" (`lane=governed`).
4. The final then arrives. Gateway log: "Governed session final (FULL_TRANSCRIPT) — left to the encounter re-finalisation". Nothing runs.
5. `GET consultations/jobs/:jobId` reports `RUNNING`, `progress 10` indefinitely; three such clicks were lost. A Generate sent AFTER the final completes normally (~30 s).

## Current State Evaluation

- `packages/applications/src/services/consultation/workflow-dispatch/encounter-refinalize.ts:51` `transcriptFinalPending` returns `true` when there is no `FULL_TRANSCRIPT` item (`if (!item) return true`), or when `segmentSeqHead` > the item's `segmentCount`.
- `…/workflow-dispatch/encounter-refinalize.service.ts:283-295`: for `trigger === 'explicit'` on a `STOPPED` consultation with a pending final, the request returns `{ kind: 'coalesced', jobId: null }`. It assumes "the stop path owns that generation".
- The stop path does not generate in this configuration:
  - `NoteGenerationService` logs "Legacy auto-summary stood down — a tenant-authored workflow governs this consultation".
  - `ConsultationEventHandler` logs "Auto-summary disabled — skipping pipeline", and on the final, "left to the encounter re-finalisation".
  - No re-finalisation was recorded for a request that was coalesced earlier.
- The job registry still registers a job for the coalesced request ("Registered harness note-generation job" right after the join), so the client polls a job nothing will ever finish.
- Not yet read: what the re-finalisation does on a `governed` session final, and whether it is meant to pick up a coalesced explicit request. Some marker is needed for that, and none was found in the logs.

## Hypotheses

- **H1 (high):** "coalesce into the stop" is only correct when the stop path will generate (auto-summary on). In DECOUPLED or governed mode nothing owns the generation, and the request is dropped.
- **H2 (medium):** the session-final handler is meant to run a pending explicit request, but the coalesce path records no pending marker for it, unlike the section-regenerate queue (`queueSectionRegenerate`, TASK-1092 N4).
- **H3 (low):** the registered job should not exist for a coalesced request; it was meant to be attached to the stop's job id, which is `null` here.

## Implementation Plan

TDD, layer order Services > API.

1. Unit test, `encounter-refinalize.service`: governed, auto-summary off, STOPPED, no `FULL_TRANSCRIPT`, explicit request. Expect it NOT to be dropped: either recorded as pending and run when the final arrives, or run against the segments with a `coverage: unchecked` marker (TASK-1092 N3 already covers a note written before the final).
2. Unit test, session-final handler: a pending explicit request recorded in step 1 is generated exactly once when the final lands, and that job completes.
3. Job registry test: a coalesced request never returns a job that cannot complete. It must return the job that will run, or fail fast.
4. Timeout guard: if the final never arrives (BUG-066), the pending request runs on the segments after a bounded wait, or fails the job with a named error. No permanent `RUNNING`.
5. **OD-1 decided (owner, 2026-10-31): wait, bounded.**
   - An explicit Generate before the final is recorded as pending, and it runs exactly once when the final arrives.
   - If the final has not arrived within a bounded timeout, it runs on the live segments, marked `coverage: unchecked` (the TASK-1092 N3 path).
   - It never hangs.
   - The timeout is configuration (settings registry, `open-to-default`), not a literal.

Verification: `pnpm --filter @arcaai/applications test src/services/consultation/workflow-dispatch`, `pnpm --filter @arcaai/applications build`. Live check: Stop, then Generate before the final, then deliver the final; expect a note and a `COMPLETED` job.

Reproduction recipe (local, no microphone):

1. `POST consultations/open`, then `POST …/start`.
2. Inject text with `POST internal/stt/segments` (headers `X-Internal-Service-Key` = `API_GATEWAY_KEY`, `X-Internal-Tenant-Id`).
3. `POST …/stop` with `{"waitForFinal":false}`, then `POST …/summary/async`.
4. Deliver the final with `POST internal/stt/transcripts` and `metadata.sessionId` = the segments' `sttSessionId`.
5. Poll `GET consultations/jobs/:jobId`.

## Implementation Summary
Not started.

## Change History

- 2026-10-31 — Created from the BUG-009 local reproduction (consultation `01a18ffb-bc2c-788b-b6a6-9576126e5173`, lost jobs `harness-doc-fc941fc5…`, `harness-doc-c133d195…`, `harness-doc-2440a716…`; the first, `harness-doc-dc7d22bb…`, did run and failed with `SAFETY_CHECK_UNAVAILABLE` because of the local LLM setup). Read-only; no code changed.
