# TASK-1085 — Test Unsaved Prompt

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Admins can only test the SAVED prompt draft; there is no edit → test → save loop (TASK-1080 C5 F06, C1 #28 model override picker).

## Current State Evaluation
`POST admin/prompt-templates/:id/test` tests stored versions only. Composed prompts are governed (guardrail screening, R1) — an inline body must be screened before any provider call.

## Implementation Plan
1. Backend: accept an inline `{ content, variables }` on the test route (dry-run and live), screened through the governed-prompt path synchronously, never persisted, audited as a test. 2. Console: "Test this edit" in the Overview tab while dirty. 3. Expose provider-native model ids in the model catalogue so C1's "Try with another model" becomes a picker. Best practice: test-before-save (Doherty threshold; no context switch); clearly label results as from an unsaved edit.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Design (governance of inline prompts) | `Plan` | opus, medium |
| Backend route | `hope-lane-deep` | opus, medium |
| Console | `hope-lane` | sonnet |
| Review (security/guardrail) | `hope-reviewer` | opus, low |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
