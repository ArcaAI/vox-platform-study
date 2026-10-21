# TASK-1088 — Run Summary Step Id

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Run detail matches step summaries to graph nodes by execution order — a heuristic (TASK-1080 C3b F-04): REST `RunNodeRollupResponse` has no `nodeId`.

## Current State Evaluation
Protocol-v2 trace carries `nodeId`; the REST rollup does not.

## Implementation Plan
1. Backend: add `nodeId` to the rollup DTO (and persisted rollup if missing; migration). 2. Console: replace `correlateRollupsByExecution` with exact matching, keep the heuristic only for old runs. Best practice: exact identifiers over inference.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Backend | `hope-lane` | sonnet |
| Console | `hope-lane` | haiku |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
