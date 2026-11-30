# TASK-1083 — Prompt Test Metrics

**Status:** Review · **Type:** feature · **Branch:** `dev-2.2` (lane branch `task-1083`)
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Prompt and agent test runs show no server timing or cost (TASK-1080 C5 F15, C1 #3). The console measures time to first token and duration in the browser; only `usage` tokens come from the stream; `PromptUsageRecord` carries no metrics.

## Current State Evaluation
`POST admin/prompt-templates/:id/test` streams frames with a final `usage`; usage records lack latency/cost; agent invocations return `usage`, `provider`, `model`.

## Implementation Plan
1. Backend: add `latencyMs`, `ttftMs`, `inputTokens`, `outputTokens`, `costEstimate` (from the price book), `provider`, `model` to the final `done` frame and to the usage record (planned as a migration on the usage table, `task_1083_*`; none was needed — see Implementation Summary). 2. Console: metrics strip in prompt and agent test panels and a per-version recent-runs list with these columns. Best practice: server-measured metrics are authoritative; cost labelled "estimate"; no PHI in metrics.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Schema + migration (shadow DB recipe) | `hope-lane-deep` | sonnet, high |
| Stream + record wiring | `hope-lane` | sonnet |
| Console strip/list | `hope-lane` | sonnet, low |
| Review | `hope-reviewer` | sonnet |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary
**Shape: no migration.** `PromptUsageRecord` already has a `_metadata` JSONB column (`metaData` in Prisma), so the metrics ride there and the schema is untouched. What was missing was the domain wiring: `PromptUsageRecordEntity` now keeps `metaData` (local wiring, the `AiModelEntity` pattern), `PromptUsageRecordFactory` accepts it, and the mapper round-trips it.

**One shared metrics shape — `RunMetricsResponse`** (`packages/applications/src/services/run-metrics/`): `latencyMs`, `ttftMs`, `inputTokens`, `outputTokens`, `costEstimate {amount, currency} | null`, `provider`, `model`. Seven keys, nothing else — no prompt, output or id — so it is safe to persist and relay. `null` means unmeasured, never `0`. `RunMetricsService` composes it from TEXT's own usage block; cost is the COST-plane price book (`IPriceBookService.resolveCostPrice`, LLM capability, INPUT/OUTPUT token units, keyed by the ledger provider slug — the same rates the usage ledger stamps, so this screen and consumption-cost agree). One unpriced unit makes the whole estimate `null` (an under-count is worse than none); rating fails open and never throws into a committed write.

**Timing source.** `apps/text` already measured time-to-first-token for its histogram; `UsageDetail` now carries it as `ttft_ms` (omitted when unmeasured, like `engine_ms`) on the streamed `done` frame and on the persisted task `usage_detail`. `total_ms` was already there. `parseTextUsageDetail` reads it as optional `ttftMs`.

**Surfaces**
- Prompt-template test: `POST admin/prompt-templates/:id/test/finalize` answers `runMetrics`, and finalize writes a `PromptUsageRecord` (`_metadata = { source: 'PROMPT_TEST', runMetrics }`, `promptVersionNumber` = the pinned version or null for a draft, `doctorId` = caller). `GET admin/prompt-templates/usage-records` maps `source` and `runMetrics` back out. Both best-effort: a failing record write is logged and the result still returns.
- Draft-agent test: `POST admin/agents/:id/test/finalize` answers `runMetrics` (nothing persisted — an agent test is an authoring aid; the ledger already holds its tokens and cost).
- Published agent invocation: the blocking answer gains `metrics`; the stream relays TEXT's frames byte-for-byte and the gateway APPENDS one `event: metrics` frame after TEXT's `done` (see Contract notes).
- Console: prompt-template metrics strip prefers the server values per value (fallback: the browser stopwatch and stream tokens from TASK-1080 C5), adds Cost (estimate) and Served by; "Recent runs" is now a table with Version / When / Latency / Tokens / Cost (estimate). Agent Studio's `RunSummary` (draft and published, blocking and stream) overlays the server metrics via `withServerMetrics`, marks the time "measured by the server" and labels cost "estimate, from the price book". Shared pieces live in `apps/admin-console/src/shared/run-metrics`.

**Contract notes / deviations**
- The brief said "on the final `done` frame". TEXT's `done` frame itself now carries `usage.total_ms` and `usage.ttft_ms` (server-measured), but the cost estimate needs the price book, which only the gateway has, and rewriting a byte-tee'd SSE frame mid-relay is unsafe. So the gateway appends a trailing `metrics` frame instead of editing `done`. Older consoles ignore the unknown event.
- Test runs now create `PromptUsageRecord` rows, so the template's usage analytics (`Total runs`, by-day, by-doctor) count them. They are tagged `source: 'PROMPT_TEST'` so a later change can exclude them; excluding them now was not done (a JSON-path `NOT` filter drops NULL-metadata rows in SQL).
- The hand-edited `PromptUsageRecordFactory`/`Entity` are in the `generated/` tree; run `generate-factory-check`/`generate-data-entity-check` in CI to confirm the reconcilers accept the added `metaData` (the in-repo generators were not run from the lane).

**Evidence** — see the lane report for pasted RED -> GREEN output.

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-21 — implemented on lane branch `task-1083`: `ttft_ms` on TEXT's usage block; `RunMetricsService` + `RunMetricsResponse`; finalize (prompt + draft agent) and agent invocation (blocking + trailing stream frame) report server metrics; test runs persist a `PromptUsageRecord` with the metrics in `_metadata` (no migration); console strip, recent-runs table and Agent Studio run summary prefer them. Five API artifacts regenerated. Status: Review.
