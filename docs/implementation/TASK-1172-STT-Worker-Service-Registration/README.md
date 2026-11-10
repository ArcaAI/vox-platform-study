# TASK-1172: STT worker — make the service-release registration actually run

| Field | Value |
|---|---|
| Status | Pending |
| Type | bugfix |
| Tier | Standard |
| Base branch | `dev-2.3` |
| Parent | TASK-1170 (F-3) |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

The STT Dramatiq worker starts its service-release registration only in `main()` (`apps/stt/src/stt/worker.py`). The image and the dev launcher run `python -m dramatiq stt.worker`, so the registration never runs and the worker never appears in the service-release registry.
Goal: start it from the boot path that does run (`WorkerHeartbeatMiddleware.after_worker_boot`).
Status: not started. Next step: the Phase 1–3 plan, then owner approval.

## Requirement Analysis

Source: hub item `stt-worker-service-registration`.

## Current State Evaluation

To be written in Phase 2.

## Implementation Plan

To be written in Phase 3.

## Implementation Summary

Not started.

## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Ticket opened, number confirmed by the owner. |
