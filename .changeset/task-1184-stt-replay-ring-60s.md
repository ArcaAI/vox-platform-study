---
'@arcaai/stt': patch
---

`StreamingBackendSTTProvider` now holds up to 60 s of 16 kHz PCM16 (1 920 000 bytes) while its socket reconnects, up from 30 s (960 000 bytes), matching the replay window of `@arcaai/vox` and `@arcaai/vox-node` (TASK-1184 OD-W7-39). Past the ceiling it still drops the oldest frames and reports each drop. The API does not change.
