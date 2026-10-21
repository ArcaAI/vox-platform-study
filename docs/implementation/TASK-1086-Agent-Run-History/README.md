# TASK-1086 — Agent Run History

**Status:** Review · **Type:** feature · **Branch:** `dev-2.2`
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

Branch `task-1086` (worktree `hope-v2-1086`, off `dev-2.2` @ `832b0555a`). Not pushed.

### 1. The agent run LEDGER (source of the history)
Every agent execution is a `WorkflowRun` row with `kind = AGENT` — no migration:
- `POST /agents/:slug/runs` (already a row, TASK-1038) and, **new**, every synchronous `POST /agents/:slug/invocations` (blocking, stream, NER), recorded best effort as ONE terminal row after the call (`AgentRunService.record`, never throws, never fails the call). Prechecks (400/402/429) are refusals, not runs, and are not recorded.
- `resultRef = { kind: 'inline', value: <output|null>, input: <request body> }` — the input rides beside the output so the OD-25 retention purge (which replaces the whole `resultRef`) expires both. Every existing reader of `resultRef` is unchanged (`readPersistedRunResult` ignores the extra key).
- `_metadata.runSource` (`run` | `invocation`), `_metadata.runMetrics` (TASK-1083 shape), `_metadata.guardrail` (`{ outcome: passed|warned|blocked, code, notices }`, notices validated PHI-free `GuardrailNotice` v1).
- `isSandbox = true` for a TEST run: `?runKind=test` on `POST …/invocations` and `POST …/runs` (the console's published-agent test panel now sends it). A label only — it changes nothing about how the call runs.
- Ledger definition shared by writer and reader: `packages/applications/src/services/agent-run-history/agent-run-ledger.ts`.

### 2. History routes (admin plane)
`AgentRunHistoryController` (`apps/api/src/modules/agent-admin/agent-run-history.controller.ts`) — class gates identical to `AgentAdminController` (`@CanManage('Agent')`, `@ForbidApiKey()`, `svc:admin:agent:manage`), service `AgentRunHistoryService`:
- `GET admin/agents/:slug/runs?cursor&limit&status&kind=test|real` — keyset (`startedAt desc, id`), default 20, max 100. Row: `runId, at, endedAt, kind, source, task, versionNumber, status, errorCode, latencyMs, ttftMs, tokens{input,output}, costEstimate, provider, model, guardrailOutcome, caller{type,id,displayName}`. No input/output on a row.
- `GET admin/agents/:slug/runs/:runId[?reveal=true]` — detail + `masked`, `payload` (`present|expired|absent`), `input`, `output`, `guardrail`. Masked by default (keys kept, every scalar → `[redacted · N chars]` / `[redacted]`); `reveal=true` unmasks and broadcasts `ResourceViewed` (`forceAuditLog`, resourceType `WorkflowRun`, `data.action = 'reveal'`).
- 404-over-403: the slug must be one of the caller tenant's lineages; the run must be this tenant's and this slug's — unknown slug / foreign run / other slug's run all 404 (before any audit).

### 3. Streaming + guardrail details
- A TEXT_GENERATION **run** now executes in STREAM mode: every TEXT `chunk` is appended as an `output.text.delta` the moment it arrives (in order; the whole text is no longer repeated at the end — a blocking executor such as NER still emits its one delta). Metering goes through the shared `LlmStreamUsageCollector` exactly as a streamed invocation.
- A guardrail block now fails a run as `GUARDRAIL_BLOCKED` (existing vocabulary code) instead of `INPUT_INVALID`, from all three shapes (gateway context judge 422, TEXT 422 problem, a stream ending in an `error` frame after a `guardrail.blocked` notice).
- `run.failed` gains OPTIONAL `guardrailNotices` (same schema as `run.completed.guardrailNotices`) — additive contract change in `@arcaai/async-contract` (schema + type + notice cross-field validation), the harness Python mirror (`run_protocol.py`), and the vox / vox-node type mirrors. Every previously valid `run.failed` stays valid; any other extra property is still refused. Warn notices also ride on `run.completed.guardrailNotices` for agent runs.

### 4. Console (`features/agents`)
"Runs" tab in the agent drawer (`agent-runs-tab.tsx`, `agent-run-detail.tsx`, `agent-run-labels.tsx`): Status + Kind filters, table (started, kind, version, status + error code, latency, tokens, cost estimate, guardrail outcome, caller), Load more (infinite query), skeletons, empty state; a row opens the run detail with masked I/O, Reveal behind an AlertDialog confirmation (audit-log wording), Hide again; the revealed payload is a mutation result (never the shared query cache). Deep link `/agents?slug=…&tab=runs&run=<id>`.

### Files
- Contract: `packages/async-contract/src/run-protocol.ts`, `apps/harness/src/harness/temporal/interpreter/run_protocol.py`, `packages/vox-node/src/core/run-protocol.ts`, `packages/agentic-sdk-v2/src/core/run/run-protocol.ts`
- Applications: `packages/applications/src/services/agent-run-history/**` (ledger, service, module, DTOs), `services/index.ts`
- API: `apps/api/src/modules/agent/{agent-run.service.ts,agent.controller.ts,agent-text-stream.ts,agent-run-guardrail.ts}`, `apps/api/src/modules/agent-admin/{agent-run-history.controller.ts,agent-admin.module.ts}`
- Console: `apps/admin-console/src/features/agents/api/{types,client,keys,hooks}.ts`, `components/{agent-runs-tab,agent-run-detail,agent-run-labels,agent-detail,agents-screen}.tsx`
- Artifacts regenerated: `apps/api/route-manifest.json`, `apps/api/openapi.json`, `apps/admin-console/src/server/api-docs/openapi.{admin,business}.json`, `packages/vox-node/src/resources/admin/{admin-namespace,agent,schemas}.ts`
- Tests (new): async-contract `run-protocol.run-failed-guardrail.task1086.test.ts`; harness `test_task1086_run_failed_guardrail.py`; applications `agent-run-ledger.task1086.test.ts`, `agent-run-history.service.task1086.test.ts`; api `agent-text-stream.task1086.test.ts`, `agent-run.service.task1086.test.ts`, `agent.controller.ledger.task1086.test.ts`, `agent-run-history.controller.task1086.test.ts`, fixture `fake-text-stream.ts`; e2e `apps/api/tests/e2e/agent-run-history-cross-tenant.spec.ts` (written, not run); console `agent-runs-tab.task1086.test.tsx` (axe), `agents-screen.runs-deep-link.task1086.test.tsx`, `agents-api.runs.task1086.test.ts`.
- Existing tests updated for the stream-mode run executor / kept input: `agent.controller.runs.task1038.test.ts`, `agent.controller.runs-fixes.task1038.test.ts`, `agent.controller.stream-ticket.task1038.test.ts`, `agent-run.service.task1038.test.ts`.

### Not done / follow-ups
- Draft-agent bench runs (`admin/agents/:id/test` + `test/finalize`) are NOT recorded — the input is gone by finalize time; recording them needs a RUNNING row at submit keyed by the TEXT task id (AgentService change).
- Speech (`/speech`) and batch transcription (`/transcriptions`) are not in the ledger (no run form).
- Reveal is gated by the class gate (`manage:Agent`), not a narrower PHI role check like the composed-prompt inspector — owner decision whether to narrow it.


## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-21 — implemented in lane `task-1086` (ledger, history routes, token frames, `run.failed.guardrailNotices`, console Runs tab); status Review.
