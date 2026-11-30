# TASK-1179 — Agent attribution through peer service calls (NLP "No agent" rows)

| Field | Value |
|---|---|
| Status | **Completed** (owner closed 2026-11-13): deployed to dev (`dev-d5406259`, 2026-11-12 14:51 UTC; still live in `dev-dbe6e872`). AC-8 passed on logs and in the AI Activity screen (2026-11-13 e2e run) |
| Type | bugfix |
| Tier | **Major**, because it changes the internal service-to-service contract (a new optional body field) across `packages/py-obs`, `apps/guardrail`, `apps/nlp`, `apps/text` |
| Branch | `dev-2.3` |
| Related | TASK-1166 (L3 `agentSlug` on attempt rows; F-10 "NLP calls are their own request", `9feb5ae5d`), TASK-1150 (attempt rows), TASK-1015 (peer `X-Request-Id`), TASK-1050 (screen `agent_slug`) |

## Summary

AI Activity showed every NLP guard/NER row as **"No agent"** because the agent stopped at guardrail's
screen body. Now guardrail forwards it to NLP and the text judge as an explicit `agent_slug` body
field. NLP writes it on the attempt row, and every hop puts `agentSlug` on its log lines.
It is attribution only and selects nothing. Completed 2026-11-13: deployed to dev, and AC-8 passed in Loki and AI Activity.

## Requirement Analysis

### Evidence (dev cluster, 2026-11-12)

One request (`f09b7422…`, tenant `01a17699…`, 09:02 UTC) traced in Loki:
`text POST /generate` → `guardrail /screen/inbound` → 5× `text /internal/judge` (granite-guardian)
→ `guardrail /screen/outbound` → `nlp /guard/classify` ×2 + `/guard/pii` ×2.
No NLP or judge log line carried an agent. Only the screen's evaluation record did.

### Where the agent was lost

| Hop | Before | After |
|---|---|---|
| caller → text `/generate` | body `agent_slug` → text rows ✔ | + `agentSlug` on log lines |
| text / harness → guardrail `/screen/*` | body `agent_slug`, evaluation record only | + bound for the request (log lines) |
| guardrail → nlp `/guard/*` | ✘ not sent | body `agent_slug` |
| guardrail → text `/internal/judge` | ✘ not sent | body `agent_slug` → log lines (the judge writes no attempt rows) |
| nlp attempt row (REST + WS) | ✘ `ModelCall` had none | `agent_slug` from the body |

### Acceptance criteria

- **AC-1** `bind_agent_slug(v)` binds `agentSlug` on the request's log lines only for a valid slug token, never replaces a bound one with an invalid one, and `clear_request_context` drops it.
- **AC-2** Peer HEADERS are unchanged: the agent is never a header (OD-1).
- **AC-3** Guardrail `/screen/inbound|outbound` binds its body `agent_slug`, and every nlp and judge call made while screening carries `agent_slug` in the body. No agent means no field is sent.
- **AC-4** Every nlp metered request model accepts an optional `agent_slug`. The attempt row carries it (REST and WS, per message), and a malformed slug is dropped, never refused.
- **AC-5** Text `/internal/judge`, `/generate` and `/translate` bind their body `agent_slug` for their log lines.
- **AC-6** The agent changes nothing in any answer (attribution only).
- **AC-7** Rollout order does not matter: every receiver ignores unknown body fields (verified: nlp schemas and `JudgeRequest` are not `extra="forbid"`).
- **AC-8** Dev cluster after deploy: new `guard.*` rows for an agent-driven generation show the agent in AI Activity, and Loki lines carry `agentSlug`.

### Out of scope

- Re-grouping NLP calls under the parent request (F-10 stands).
- Backfilling existing rows.
- The gateway's direct NLP proxies (`apps/api/src/modules/ai-inference/ai-inference.client.ts`): no agent runs them.

### Owner decisions (2026-11-12, approved by the owner in session)

- **OD-1 Transport: explicit body field** (`agent_slug`), not an ambient header. Implemented so:
  on the wire it is always an explicit body field. Inside guardrail, the screen route binds the
  value it received, and the two peer clients read it back (`bound_agent_slug()`) when they build their
  bodies. This keeps the change out of the per-request client construction in `core/dependencies.py`.
- **OD-2** (only needed for an ambient header): not needed after OD-1.
- **OD-3 Harness: include it.** Finding: harness's NLP calls run for NO agent. `extract_entities` /
  `nlp_extract_entities` select through the `nlp.ner` routing policy, `core.classify` through a node
  `modelSlug`, and none of `ExtractEntitiesInput`, `DeriveContextInput`, `NodeActivityInput` or
  `TrajectoryContext` carries an agent. Their "No agent" is correct today. Harness's `guardrail_check`
  already sends `agent_slug` to the screen, so that path is attributed by this ticket.
  **Resolved (owner: "Attribute harness too", 2026-11-12):** a deeper sweep found the one harness
  NLP call that DOES run for an agent: `core.agent` running a NAMED_ENTITY_RECOGNITION agent
  (`_run_ner`, `temporal/interpreter/nodes/core.py`). It now sends `agent_slug=resolved.slug`
  through `NlpClient.classify_tokens_raw(agent_slug=…)`. The slug comes from the activity's own
  resolved agent, so no Temporal payload or `workflows.py` change was needed and replay is unaffected.
  Clinical NER, `core.classify` and loop derive actions still send none, which is correct because no agent runs them.
- **OD-4 Logs: yes.** `agentSlug` is on every log line of the request in text, guardrail and nlp.

## Implementation Plan

As built, in this order:

1. `packages/py-obs`: `bind_agent_slug()` / `bound_agent_slug()` in `hope_obs/logging.py`, exported.
2. `apps/nlp`: `AgentAttribution` base in `schemas/common.py`, inherited by every metered request
   model (guard ×4, classify ×3 and its WS messages, diagnosis). `ModelCall(agent_slug=…)`, and
   `_open_call` binds it. The WS path is row-only, because one socket's log context spans every message.
3. `apps/text`: `JudgeRequest.agent_slug`; `judge`, `generate` and `translate` bind it.
4. `apps/guardrail`: both screen routes bind `request.agent_slug`. `NlpGuardClient._post` and
   `TextJudgeClient._send` add `agent_slug` to the body when one is bound.

### Test list

| AC | Test | Seen RED |
|---|---|---|
| AC-1, AC-2 | `packages/py-obs/tests/test_agent_context_task1179.py` (5) | ImportError: `bind_agent_slug` |
| AC-3 | `apps/guardrail/src/guardrail/tests/test_task1179_agent_attribution.py` (7) | 4 failed (body carried no agent; route bound none) |
| AC-4, AC-6 | `apps/nlp/tests/test_task1179_agent_attribution.py` (15) | 11 failed (`KeyError: 'agent_slug'`); WS 1 failed `[None, None]` |
| AC-5, AC-6 | `apps/text/src/text/tests/unit/test_task1179_judge_agent.py` (4) | judge `[None] != ['soap-note-writer']`; generate likewise |
| AC-8 | dev cluster | PASS (Loki + AI Activity e2e, 2026-11-13) |

### Test-impact map

| Existing test | Result |
|---|---|
| `packages/py-obs/tests/test_propagation.py` (pins exact header dict) | unchanged, green: no header added |
| `apps/nlp/tests/test_inference_attempts_task1150.py` | green, no edits |
| `apps/guardrail/.../test_task1050_screen_evaluation.py`, `test_peer_request_id_task1015.py` | green, no edits |
| `apps/text/.../test_judge_route.py`, `test_task1166_attempt_agent.py` | green, no edits |

## Implementation Summary

### Files changed

- `packages/py-obs/src/hope_obs/logging.py`, `__init__.py`
- `apps/nlp/src/nlp/schemas/{common,guard,classification,diagnosis}.py`, `core/inference_attempts.py`, `api/v1/ws/classify.py`
- `apps/text/src/text/api/endpoints/{judge,generate,translate}.py`
- `apps/guardrail/src/guardrail/api/endpoints/screen.py`, `services/external_nlp_client.py`, `services/external_text_client.py`
- `apps/harness/src/harness/services/nlp_client.py`, `temporal/interpreter/nodes/core.py` (`_run_ner`)
- New tests: the four files above, plus `apps/harness/src/harness/tests/unit/temporal/test_task1179_ner_agent_attribution.py`
  (RED: `KeyError: 'agent_slug'` and `TypeError: unexpected keyword argument 'agent_slug'`).

### Gateway NER agents (owner: "Yes, fix gateway too", 2026-11-12)

`AgentInvocationService.invokeNer` (`packages/applications/src/services/agent/agent-invocation.service.ts`)
now sends `agent_slug: resolved.slug` in its `/classify/tokens` body. Test: `agent-invocation.ner.task930.test.ts`
gains "TASK-1179 — names the agent as `agent_slug`…" (RED: `expected undefined to be 'medical-ner'`; it also
pins that no header names the agent). No DTO or route changed. This is an outbound body to a Python
service, not a request this gateway accepts.

No DB, migration, route, gateway or UI change.

### Gate evidence

Stage ③, 2026-11-12, on the working tree (uncommitted):

| Gate | Result |
|---|---|
| `pytest packages/py-obs/tests` | `188 passed` |
| `pnpm nlp:test` | `1314 passed, 6 skipped, 3 deselected` |
| `pnpm guardrail:test` | `1456 passed` |
| `pnpm text:test` | `3020 passed, 4 skipped, 16 deselected` |
| `pnpm nlp:lint`, `guardrail:lint`; ruff on changed text and py-obs files | `All checks passed!` |
| black `-l 100` on all changed and new files | clean |
| `pnpm nlp:typecheck`; `mypy packages/py-obs/src` | `Success: no issues found` |
| `pnpm guardrail:typecheck` | 1 error, **pre-existing**: `screen.py` `to_thread` arg type at the `with_rule_region_spans` call (the line is not in this diff) |
| `pnpm text:typecheck` | 1 error, **pre-existing**: `providers/pool.py:651` (untouched) |
| `ruff check packages/py-obs` | 1 error, **pre-existing**: `logging.py:213` E501 (this diff starts at line 222) |
| `tests/contracts/test_observability_parity.py` | `1 failed, 58 passed`, **pre-existing**: `test_no_service_reads_snake_case_request_context_keys` flags `nlp/core/inference_attempts.py` and `tts/routing/attempt_meter.py`. HEAD already has `get_contextvars` plus the `"tenant_id"` row key (`git show HEAD:…` lines 84–87), and tts is untouched. The regex can't tell a row key from a context read. |
| `pnpm harness:test` (includes replay-compat) | `5705 passed` |
| `pnpm harness:lint` | `All checks passed!` |
| `pnpm harness:typecheck` | 17 errors, **pre-existing**, none in changed lines (`vital_limits.py`, `eval/judge/*`, `activities.py:3352`, `core.py:2158,2705`) |
| black on harness changes | `core.py` hunks at 3008 and 3644 are **pre-existing**; this diff is at 3560 |
| `vitest related agent-invocation.service.ts --run` (applications) | `Test Files 1019 passed`, `Tests 13518 passed` |
| `pnpm --filter @arcaai/applications typecheck` | clean |
| eslint on `agent-invocation.service.ts` | 0 errors. 2 prettier warnings at lines 340 and 647 were already there; this diff is at line 992 |
| e2e / migration / UI | NOT RUN: not applicable (no route, schema or screen change) |
| Dev deploy | `d54062593` pushed; pipeline #1668 green after two retries (runner network timeouts to Docker Hub, the Trivy DB and the registry, no code failures); promote commit `4aafedb`; Argo CD `hope-v2-dev` Synced/Healthy at 2026-11-12T14:51:02Z |
| AC-8 dev cluster (logs) | PASS, from Loki. Request `034ebd7d…` (tenant `01a17699…`, 2026-11-12 17:53 UTC): text `generation.audit` and `text.egress.applied` carry `agentSlug: casenote-finalization`; guardrail `guardrail.screen.decided` and its httpx lines for `POST nlp /guard/classify` ×2 and `/guard/pii` ×2 carry the same agent; nlp then posted its attempt rows (`POST /internal/inference-attempts?service=nlp` 200 at 17:53:01). Earlier request `01a1d041…` (14:55 UTC): nlp's in-handler lines (`nlp.gliner2_guard.loading/ready`, `guard_dispatch.batcher_created`) carry `agentSlug: case-notes-pre-summary`. Over 8 h: guardrail 206, text 456, nlp 5 lines with `agentSlug` |
| AC-8 dev cluster (AI Activity rows) | PASS, read in the admin console (`admin.taphuynh.dev`, super admin). (1) BCMCH production traffic, last 24 h, filter agent `casenote-finalization` + task Medical NLP: 25+ `guard.classify` / `guard.pii` rows attributed, including the 17:53 UTC request. (2) e2e on `dev-dbe6e872` (pipeline #1676, Argo `6bb67f4` Synced/Healthy 00:48:55 UTC), working tenant Global, Agent Studio live runs: `medical-ner` run → 1 row `classify.tokens` agent `medical-ner` (gateway `invokeNer`); `casenote-finalization` run (21.5 s) → `generate_stream` + 9 `guard.*` rows, all agent `casenote-finalization`. 12 of 12 Global attempts attributed, none "No agent". Loki agrees: `hope_agent_slug` on nlp `nlp.classify.tokens_done`, text `judge.completed` ×5 and egress, guardrail `screen.decided` |
| Out of scope (expected "No agent") | BCMCH `classify.tokens` rows every ~11 s come from the live-documentation NER (`live-tool-registry.ts:216`, started by `recording/start`). That path picks its model from the `nlp.ner` routing policy and runs no agent, so "No agent" is truthful there. The same applies to `summary.service.ts:2273` |
| Log label change (TASK-1180, not this ticket) | Since the TASK-1180 D1 Alloy rollout (~00:02 UTC 2026-11-13) Loki streams are labelled `k8s_namespace_name` / `service_name`, with fields as structured metadata (`hope_agent_slug`, `hope_tenant_id`, `hope_request_id`). Queries on `{namespace=…, app=…}` now return nothing |
| Known limit | nlp ACCESS lines (`request.start` / `request.complete`) carry no `agentSlug`: the access middleware logs outside the handler's context, and the agent is bound only once the handler parses the body. The attempt row and every in-handler line carry it, which is what OD-4 required |

## Change History

| Date | Change |
|---|---|
| 2026-11-12 | Ticket opened from the dev-cluster investigation; plan drafted. |
| 2026-11-12 | Owner approved with OD-1 explicit body field, OD-3 include harness, OD-4 log field. Implemented py-obs, nlp, text, guardrail (TDD). The harness finding was raised back to the owner (OD-3). |
| 2026-11-12 | Harness `_run_ner` and gateway `invokeNer` attributed (owner). Committed `d54062593`, deployed to dev as `dev-d5406259`. |
| 2026-11-13 | AC-8 log evidence collected from Loki (request `034ebd7d…`, `casenote-finalization`). Status set to Review pending the AI Activity check. |
| 2026-11-13 | e2e on dev after `dev-dbe6e872` rolled out: Agent Studio runs of `medical-ner` and `casenote-finalization` in Global; all 12 AI Activity attempts attributed. AC-8 PASS. Awaiting owner closure. |
| 2026-11-13 | Owner closed the ticket. Status Completed. |
