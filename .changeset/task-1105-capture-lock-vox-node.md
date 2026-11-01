---
'@arcaai/vox-node': minor
---

Exclusive capture lock and stop is final (TASK-1105): `ConsultationHandle#start({ takeover: true })` takes the capture over from another live session; a start refused by the lock throws `CaptureHeldError` (409 `CONSULTATION_CAPTURE_HELD`, `error.holder` = `{ heldSince, leaseExpiresAt, credentialClass, heldByCaller, status }`) and a start on a stopped consultation throws `StopFinalError` (409 `CONSULTATION_STOP_FINAL`); both extend `ConflictError`. The handle exposes `captureHeld` and `capture`, follows `capture_taken_over` / `capture_released` lifecycle events, emits `capture-taken-over` and `capture-released`, and `applyLifecycleEvent(event)` folds an event you read elsewhere.

The 4409 `CAPTURE_TAKEN_OVER` socket close is surfaced and never auto-resumed: `RealtimeSttSocket`'s `close` event carries `takenOver`, and the handle sets `captureTakenOver` and emits `capture-socket-taken-over`.
