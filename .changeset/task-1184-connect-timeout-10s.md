---
'@arcaai/types': patch
'@arcaai/vox': patch
'@arcaai/vox-node': patch
---

TASK-1184 OD-W7-40: the default live-STT connect/handshake timeout is 10 s (was 5 s), so one client attempt can ride through the ingress's own retries to a live gateway after a node loss. Still tenant-settable (`sttStreaming.clientConnectTimeoutMs`, 1–30 s) and served on `reconnectPolicy.connectTimeoutMs`.
