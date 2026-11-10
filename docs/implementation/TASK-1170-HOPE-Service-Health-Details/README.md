# TASK-1170: HOPE service health details — versions, STT worker heartbeat, stt-batch queue

| Field | Value |
|---|---|
| Status | Pending |
| Type | feature (follow-up) |
| Tier | Standard → may become Major if the heartbeat contract changes for all services |
| Base branch | `dev-2.3` |
| Parent | TASK-1168 (OD-4, OD-7) |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

The HOPE services pages show "Not reported" for every service version and for the STT worker queue (TASK-1168 OD-7).
Goal:
- the readiness heartbeat carries each service's version;
- the STT Dramatiq worker writes a heartbeat;
- `stt-batch` queue depth and oldest job age are read from Redis.

Status: not started. Next step: Phase 1–3 plan, then owner approval.

## Requirement Analysis

Known starting points:
- STT and NLP already compute a version for `/health` (`stt/health/api/routes.py:41`, `nlp/api/v1/rest/monitoring.py:39`). TTS has none.
- The readiness snapshot heartbeat stores only `healthy` and `lastSeenAt` (`packages/applications/src/services/ai-readiness/`).
- `GET admin/ai-services/hope-services` returns `version: null` and `queue: { name: 'stt-batch', depth: null, oldestAgeMs: null }` today (`hope-services.service.ts`).

Acceptance criteria, open questions and the test list: to be written in Phase 1–3.

## Current State Evaluation

To be written in Phase 2.

## Implementation Plan

To be written in Phase 3.

## Implementation Summary

Not started.

## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Ticket opened, number confirmed by the owner. Split out of the TASK-1168 follow-up. |
