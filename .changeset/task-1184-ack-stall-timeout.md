---
'@arcaai/vox': patch
'@arcaai/vox-node': patch
'@arcaai/types': patch
---

A live-transcription socket that goes silent is now resumed (TASK-1184 W8 E1). In the lab, the VM under a gateway pod was powered off while the proxy in front of it stayed up. No close or error reached the clients, so every session froze until its acknowledged audio expired. Now, while the gateway acknowledges audio and at least one sent frame is unacknowledged, a client that receives no frame at all for `ackStallTimeoutMs` (default 10 s, bounded 2 s to 60 s) closes the socket itself with code 4504 `ACK_STALL`. It then reconnects through the usual resume path and replays the unacknowledged frames. Any inbound frame restarts the window. A paused capture with nothing unacknowledged never trips it, and stop, drain, finalize or close disarms it.

The timeout is tenant-governed (`sttStreaming.clientAckStallTimeoutMs`) and served as `reconnectPolicy.ackStallTimeoutMs` on the stream-session response. `SttWebSocketClient.applyReconnectPolicy` (`@arcaai/vox`) adopts it. `RealtimeSttSocket` (`@arcaai/vox-node`) reads it from `session.reconnectPolicy` (which `hope.stt.socket(session)` now forwards), then from the new `ackStallTimeoutMs` option, then uses 10 s. `@arcaai/types` adds the optional `SttReconnectPolicyShape.ackStallTimeoutMs`, its bound, `DEFAULT_STT_ACK_STALL_TIMEOUT_MS`, and `STT_ACK_STALL_CLOSE_CODE` / `STT_ACK_STALL_CLOSE_REASON`.
