---
'@arcaai/vox-node': minor
---

Multi-mic capture groups (TASK-1100): `hope.stt.createCaptureGroup(consultationId, [{ micId, speakerRole }])` opens one unmixed session per microphone under one `captureGroupId`; `ConsultationHandle#startGroup(sessionIds)` binds them with `POST :id/start { sessionIds }`; `RealtimeSttSocket#sendClock(captureMs?)` plus the opt-in `captureClock` option send the shared capture-clock frame; `setMetadata({ speaker_role })` is validated against `SpeakerRole` (TypeError). Transcripts carry `speakerRole`, `micId`, `captureGroupId`, `wallStartMs`, `wallEndMs`, `levelDbfs` when present. New exported types `CaptureGroup`, `CaptureGroupMemberInput` (barrel export pending).
