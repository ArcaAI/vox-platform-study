---
'@arcaai/vox': minor
---

Manual summary trigger (TASK-1101): `useConsultation()` exposes `summaryTrigger`, `transcriptReady` (STOPPED + IDLE + `TRANSCRIPT_READY`; `noteReady` stays false) and `canGenerateSummary` (STOPPED, not SUMMARIZING, not FINALIZING_TRANSCRIPT). `isConsultationNotStoppedError(e)` recognises the 409 `CONSULTATION_NOT_STOPPED` a manual-mode `generateSummary` gets before the stop. Also exports `TRANSCRIPT_READY_REASON` and `isTranscriptReadyForNote`.
