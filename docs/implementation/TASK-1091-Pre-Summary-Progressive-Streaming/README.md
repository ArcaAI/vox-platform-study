# TASK-1091 — Pre Summary Progressive Streaming

**Status:** Pending · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
TASK-1079 r17 lane G guards pre-summary output (allergy guard) by holding the whole stream until done, so `?mode=stream` no longer shows text word by word. Owner prefers word-, sentence- or segment-by-segment display; discuss best UX and performance.

## Current State Evaluation
Guard: `guardPreSummaryStream` (packages/applications agent invocation) holds chunk frames until done; the allergy rule needs to see an allergy statement before releasing a 'no known allergies' line.

## Implementation Plan
Options to discuss: (a) sentence-level release — buffer to sentence boundary, guard each sentence, release; retract/repair a sentence with a `patch` frame if a later sentence changes the verdict; (b) section-level release (per heading) — guard per section, simpler, larger chunks; (c) stream raw with a visible 'checking' state, then swap in the guarded text (risk: user reads unguarded text — reject for safety-critical lines). Recommendation for discussion: (a) with a per-sentence 'still checking' style and a final 'checked' marker; measure TTFT and total latency against today. UX: Doherty threshold, visible system status, no layout shift (reserve space), aria-live announcing completion only.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Options + measurement plan | `Plan` | opus, medium |
| Implementation (after owner pick) | `hope-lane-deep` | opus, medium |
| Review (safety) | `hope-reviewer` | opus, low |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
_pending_

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
