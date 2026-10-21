# TASK-1083 — Prompt Test Metrics

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Prompt and agent test runs show no server timing or cost (TASK-1080 C5 F15, C1 #3). The console measures time to first token and duration in the browser; only `usage` tokens come from the stream; `PromptUsageRecord` carries no metrics.

## Current State Evaluation
`POST admin/prompt-templates/:id/test` streams frames with a final `usage`; usage records lack latency/cost; agent invocations return `usage`, `provider`, `model`.

## Implementation Plan
1. Backend: add `latencyMs`, `ttftMs`, `inputTokens`, `outputTokens`, `costEstimate` (from the price book), `provider`, `model` to the final `done` frame and to the usage record (migration on the usage table, `task_1083_*`). 2. Console: metrics strip in prompt and agent test panels and a per-version recent-runs list with these columns. Best practice: server-measured metrics are authoritative; cost labelled "estimate"; no PHI in metrics.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Schema + migration (shadow DB recipe) | `hope-lane-deep` | sonnet, high |
| Stream + record wiring | `hope-lane` | sonnet |
| Console strip/list | `hope-lane` | sonnet, low |
| Review | `hope-reviewer` | sonnet |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
