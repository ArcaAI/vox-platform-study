---
'@arcaai/vox': patch
'@arcaai/vox-node': patch
---

Audio sent on a fresh connection before the gateway says `ready` is now held and sent in order once `ready` arrives (TASK-1184 W8 E4). `connect()` resolves when the socket opens, but the gateway only starts reading audio at `ready`, so a frame sent earlier was dropped without being counted. Every later frame was then numbered one lower on the gateway than on the client, the client's last frame was never acknowledged, and a socket left quiet for 10 s (a pause, the end of dictation) closed with 4504 `ACK_STALL` and resumed for no reason. On a gateway that never sends `ready`, held audio goes out after the 1 s readiness grace, as before. The default audio replay ring is now 60 s of 16 kHz PCM16 (1 920 000 bytes), up from 30 s (OD-W7-39). Neither SDK's API changes.
