# TASK-1171: STT — finish PLATFORM_DEFAULTS_OFF (batch STT + streaming gaps)

| Field | Value |
|---|---|
| Status | Pending |
| Type | feature (follow-up) |
| Tier | Major (cross-service STT + gateway; rolling-deploy wire change for the Dramatiq job) |
| Base branch | `dev-2.3` |
| Parent | TASK-1169 (OD-2), TASK-1170 |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

Finish PLATFORM_DEFAULTS_OFF for STT. TASK-1169 covered streaming session creation and the live engine switch only.
- Batch STT: `transcribe_file.py`, its 5 dispatch callers, and the retry envelope.
- Streaming gaps: the flag is not saved with the session; a fallback that fails to build is not reported; a duplex session already on its fallback is not covered.

Status: not started. Next step: the Phase 1–3 plan, then owner approval.

## Requirement Analysis

Sources: hub items `batch-stt-platform-defaults-off` and `stt-streaming-pdo-gaps`, and the TASK-1169 README (OQ-6, lane S follow-ups).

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
