---
'@arcaai/vox-node': patch
'@arcaai/types': patch
---

`RealtimeSttSocket` (`@arcaai/vox-node`) now sizes its automatic resume from the reconnect policy the gateway serves on `session.reconnectPolicy`, as `SttWebSocketClient` (`@arcaai/vox`) already does (TASK-1184 W8 E7). It makes `maxAttempts` attempts with an exponential backoff (`baseDelayMs × 2^n`, capped at `maxDelayMs`, plus jitter), and it starts no attempt after `resumeGraceMs` from the drop. Every value is clamped to the shared bounds. Before, it made 3 attempts at a linear 500 ms (about 4.5 s), so a session-store blip that blocked ticket refreshes for about 12 s made a default client give up a live session. Explicit `maxResumeAttempts` / `resumeDelayMs` options still win. With no policy served, the platform defaults apply (5 attempts, 1 s doubling to 15 s). A 1012 / 1013 retry hint still sets the first delay. `@arcaai/types` adds `DEFAULT_STT_RECONNECT_POLICY`, which the gateway's settings code defaults now use too.
