# TASK-1087 — Fallback Enabled Toggle

**Status:** Review · **Type:** feature · **Branch:** `dev-2.2`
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
- No migration: `AgentModelFallback.enabled` already existed (default true); the response DTO already returned it, and `AgentResolverService` already filtered `enabled` rows (the other resolvers consume its output) — pinned now by a resolver test.
- Backend: create/update DTOs accept `fallbacks: [{ modelId, enabled }]` (ordered, replaces the chain); `fallbackModelIds` kept, marked deprecated; sending both is 400 `FALLBACKS_AMBIGUOUS`. A chain may be all-disabled; the primary model stays mandatory. `AgentService.fallbackEntriesOf` normalises; `writeFallbacks` persists `enabled`. OCC unchanged. Artifacts regenerated (openapi, portal, vox-node schemas; route manifest unchanged — no route change).
- Console: `FallbackModelsField` and the wizard list get a Switch per row (dimmed when off, order kept); draft form / wizard state / requests use `fallbacks`; read-only lists mark disabled entries "(off)".
- Not done: the console does not enforce "at least one enabled" (owner brief: an all-disabled chain is valid).

## Change History
- 2026-10-21 — implemented (lane); status Review.
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
