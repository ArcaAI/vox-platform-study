# TASK-1086 — Agent Run History

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
No per-agent run/invocation history for tenant admins (TASK-1080 C1 #10); trajectory screens are super-admin `/ai-operations/*` only. Agent runs emit whole output only at the end and guardrail blocks arrive as `INPUT_INVALID` (C1 #4).

## Current State Evaluation
Agent run resource exists (`POST :slug/runs`, events, ticket, cancel); usage ledger exists without per-run linkage.

## Implementation Plan
1. Backend: `GET admin/agents/:slug/runs` (tenant-scoped, keyset) from the run/usage ledger: status, version, latency, tokens, guardrail outcome, test vs real. Agent runs stream token frames and carry guardrail details in `run.failed`. 2. Console: Runs tab in the agent drawer; open a run to see input/output (PHI masked by default). Best practice: PHI hidden by default with reveal + audit; deep link per run.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Backend ledger route + streaming frames | `hope-lane-deep` | opus, medium |
| Console tab | `hope-lane` | sonnet |
| Review (PHI/tenancy) | `hope-reviewer` | opus, low |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
