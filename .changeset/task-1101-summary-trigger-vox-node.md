---
'@arcaai/vox-node': minor
---

Manual summary trigger (TASK-1101): `handle.summaryTrigger` (`{ mode, source }` or `null`), `handle.transcriptReady` and `handle.isAwaitingSummaryRequest()` (STOPPED + IDLE + `TRANSCRIPT_READY`: call `generateSummary()` to start the note; `generateSummary()` itself is unchanged). `generateSummary` while capture is live in `manual` mode is a 409 `CONSULTATION_NOT_STOPPED`; test it with `isConsultationNotStoppedError(e)` (a `ConflictError`). New exports `TRANSCRIPT_READY_REASON`, `isTranscriptReadyForNote`, `CONSULTATION_NOT_STOPPED_CODE`; `isNoteReady` stays false for `TRANSCRIPT_READY`.
