---
'@arcaai/vox': minor
'@arcaai/vox-node': minor
---

Idle stream liveness (TASK-1184 OD-W7-60, F-E6-11). An idle realtime STT socket (connected, every frame acked, sending nothing) could only learn that its gateway pod had died at the ingress idle timeout (~180 s), after the session's stored state had expired, so its resume was refused and the stream lost.

Both clients now send `{"type":"ping"}` after `reconnectPolicy.idlePingIntervalMs` (served by the gateway; default 15 000 ms, bounds 5 000–60 000) with no inbound frame, and arm the existing ack-stall timer (`ackStallTimeoutMs`). Any inbound frame clears it; if nothing arrives, the client takes the ack-stall path (local close + resume). This applies with or without unacked audio and while capture is paused. The gateway answers `{"type":"pong"}`; a gateway that predates it answers an `UNKNOWN_TYPE` error, which still counts as a reply and is not passed to error listeners.

New optional reconnect-policy field `idlePingIntervalMs`; `@arcaai/vox-node` also accepts an `idlePingIntervalMs` option, which the served value overrides.
