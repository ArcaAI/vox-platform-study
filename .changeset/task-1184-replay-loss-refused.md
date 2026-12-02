---
'@arcaai/vox': patch
'@arcaai/vox-node': patch
---

No resume over dropped audio (TASK-1184 F-E6-13). A realtime STT client that dropped unacknowledged audio (its replay ring overflowed, or a `resume_failed` cleared it) used to resume with `audioFromSeq` above the hole; the gateway skipped the missing frames and its next cumulative ack marked them stored, so the loss was silent.

Both clients now refuse such a resume: no `resume` frame is sent, the socket is closed, and an `error` event with code `AUDIO_REPLAY_LOST` names the lost frame range. The resume goes ahead when the gateway's `ready.audioAckSeq` shows the dropped frames durable. In `@arcaai/vox` the refusal also fires `onReconnectFailed`; in `@arcaai/vox-node`, `resume()` throws and no automatic resume follows. Either way the session cannot continue on that client, so open a new one.
