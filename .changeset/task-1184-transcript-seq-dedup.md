---
'@arcaai/vox': patch
'@arcaai/vox-node': patch
---

A live transcript is delivered once (TASK-1184). The gateway re-sends a result with its original `seq` after a resume, or when its at-least-once result reader re-reads a pending entry, and expects the client to drop it. `SttWebSocketClient` (`@arcaai/vox`) and `RealtimeSttSocket` (`@arcaai/vox-node`) now drop a `transcript` whose `seq` is at or below the highest already delivered. Before, the same final could appear twice (seen in the lab under Redis restarts). Untagged `segment` / `gloss` messages are unaffected.
