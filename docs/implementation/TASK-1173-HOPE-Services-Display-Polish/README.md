# TASK-1173: HOPE services — display polish

| Field | Value |
|---|---|
| Status | Pending |
| Type | bugfix |
| Tier | Standard |
| Base branch | `dev-2.3` |
| Parent | TASK-1170 live check |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

Fixes from the TASK-1170 live check of Providers › HOPE services:
- the BuildInfoReader fallback `0.0.0-unknown.unknown` is shown as a version;
- "Reached through" shows the connection slug instead of its name;
- the STT worker is Healthy whenever its heartbeat is live.

Status: not started. Next step: the Phase 1–3 plan, then owner approval.

## Owner Decisions

| # | Decision |
|---|---|
| OD-1 | (2026-11-10) The STT worker follows the same rule as the STT service: DEGRADED when its heartbeat is live but a model it serves is not ready. |

## Requirement Analysis

Source: hub item `hope-services-display-polish`.

## Current State Evaluation

To be written in Phase 2.

## Implementation Plan

To be written in Phase 3.

## Implementation Summary

Not started.

## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Ticket opened, number confirmed by the owner. OD-1 recorded. |
