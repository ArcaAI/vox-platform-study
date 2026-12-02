---
'@arcaai/vox-node': patch
'@arcaai/vox': patch
---

The gateway's `ready` frame now carries `finalizeTimeoutMs`: how long a finalize may take, derived from the platform's governed finalize drain bound (`stt.streaming.inferenceDrainTimeoutS` plus 10 s, so 70 s by default). `RealtimeSttSocket#finalize()` (`@arcaai/vox-node`) waits that long for `status: closed` by default, instead of a fixed 5 s that returned while the tail final was still on its way (TASK-1184 W8 F3, lab E-19). An explicit `finalize(timeoutMs)` still wins, and a gateway that serves no bound keeps the 5 s fallback. A drop during `finalize()` no longer ends it: the automatic resume re-sends `stop` on the new socket and the wait continues there. `SttWebSocketClient#stopAndDrain()` (`@arcaai/vox`) uses the served bound as its default ceiling (a per-call or constructor `drain.timeoutMs` still wins; 45 s without one). `SttReadyMessage` / `WsReadyMessage` gain the optional `finalizeTimeoutMs`. A transcript `seq` skipped after a resume is a superseded partial the replay left out by design, not lost text.
