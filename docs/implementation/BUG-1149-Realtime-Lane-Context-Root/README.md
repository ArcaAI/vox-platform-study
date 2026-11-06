# BUG-1149 — Realtime lane `context` root is missing the clinical keys

| | |
|---|---|
| **Status** | Review (merged `6f4759397`; included in deployed `ddcbf4dce`) |
| **Type / tier** | bugfix / Standard, touches `packages/applications` only |
| **Found by** | Cluster e2e, 2026-11-04, image `dev-915e4970` |
| **Approval** | Owner approved fixing e2e findings, 2026-11-04 (relayed by the orchestrator) |
| **Number** | `1148` is taken by `TASK-1148-Blob-Download-URL-Public-Endpoint`, so this is `1149` |

## Requirement Analysis

**Reported:** `Realtime lane node degraded` every ~10 s, `n_summary_revisit`, `prompt_variable_unresolved:
context.current_department, context.safe_age, context.safe_dob, context.safe_gender, context.safe_vitals,
context.visit_type (agent 'uat-orth-summary-revisit')`, said to occur only in encounter 2 of a same-day revisit.

**Acceptance criteria**

| # | Given / When / Then | Test (`live-documentation.context-alias.bug1149.test.ts`) |
|---|---|---|
| 1 | Given the seeded revisit agent, when a second session on one consultation flushes, then the model is called with the department, visit type, demographics and vitals filled in | `encounter 2 of a same-day revisit…` |
| 2 | Given the seeded new-visit agent, the same | `encounter 1 / a new visit…` |
| 3 | Optional names neither lane publishes keep the template's own `default(...)` | `the optional declared names…` |
| 4 | The run context has the durable lane's shape: each key flat and under `trigger.context` | `publishes each key flat AND…` |
| 5 | An absent visit type stays absent in both views | `an ABSENT visit type stays absent…` |

**Out of scope:** document templates, prompt bodies, seeds, `workflows.py`, the harness. **Assumptions:** the
cluster agents match the seed snapshot, which the byte-identical RED reason supports.

## Current State Evaluation

### The report's premise does not hold

Loki, `hope-v2-dev`, `hope-api`, 24 h to 2026-11-04 05:15 UTC, `Realtime lane node degraded`:

| Agent | Lines | Reason |
|---|---|---|
| `uat-heme-summary-new-visit` | 44 | `prompt_variable_unresolved` |
| `uat-gen-summary-revisit` | 28 | same |
| `uat-heme-summary-revisit` | 27 | same |
| `uat-orth-summary-revisit` | 26 | same |
| `hematology-new-visit-summary` | 25 | same |
| `uat-orth-summary-new-visit` | 22 | same |
| `uat-gen-summary-new-visit` | 11 | same |

New visits degrade identically, on both sessions of a consultation (`384631dd7354`: `n_summary_new` 10 + 12
lines). Consultation `6ae80d029c68`, the reported one, degraded in both sessions (12 + 14), not only the second.
So there is no encounter-2 branch to find. Three further lines are a different fault: `Agent 'hematology-*' is
pinned to vN but the active published version is vN+1`.

### Root cause

- The UAT prompts read `{{context.safe_age}}` (`seed/30-arcaai-uat-content.generated.ts:2138`, `:2205`).
- The realtime lane published only the nested view, `{ trigger: { context } }` (`live-documentation.service.ts`,
  `realtimeRunContext`).
- `livePromptScope` (`live-documentation.service.ts:532`) makes the scope's `context` root that `trigger`,
  unwrapping it only when the agent's frozen schema declares a single kind. The UAT agents pin no schema, so
  the root was `{ context: {...} }` and `context.safe_age` was absent. `core.agent` then fails closed.
- The durable lane renders the same prompt because `payload_refs.publish_trigger`
  (`apps/harness/src/harness/temporal/interpreter/payload_refs.py:60`) publishes every key flat and nested, so
  its `context` root has them with or without a pin.

Earlier tickets fixed the pinned case (TASK-947 R1 #1); the unpinned case was pinned by a test as "unchanged".

### Answers to the questions asked

| Question | Answer |
|---|---|
| How does the realtime lane build `context`? | `realtimeRunContext` builds the values once per flush; `livePromptScope` derives the `context` root from `trigger` plus the frozen schema |
| Why does encounter 2 differ? | It does not. Every session of every unpinned `{{context.*}}` agent fails |
| Should the node run in the realtime lane? | Yes. The graph authors it `execution: { lane: realtime, cadence: perTurn }`, the durable run skips realtime nodes that have a live owner, and it is the only producer of the running note |

### What the user lost

The live running note, on every UAT consultation, for the whole session. `Live summary flush` for
`6ae80d029c68`: `flushFailed: true`, `degradeReason: generation_failed`, `textFailed: true`, `sectionCount: 0`,
`summaryChars: 0`, `textLatencyMs: 1` (no model call), `entityCount: 20`. The `summary.snapshot` frames carried
entities and no note. Spend on the model was zero, not merely wasted.

The final note was not lost: it is composed from the transcript through the note plan (`readLiveHandoff`), and
the same consultation logged `Note plan composed for the live handoff` then `Harness draft persisted`.

## Implementation Plan

1. RED: run the real seeded ORTH prompts, declarations and bindings through a flush.
2. GREEN: publish the durable lane's shape from `realtimeRunContext`.
3. Keep an unknown visit type absent rather than `Medical examination`, since the flat view would otherwise give
   prompts a new way to read that default.
4. Update the one test that pinned the defect.

Rejected: making `livePromptScope` unwrap regardless of schema, because `context.context.x` would stop resolving
for unpinned agents and the lane would still differ from the durable shape. Pinning a schema on the UAT agents,
because it needs a data change for every tenant with this pairing and leaves the lanes different.

**Test-impact map:** `live-documentation.composite-prompt.task947.test.ts` R1 #1, "without a bound schema",
asserted `['base']`, which is the defect; updated to `['base', 'revisit']`. Its header comment is corrected too.

## Implementation Summary

| File | Change |
|---|---|
| `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts` | `realtimeRunContext` returns `{ trigger: { ...context, context } }`; `visit_type` only when the session has one |
| `.../live-documentation/__tests__/live-documentation.context-alias.bug1149.test.ts` | New, 5 tests over the real seed rows |
| `.../live-documentation/__tests__/live-documentation.composite-prompt.task947.test.ts` | Outdated expectation updated, reason in the test |

No schema, migration, route, SDK, vocabulary or `workflows.py` change. A prompt receives the same keys and
values the durable lane already supplies.

### Behaviour changes to expect

- UAT live flushes now call the model, about every 10 s per open consultation, on
  `lms-gemma-4-e2b-it-qat`. They made no call before, so this load has never been observed. Not measured here.
- An unknown `visit_type` now degrades a prompt that requires it, by name, where it used to render
  `Medical examination`. It is reachable only when the consultation row read throws at session start.

### Gate evidence

RED, final test file against the unfixed service:

```
× encounter 2 of a same-day revisit: the revisit agent reaches the model…
× encounter 1 / a new visit fails the same way today…
× the optional declared names that neither lane publishes…
× publishes each key flat AND under `trigger.context`…
× an ABSENT visit type stays absent in both views…
AssertionError: the node degraded before any model call: expected [] to have a length of 1 but got +0
Tests  5 failed (5)
prompt_variable_unresolved: context.current_department, context.safe_age, context.safe_dob, context.safe_gender, context.safe_vitals, context.visit_type (agent 'uat-orth-summary-revisit')
```

The reason matches the cluster log byte for byte.

GREEN: `Test Files 1 passed (1)`, `Tests 5 passed (5)`.

Gate 2:

```
vitest related: Test Files 12 failed | 1410 passed (1422); Tests 6 failed | 17952 passed | 3 skipped
```

All 12 failed files are `packages/stt`: `Failed to resolve import "@arcaai/room"`, because the worktree build
covered only the API's dependencies. After `pnpm --filter @arcaai/room build`: `Test Files 19 passed (19)`,
`Tests 327 passed (327)`. No regression.

`pnpm --filter @arcaai/applications typecheck`: clean. ESLint on the three files: `0 errors, 11 warnings`, none on
changed lines.

### NOT RUN

Stage ③, Playwright e2e, harness pytest (no Python changed), and any cluster verification. No model was called.

### Follow-ups

1. Watch model capacity on the first UAT live session after deploy (see above).
2. On a same-day revisit the live prompt says `context_prior_visit_summary: None` while the earlier encounter
   arrives in the carry block's own section. Two statements about one fact; neither lane publishes that key, so
   it was left alone under this ticket's no-widening rule. Needs an owner decision.
3. `hematology-*` agents: version pin drift on the cluster, a separate cause.
4. `ConsultationService: A context kind validated at open could not be persisted as a context item` appears at
   session start on `6ae80d029c68`. Not investigated.

## Change History

| Date | Change |
|---|---|
| 2026-11-04 | Opened from the cluster e2e. Root cause found; the encounter-2 premise disproved from Loki. Fix and tests committed on `bug-1149-realtime-lane-prompt-context`. |
- 2026-11-04: Verified on `dev-6085c473`, ORTH S1 and S2: 0 `Realtime lane node degraded` warnings against 14 or more before; snapshots no longer carry `textFailed` or `flushFailed`; final notes took 369, 208 and 225 s against 413, 179 and 309 s, one run each, so this does not measure added model load.
- 2026-11-05: Issue audit corrected the stale status header. Fix confirmed in deployed `ddcbf4dce`.
