---
'@arcaai/vox-node': minor
---

Consultation list, patient history, note versions and EMR sync (TASK-1103).

`hope.consultations.list(options)` returns one offset page (`{ data, count, page, limit }`, rows carry `noteSync`), `iterate(options)` walks every page, `patientHistory(patientId, options)` / `iteratePatientHistory` read a patient's history for one clinician. Filters: `from`, `to`, `departmentId`, `status` (repeated), `processing`, `visitType`, `q`, `patientId`, `sort`, `page`, `limit` (at most 100). A service-account client must name `clinicianUserId` (`ClinicianRequiredError` locally). `contextVersions(id, itemId)` and `contextVersion(id, itemId, n)` read context-item versions.

`hope.consultations.summaries.versions(id, noteId)`, `version(id, noteId, n)` and `diff(id, noteId, from, to)` read a note's revisions; every version carries `externalSync[]`. `setExternalSync(id, noteId, versionNumber, { target, status, syncedAt, externalRef? })` records whether a version reached an EMR. New types: `ConsultationListItem`, `PaginatedConsultations`, `ListConsultationsQuery`, `PatientHistoryQuery`, `ContextItemVersionResponse`, `VersionDiffResponse`, `ExternalSyncEntry`, `SetExternalSyncRequest`, `ExternalSyncResponse`.

Requires the gateway routes of TASK-1103.
