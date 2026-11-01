---
'@arcaai/vox': minor
---

Multi-mic capture groups (TASK-1100): `SttWebSocketClient#sendClock(captureMs?)` sends the capture-clock frame, `setMetadata({ speaker_role })` is validated against `SpeakerRole`, and `WsTranscriptResult` now carries `speakerRole`, `micId`, `captureGroupId`, `wallStartMs`, `wallEndMs`, `levelDbfs` (absent on ungrouped sessions).
