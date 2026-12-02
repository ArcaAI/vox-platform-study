---
'@arcaai/vox': patch
'@arcaai/vox-node': patch
'@arcaai/stt': patch
---

Realtime STT replay ring raised from 60 s to 120 s of 16 kHz mono PCM16 (1.92 MB → 3.84 MB per stream; TASK-1184 OD-W7-63). In a lab failover with a badly lagging replica, durability acks slowed for ~25 s and then stopped for ~30 s around the primary loss, so 0–2 sessions per run outgrew the 60 s ring and ended with `AUDIO_REPLAY_LOST`. Applies to `SttWebSocketClient.DEFAULT_REPLAY_RING_MAX_BYTES` (`@arcaai/vox`), `DEFAULT_REPLAY_RING_MAX_BYTES` (`@arcaai/vox-node`) and the streaming provider's reconnect ring (`@arcaai/stt`). `replayRingMaxBytes` still overrides it.
