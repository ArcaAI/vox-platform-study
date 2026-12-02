---
'@arcaai/vox': minor
'@arcaai/vox-node': minor
---

Ticket-store outages are retried instead of ending the stream (TASK-1184 OD-W7-46). When the gateway cannot reach its ticket store, the TTS and workflow-run sockets now close 1013 with `{"code":"TICKET_STORE_UNAVAILABLE","retryAfterSeconds":n}` and ticket-authenticated HTTP/SSE answers 503 with `Retry-After`, where they used to answer 4401 / 401.

`@arcaai/vox`: `useTtsStream` and `WorkflowRunSocketClient` retry on that 1013 (and on a 503 ticket mint) with a fresh ticket, the server hint as the floor plus jitter, up to 5 retries, the budget reset when a frame arrives; the workflow socket resumes from its last cursor. `disconnect()` / `close()` cancel a pending retry. 4401 and 401 stay terminal.

`@arcaai/vox-node`: the workflow-run socket lane retries the same way. vox-node has no TTS socket client.
