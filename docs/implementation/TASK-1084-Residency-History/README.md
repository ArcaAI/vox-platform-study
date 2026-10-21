# TASK-1084 — Residency History

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Model residency has no history: no audit trail of load/unload/pin/policy changes and no time series of what was loaded when (TASK-1080 C4 audit; F02 runtime pin + TTL missing from the catalogue DTO).

## Current State Evaluation
Residency operations exist (`POST load|unload`, `PUT pins`, policies, `GET operations/:id`) and emit sys-events; catalogue DTO has no `adminPinned`/TTL.

## Implementation Plan
1. Backend: `GET admin/model-residency/history?modelKey&from&to` from the audit/sys-event log (who, action, reason, outcome, duration); add `adminPinned` and `pinExpiresAt` to the catalogue DTO (closes C4 F02). 2. Console: History tab in the residency drawer + true Pin/Unpin bound to runtime state. Best practice: history is read-only and paginated (keyset); times in local time with relative recent; reasons shown verbatim.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Backend history + DTO | `hope-lane-deep` | sonnet, high |
| Console tab + pin binding | `hope-lane` | sonnet |
| Review (truth-match) | `hope-reviewer` | sonnet |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
