# TASK-1169: Name PLATFORM_DEFAULTS_OFF wherever an inference chain runs out

| Field | Value |
|---|---|
| Status | Pending |
| Type | feature (follow-up) |
| Tier | Major (crosses TS and three Python services; error contract) |
| Base branch | `dev-2.3` |
| Parent | TASK-1168 (OD-2, OD-13) |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

TASK-1168 raises `PLATFORM_DEFAULTS_OFF` (503) only in the TS text and TTS resolvers and in `AgentInvocationService`. When the chain runs out in the Python runtimes, or in two TS paths, the doctor gets a generic failure instead.
Goal: those paths read the flag the resolvers already send and surface the same code and message.
Status: not started. Next step: Phase 1–3 plan, then owner approval.

## Requirement Analysis

Scope from the TASK-1168 lane-A report:
- Python: harness `interpreter/nodes/_text_fallback.py` and `temporal/activities.py`; `apps/tts/src/tts/routing/router.py`; `apps/stt` `streaming/engine_switch.py` and `session_manager.py`.
- TS: `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts` and `harness-policy/text-fallback-walk.ts`.
- The flag is `fallback.platformDefaultsOff` on the text spec. For STT and TTS it is on the session object, because those wire specs are `extra='forbid'`.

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
