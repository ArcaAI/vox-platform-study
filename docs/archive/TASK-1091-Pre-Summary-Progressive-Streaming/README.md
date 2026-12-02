# TASK-1091 — Pre Summary Progressive Streaming

**Status:** Review (Option A implemented 2026-10-21 on branch `task-1091`; owner 2026-10-21: proceed with the recommendation — Option A) · **Type:** feature · **Branch:** `dev-2.2`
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

Owner decisions applied (2026-10-21): (1) line-level release; (2) the missing-allergen append stays at the END; (3) the "Allergies checked against prior records" marker is CLIENT-derived — no new frame field, wire shape unchanged; (5) no extra metering.

**Guard core** (`packages/applications`)
- `consultation/summary/pre-summary-allergy-guard.ts` — split into `guardLine(line, allergies)` (one line, claim replaced or expanded under its bullet; never looks at another line) and `missingAllergiesTail(guarded, allergies)` (the `\n\nRecorded allergies (prior record): …` append or `null`; the full output is `guarded.trimEnd() + tail`). `guardPreSummaryAllergies` is now their composition — the blocking path and the stored pre-summary (`summary.service.ts`, `pre-summary.processor.ts`) are unchanged.
- `agent/pre-summary-agents.ts` — `guardPreSummaryStream` rewritten:
  - recorded allergies computed ONCE from the input records; none → **`upstream` itself is returned** (word-by-word, byte-for-byte);
  - otherwise one guarded `chunk` frame per completed line, released when its `\n` arrives (a `\r` stays with its line exactly as the whole-text split does); a partial line is never released;
  - at `done` / `error` / stream close: the trailing partial line is guarded and released, then the append as a final chunk, ahead of the terminal frame;
  - trailing whitespace of the released text is held back until more text follows (the append replaces it), so the joined chunks equal `guardPreSummaryAllergies(full)` for ANY chunking;
  - a released chunk re-uses the `id:` / `event:` lines and line endings of the chunk frame that completed it (built line-wise, no regex over the data line); every other frame byte-for-byte, in order; bytes decoded with `StringDecoder` (UTF-8 split across TCP chunks);
  - no chunk frame at all → nothing is invented (as before); chunk frames after the terminal frame are dropped (as before — they could only reach the client unguarded).

**Console** (`apps/admin-console`, Published test panel)
- `features/agents/lib/pre-summary.ts` — `isPreSummaryAgent(agent)` (slug `case-notes-pre-summary` or tag `capability:pre-summary`, mirroring the gateway rule) and `recordsStateAllergy(body)` (string values of `variables` / `context`, negations and "Allergy: none" excluded — a port of `recordedAllergies`' sentence rule).
- `components/published-test-panel.tsx` — for a pre-summary agent while streaming: the Output block is on screen from Run with `min-h-40` reserved and a skeleton, `aria-busy="true"` until the `done` frame; the polite status region announces **"Pre-summary ready."** exactly once at `done` (the trailing "Finished in" is not re-announced; the run summary still shows the timing); after done, **"Allergies checked against prior records"** (shield icon, muted) when the request's records stated an allergy. Blocking mode shows the same marker. Other agents unchanged.

**Measured (synthetic replay — no recorded TASK-1079/1080 SSE fixtures exist in the repo; no model loaded)** — 13-line pre-summary, 78 one-token frames at 25 ms after a 400 ms prefill, replayed through the old hold-all transform (verbatim copy in the test) and the new one:

| Transform | TTFT | chunks | inter-chunk p50 / p95 | total |
|---|---|---|---|---|
| Legacy hold-all (TASK-1079 r17) | 2350 ms | 1 | — | 2350 ms |
| Line-level, allergy recorded | **500 ms** | 13 | 125 / 375 ms | 2350 ms |
| Fast path, no allergy recorded | **400 ms** | 78 | 25 / 25 ms | 2350 ms |

Same joined text in both guarded transforms; total latency unchanged.

**Tests**
- `packages/applications/src/services/consultation/summary/__tests__/pre-summary-allergy-guard.split.task1091.test.ts` (10) — `guardLine`, `missingAllergiesTail`, composition equality incl. `\r\n`.
- `packages/applications/src/services/agent/__tests__/pre-summary-stream.progressive.task1091.test.ts` (13) — fast-path identity; line-level release order; partial line never released; template id/event/CRLF kept; **property test, 400 seeded cases** (random line mixes with claims, Malayalam / accented / emoji lines, LF/CRLF text and frames, random content splits mid-word / mid-`\r\n` / mid-surrogate, random wire BYTE splits mid-UTF-8, interleaved `reasoning` frames, `done` or `error` terminal): joined text `===` `guardPreSummaryAllergies(full)`, non-chunk frames byte-identical and in order, no empty chunk, every emitted prefix is a prefix of the final text and never matches a "no known allergies" / NKDA / "Allergies: none" claim; `error`-frame, close-without-terminal, no-chunk, upstream-error and client-abort paths; replay timing (above).
- `packages/applications/src/services/agent/__tests__/agent-invocation.pre-summary-capability.task1079r17.test.ts` — the one assertion that pinned the hold-all frame sequence (`meta, chunk, done`) now expects the line-level sequence (`meta, chunk ×4, done`).
- `apps/admin-console/src/features/agents/lib/__tests__/pre-summary.task1091.test.ts` (4), `apps/admin-console/src/features/agents/components/__tests__/published-test-panel.pre-summary.task1091.test.tsx` (4, incl. an axe scan).

**Not done here / follow-ups:** ALaaS panel handling of multiple chunks is verified in TASK-1092 (open decision 4). A real (non-synthetic) TTFT measurement needs a recorded pre-summary SSE capture. Option E (token-level with suspicious-tail hold) remains a follow-up only.

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-21 — Option A implemented (guard split, line-level stream release, console busy/announce/marker); status Review.
