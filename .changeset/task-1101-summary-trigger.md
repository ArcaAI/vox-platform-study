---
'@arcaai/types': minor
---

Manual summary trigger (TASK-1101): `TRANSCRIPT_READY_REASON` (`processingReason` `TRANSCRIPT_READY`: STOPPED, final transcript in, no note requested yet) and `isTranscriptReadyForNote(state)`. `isNoteReady` stays false for it, and the pre-4.x projection keeps it as `DRAINING`. `ConsultationLifecycleFields.summaryTrigger` (`ConsultationSummaryTrigger`: `mode` `manual` or `auto_on_stop`, plus `source`) and `CONSULTATION_NOT_STOPPED_CODE` for the 409 a manual-mode summary request gets while capture is live.
