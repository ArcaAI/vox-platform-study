# TASK-1087 — Fallback Enabled Toggle

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
The fallback chain can't be switched off per entry (TASK-1080 C1 #21); the update route takes `fallbackModelIds` only.

## Current State Evaluation
`AgentModelFallback` rows are ordered; the PATCH DTO accepts ids only.

## Implementation Plan
1. Backend: accept `fallbacks: [{ modelId, enabled }]` (keep `fallbackModelIds` one release, deprecated), OCC as today. 2. Console: switch per row next to Move up/down. Best practice: disabled rows stay visible and ordered; at least one model must remain enabled (validation message).

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Backend DTO + mapper | `hope-lane` | sonnet |
| Console toggle | `hope-lane` | haiku |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
