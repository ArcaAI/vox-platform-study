---
'@arcaai/vox': patch
'@arcaai/vox-node': patch
---

Realtime STT no longer drops the audio a client sent before the stream's first `ready` when that socket is refused before `ready` (TASK-1184 E-6 F-E6-4). The held frames now go into the resume ring, so the resume replays them from seq 1 instead of resuming after them. No API or wire change.
