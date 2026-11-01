---
'@arcaai/vox': minor
---

Exclusive capture lock and stop is final (TASK-1105): `useConsultation()` exposes `captureHeld`, `heldByCaller`, `captureHolder`, `captureTakenOver` and `canStart` (false while another session holds the capture), `start({ takeover: true })` takes the capture over, and `applyLifecycleEvent(event)` folds `capture_taken_over` / `capture_released`. A refused start rejects with the gateway error (`isCaptureHeldError(e)` / `isStopFinalError(e)`) after the opened audio is stopped; `isCaptureTakenOverClose(code, reason)` recognises the 4409 `CAPTURE_TAKEN_OVER` socket close.

A refused start now carries the 409 body on the error (`captureHolderOf(e)` returns the holder; `context.consultationStatus` for stop-final), and the 4409 socket close is not reconnected: `SttWebSocketClient.onCaptureTakenOver`, `SttConnectionState` gains `'taken_over'`, and `useConsultation().captureTakenOver` turns `true`.
