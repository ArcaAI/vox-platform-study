# TASK-1091 — Pre Summary Progressive Streaming

**Status:** In Progress (owner 2026-10-21: proceed with the recommendation — Option A) · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
TASK-1079 r17 lane G guards pre-summary output (allergy guard) by holding the whole stream until done, so `?mode=stream` no longer shows text word by word. Owner prefers word-, sentence- or segment-by-segment display; discuss best UX and performance.

## Current State Evaluation
Guard: `guardPreSummaryStream` (packages/applications agent invocation) holds chunk frames until done; the allergy rule needs to see an allergy statement before releasing a 'no known allergies' line.

## Implementation Plan
Options to discuss: (a) sentence-level release — buffer to sentence boundary, guard each sentence, release; retract/repair a sentence with a `patch` frame if a later sentence changes the verdict; (b) section-level release (per heading) — guard per section, simpler, larger chunks; (c) stream raw with a visible 'checking' state, then swap in the guarded text (risk: user reads unguarded text — reject for safety-critical lines). Recommendation for discussion: (a) with a per-sentence 'still checking' style and a final 'checked' marker; measure TTFT and total latency against today. UX: Doherty threshold, visible system status, no layout shift (reserve space), aria-live announcing completion only.


### Design (2026-10-21, opus Plan pass) — awaiting owner decision

**How the guard decides.** `guardPreSummaryStream` (`packages/applications/src/services/agent/pre-summary-agents.ts:68-122`) holds every chunk, then runs `guardPreSummaryAllergies` once (`consultation/summary/pre-summary-allergy-guard.ts:101-121`). Recorded allergies come only from the INPUT records (`preSummaryRecordsFromInput`, known before the first token). The rule is (a) identity when no allergy is recorded; (b) per LINE: a "no known allergies"/NKDA/"Allergies: none" claim is replaced; (c) recorded allergens never named are appended at the END. A later line can never change an earlier line, so no retraction/patch frames are needed.

| Option | Safety | Latency | Contract | Verdict |
|---|---|---|---|---|
| **A. Line-level release + pass-through when no allergy recorded** | identical output to today (property test: any chunking → joined output = whole-text guard) | no allergies: word-by-word; else first line (<1 s typical); total unchanged | none (N chunks instead of 1) | **recommended** |
| B. Sentence-level inside a line | same, but must hold a line whose first sentence is a claim | marginal gain for prose | none | only if A measures slow |
| C. Section-level | safe | coarser than A, more layout jumps | none | reject (dominated) |
| D. Raw stream + swap/patch | **unsafe** — clinician can read "No known allergies" first | best | new frames in every client | reject |
| E. Token-level with suspicious-tail hold | fragile (regex-mirroring automaton) | near word-by-word | none | follow-up only |

**UX:** reserve panel min-height, grow downward only; `aria-busy` while streaming, announce "Pre-summary ready" once (WCAG 4.1.3); optional "Allergies checked against prior records" marker on done.

**Measurement (no model load):** replay recorded TASK-1079/1080 pre-summary SSE fixtures with original timings through old vs new transform — TTFT, inter-chunk p50/p95, total, fast-path %, 100% byte-equality; property test over random splits (mid-word, `\r\n`, UTF-8).

**Lanes:** L1 guard core (split `guardLine` / `missingAllergiesTail`, rewrite stream wrapper) — hope-lane-deep opus/medium; L2 property + replay tests — hope-lane-deep sonnet; L3 client polish (optional) — sonnet/low; review — hope-reviewer opus/low.

**Open decisions for the owner:** (1) line-level OK, or sentence-level now? (2) keep the missing-allergen append at the end? (3) "allergies checked" marker — client-derived or additive `done`/`meta` field? (4) confirm the ALaaS pre-summary panel handles multiple chunks (verify in TASK-1092); (5) meter the fast-path decision?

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
