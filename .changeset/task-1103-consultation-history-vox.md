---
'@arcaai/vox': minor
---

Consultation list query matches the gateway (TASK-1103).

`ListConsultationsParams` gains `from`, `to`, `status` (sent as a repeated parameter), `processing`, `visitType`, `q` and `sort`. `doctorId` and `hasSummary` never worked (the gateway ignored them) and are marked `@deprecated` for one release; they are still sent when a caller passes them. `useArcaSummary().setExternalSync(contextItemId, versionNumber, input)` records an EMR-sync status on a note version, and `getSummaryHistory` versions carry `externalSync[]`. New `SUMMARY_ENDPOINTS.EXTERNAL_SYNC` and the `ExternalSyncEntry`, `ExternalSyncStatus`, `SetExternalSyncInput`, `ExternalSyncResponse` types.

Requires the gateway routes of TASK-1103.
