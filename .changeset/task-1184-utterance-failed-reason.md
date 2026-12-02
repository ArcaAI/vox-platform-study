---
'@arcaai/types': patch
'@arcaai/vox-node': patch
---

TASK-1184 W8 F1: new runtime degradation reason `utterance_failed` — STT could not transcribe one final even after its bounded re-decode; the `status: 'degraded'` frame carries its `utterance_index`, so the gap is explicit, never silent.
