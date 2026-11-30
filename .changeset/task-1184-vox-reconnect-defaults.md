---
'@arcaai/vox': patch
---

TASK-1184 W8 E7: the browser STT client's reconnect fallbacks (used until the gateway serves a `reconnectPolicy`) come from the shared `DEFAULT_STT_RECONNECT_POLICY` (5 attempts, 1 s base, 15 s cap). The cap was 30 s, out of step with the platform default.
