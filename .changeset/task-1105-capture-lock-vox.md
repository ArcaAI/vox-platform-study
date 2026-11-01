---
'@arcaai/vox': minor
---

Exclusive capture lock and stop is final (TASK-1105): `useConsultation()` exposes `captureHeld`, `heldByCaller`, `captureHolder`, `captureTakenOver` and `canStart` (false while another session holds the capture), `start({ takeover: true })` takes the capture over, and `applyLifecycleEvent(event)` folds `capture_taken_over` / `capture_released`. A refused start rejects with the gateway error (`isCaptureHeldError(e)` / `isStopFinalError(e)`) after the opened audio is stopped; `isCaptureTakenOverClose(code, reason)` recognises the 4409 `CAPTURE_TAKEN_OVER` socket close.
