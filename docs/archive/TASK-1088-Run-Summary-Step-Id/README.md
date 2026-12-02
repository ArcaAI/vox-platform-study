# TASK-1088 — Run Summary Step Id

**Status:** Review · **Type:** feature · **Branch:** `dev-2.2`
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
- **No migration.** The harness already sent `nodeId` on every trajectory step (TASK-957) but ingest dropped it. It now rides the existing `AgentTrajectoryStep._metadata` JSONB (`{ nodeId }`): `AgentTrajectoryStepEntity` wires `metaData` locally (AiModelEntity pattern), `AgentTrajectoryStepFactory` accepts `metaData`, `recordSteps` stamps it.
- `AgentTrajectoryStepResponse.nodeId` (projected from `_metadata`, null on old rows) -> `RunNodeRollupResponse.nodeId`. `foldStepsIntoNodeRollups` also splits consecutive same-type steps of DIFFERENT nodes (previously merged into one group).
- Console: new `correlateRollups` in `rollup-correlation.ts` matches by `nodeId` exactly; the execution-order / authored-order heuristics run only for rollups without a nodeId, on nodes the exact pass did not claim. `run-trace-screen.tsx` uses it.
- Artifacts regenerated: openapi.json, openapi.admin/business.json, vox-node admin schemas.ts (route-manifest unchanged); three :check commands clean.
- Old runs (steps recorded before this change) have no nodeId -> keep the heuristic.

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-21 — implemented (backend nodeId persistence + rollup field; console exact matching with legacy fallback).
