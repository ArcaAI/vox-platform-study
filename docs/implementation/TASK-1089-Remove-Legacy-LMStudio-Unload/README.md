# TASK-1089 — Remove Legacy LMStudio Unload

**Status:** Pending · **Type:** refactor · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
`POST admin/inference-engines/lm-studio/models/:identifier/unload` skips every residency check (in-flight, live-path reason, audited reason, cooldown); an unload can empty the `hope-lmstudio` Service (only a pod restart recovers — TASK-1055). TASK-1080 C4 moved the console to the residency dialog; the route has no console caller. Owner: remove it.

## Current State Evaluation
Route in `apps/api/src/modules/inference-engines/inference-engines.controller.ts:~105`, service `lmstudio-serving.service.ts:~140-157`. vox-node `hope.admin.*` is generated from the route manifest, so the SDK area changes too.

## Implementation Plan
1. Scout every caller (console, vox-node generated admin, scripts, docs, e2e). 2. Remove route + service method + DTOs + tests; regenerate all five artifacts (`api:build`, `api:route-manifest`, `api:openapi`, `api:portal`, `vox-node gen:admin`); deprecation-register entry. 3. Operators unload only via `POST admin/model-residency/unload`. Best practice: one guarded path for a dangerous operation.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Caller sweep | `hope-scout` | haiku |
| Removal + artifacts | `hope-lane` | sonnet |
| Review (nothing else unloads unguarded) | `hope-reviewer` | sonnet, low |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
