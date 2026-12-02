---
'@arcaai/vox': patch
'@arcaai/vox-node': patch
'@arcaai/types': patch
---

Live-transcription connects now time out, and a resume replays its audio at the pace the gateway acknowledges it (TASK-1184 W8 E2). In the lab, the VM under a gateway pod was powered off. The proxy in front of it failed each reconnect only at its own 30 s dial timeout, so resumes landed after the 30 s replay ring had rolled, and each resume then sent its whole ring at once and was shed (1013 `AUDIO_BACKPRESSURE`) several times in a row.

- **Connect timeout.** Every connect attempt, the first and every reconnect, must receive the gateway's `ready` within `connectTimeoutMs` (default 5 s, bounded 1 s to 30 s) of creating its socket. Otherwise the client closes that socket itself (code 4408 `CONNECT_TIMEOUT`), ignores anything it says later, and counts it as one failed attempt of the usual reconnect loop. A first connect that has not opened by then rejects, as a refused one does. The value is tenant-governed (`sttStreaming.clientConnectTimeoutMs`) and served as `reconnectPolicy.connectTimeoutMs`. `SttWebSocketClient.applyReconnectPolicy` (`@arcaai/vox`) adopts it; an explicit `connect(url, { timeoutMs })` still wins for that call. `RealtimeSttSocket` (`@arcaai/vox-node`) reads it from `session.reconnectPolicy`, then from the new `connectTimeoutMs` option, then uses 5 s.
- **Paced replay.** On resume the unacknowledged audio goes out in windows of at most `REPLAY_WINDOW_BYTES` (128 KiB); the next window waits for an `audio_ack` covering the previous one. Audio captured meanwhile is queued behind the replay in order, and a pause, stop, close, metadata or clock frame sent meanwhile goes out after the queued audio. A replay smaller than one window is one burst, as before. The ack-stall timeout still applies.

`@arcaai/types` adds the optional `SttReconnectPolicyShape.connectTimeoutMs`, its bound, `DEFAULT_STT_CONNECT_TIMEOUT_MS`, `STT_CONNECT_TIMEOUT_CLOSE_CODE` / `STT_CONNECT_TIMEOUT_CLOSE_REASON` and `REPLAY_WINDOW_BYTES`.
