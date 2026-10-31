---
'@arcaai/vox': minor
'@arcaai/types': minor
---

BUG-066 — `SttWebSocketClient` no longer abandons a whole reconnect episode the first time `refreshTicket` throws. A transient failure (network down, a 5xx) spends that attempt and the next attempt of the same budget mints again; only a definitive refusal ends the episode at once. New option `WsReconnectOptions.isFatalRefreshError(error)` decides which is which; the default treats an error carrying `status` 401, 403 or 404 as definitive. `onReconnectFailed` no longer fires after an intentional `disconnect()` (a reconnect callback that was already running when the caller stopped), and a refresh that resolves after `disconnect()` opens no socket.

BUG-069 — `OpenSessionInput` gains an optional `previousConsultationIds?: string[]` (the earlier consultations a revisit draws on), forwarded unchanged on the `POST /consultations/open` body when set and absent from it when not.

BUG-066 wave-2 review — the default `isFatalRefreshError` also recognises the SDK's own `AgenticError` (status in `context.status`, or the `NOT_FOUND` / `FORBIDDEN` / `AUTHENTICATION_ERROR` code), so a 404 on a finalized session no longer retries every attempt. New `WsReconnectOptions.maxEpisodeMs`: no reconnect attempt starts at or after it (set it to the gateway's resume grace window). New `SttWebSocketClient.applyReconnectPolicy(policy)`, called by the SDK's own audio path with the stream-session response's new optional `reconnectPolicy`; every field is clamped to `STT_RECONNECT_POLICY_BOUNDS`. `@arcaai/types` exports `STT_RECONNECT_POLICY_BOUNDS`, `MAX_TIMER_DELAY_MS`, `clampSttReconnectPolicy` and `sttReconnectPolicyProblem`.
