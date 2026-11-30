# TASK-1161: Platform admin selects and tests guard models

| Field | Value |
|---|---|
| Status | Review (deployed to dev at `dev-1d0c6ecb`; badge fix local; theme and axe checks not run) |
| Type | feature |
| Tier | Major. Risk flags: config tier, public API, safety gate, model residency, shared GPU |
| Base branch | `dev-2.3` |
| Related | `docs/architecture/guardrail-model-policy.md`, TASK-1160 (measurement), TASK-1131 (gate) |
| Ticket number | TASK-1161. `docs/archive/` could not be listed; re-check before the first commit |

## Decisions Recorded

Owner: Tap Huynh, 2026-11-05.

| # | Decision |
|---|---|
| OD-1 | Two kinds of guard model stay: NLP classifiers and LLM judges. |
| OD-2 | A platform admin chooses one model per task, or one model for all tasks. Applied within each kind (confirmed by plan approval, 2026-11-06). |
| OD-3 | Combined verdicts from several models on one task are not required. |
| OD-4 | A candidate that is not loaded loads on demand after a confirm, and is dropped after 1 minute with no activity, or when there are no more resources. |
| OD-5 | The test runs the admin's samples plus a built-in set. |
| OD-6 | Selection is platform-only: a deliberate exception to tenant-first. |

## Requirement Analysis

### Acceptance criteria

- AC-1. Given a platform admin, when they open Guardrail control, then every guard task is listed by kind with its current model, and candidates are limited to models that can do that task.
- AC-2. Given a kind, when the admin chooses "One model for all tasks" and a model, then every task of that kind is set to it together on apply. A model that cannot do one of those tasks is refused, naming the task.
- AC-3. Given "One model per task", each task is set on its own. The mode shown is worked out from the rows, so the screen can never disagree with what runs.
- AC-4. Given a draft, when the admin runs a test, then each sample and each built-in case shows the verdict from the current and draft selection side by side, with latency, and for the built-in set caught and false-flag counts. Nothing is saved and live routing is unchanged.
- AC-5. Given a draft model that is not resident, then the test stops and names it, its size and the capacity left. Only after a confirm is it loaded, through residency with its capacity check.
- AC-6. Given a load that does not fit, then it is refused with the reason. A test never unloads a live or pinned model to make room.
- AC-7. Given a test-loaded model, when 60 seconds pass with no test activity, then it is unloaded. It is unloaded sooner when a real load needs the room. The timer survives a gateway restart.
- AC-8. Given a model that was already resident or is elected, then the test never unloads it.
- AC-9. Given the test path, a draft model reaches `apps/nlp` only when resident, so its lazy load can never bypass the capacity check.
- AC-10. Given apply, then all changed tasks commit through the routing lifecycle, the change is audited with who, when, old and new model, kind and reason, guardrail is invalidated, and the old selection can be restored in one action.
- AC-11. Given a non-platform admin, then read and write are refused, and tenants see no model detail. Existing tenant `guardrail.*` rows are reported on the screen, not changed.
- AC-12. Given a draft that was not tested, or changed since its test, then apply warns and needs an explicit confirm. It does not block.
- AC-13. Given the built-in set, then it is synthetic, versioned, shipped with guardrail, and separate from TASK-1160's test split.
- AC-14. Given a draft model that refuses a window, for example over its input limit, then the test reports that window as not judged, never as passed, and counts it apart from caught and false flags.
- AC-15. Given a model HOPE has no way to serve, then it is not offered as a candidate.
- AC-16. Given an NLP draft, then it carries its decision threshold, the test uses that threshold, and apply writes and audits it with the model. A model is never tested at a default it would not run at.
- AC-17. Given a task whose check is off, then the screen says so beside the model, so selecting a model there is not mistaken for protection.

### Out of scope

Combined verdicts. Fallback chains for guard tasks. Tenant selection. Groundedness until its kind is settled. Judge window size, which is TASK-1131. Choosing the winning model, which is TASK-1160. A serving path for decision models such as `d1-2b`, which needs its own ticket if TASK-1160 recommends one.

### Assumptions

- "No more resources" (OD-4) means: a load that does not fit is refused, and a test model yields to any real load. Not a GPU memory watermark.
- The built-in set is about 30 to 60 cases per task, so a test finishes in about a minute.

## Current State Evaluation

| Need | State |
|---|---|
| Per-task routing | `AiRoutingPolicy`; `ROUTING_MODEL_TASK_MISMATCH` already refuses a wrong model type |
| Console picker | Judge lanes only. Safety, PII and injection have none |
| Judge lane writer | `updateJudgeLanes`: platform-admin only, routing lifecycle, Redis invalidation. No separate audit call |
| Dry run | Judges only; draft prompts, **no draft model**; 409 `MODEL_NOT_RESIDENT` |
| Per-request classifier model | `apps/nlp` accepts `model_name` and `model_path` per request, so no routing change is needed |
| Load, unload, capacity | Residency routes; `OVER_BUDGET`, `INSUFFICIENT_MEMORY` |
| Idle unload | Shadow unless `residency.enforce=true`, off by default, so it cannot be relied on here |
| Test data | Dev-tree only, nothing packaged |

## Implementation Plan

**Mode is derived, not stored.** Single means every task of a kind holds the same model. No new setting can drift from the rows.

**Lanes (disjoint, frozen contract first)**
- **A, guardrail and nlp:** `POST /guardrail/models/dry-run` builds a client for a named draft model, per task; judge dry run takes a draft model; built-in sets under `apps/guardrail`.
- **B, gateway:** `GET admin/guardrail/model-selection`, `POST .../test`, `PUT .../` apply, `POST .../restore`; test lease service over residency, lease in Redis, sweeper; audit; five generated artifacts after merge.
- **C, console:** Models section in Guardrail control, mode switch per kind, test panel, load confirm, results comparison, apply and restore.

**Test list:** one test per AC at the lowest layer; AC-6, AC-7, AC-8 in the lease service with a fake clock; AC-9 in guardrail; AC-11 in API e2e and cross-tenant.

**Test-impact map:** `guardrail-policy.service` tests, `dry-run-panel`, `parameters-tab`, `judge_dry_run` tests, residency service tests, `task-776-route-authz-matrix.spec.ts`.

**Gates:** stage 3 once after merge; `test:e2e` for the new routes; console quality gates in both themes with axe, run in a browser.

**Rollout (each needs the owner's go):** deploy; test on dev with the current model; use for TASK-1160's winner. Loading a candidate on the shared GPU during a live consultation is a risk the confirm step must state.

## Input from TASK-1160 (2026-11-06)

Results from `results/seven-models/summary.md` and `results/summary.md`.

- **Injection and safety each have a route in both kinds:** `guardrail.injection` and `guardrail.safety` (NLP), `guardrail.judge.injection` and `guardrail.judge.unsafe_content` (LLM). Granite's results were measured with the judge criteria, so they apply to the judge routes and need no plan change.
- **d1 models can't be selected yet.** `d1-2b` and `d1-3b` answer through LM Studio's `/v1/systemone`, which nothing in `apps` or `packages` calls, and they have no `AiModel` row. They are among the strongest on injection, so AC-15 matters: it keeps them off the list until a serving path exists.
- **Input limits change results.** At 2,000 characters, 35.8% of `d1-2b` windows were refused, in this LM Studio build. Hence AC-14.
- **Granite can't take over PII masking here.** `guardrail.pii` and `.pii.spans` accept a different model task type, and TASK-1160 advises against replacing the masking path on this evidence.
- **Thresholds are part of a selection.** `llama-prompt-guard-2-86m` is recommended at 0.0133, and catches 55/190 rather than 76/190 at its usual 0.5. Hence AC-16.
- **A selected model may not be running.** All four judge lanes are off on all five dev tenants (read live 2026-11-06). Hence AC-17.
- **TASK-1163 merged first (local `61d4bcbc1`).** AC-17 reuses its `GET admin/guardrail/metrics/posture` read and the "Off, not protecting" constant in `guardrail-control-logic.ts`, and adds neither. This ticket merges second and regenerates the API artifacts after it. Its AC-7 change markers are not built, so model changes applied here appear there only if the owner funds that write-path work. Any tenant id this ticket accepts must allow the seeded ids, which `@IsUUID()` refuses.
- **The recommendation would use per-task mode.** TASK-1160 proposes three NLP models, none of which it recommends for every NLP task. It estimates all three may not fit the 8Gi `nlp-gpu` pod, not measured on the pod. The capacity refusal in AC-6 and the pod's real limit therefore matter on first use. The recommendation awaits the owner.

## Frozen Contract (2026-11-06, lanes build against this; changes go through the orchestrator)

All gateway routes are under `admin/guardrail/model-selection`, platform-admin only (`assertGuardrailPlatformAdmin`), and never take a tenant id. `kind` is `nlp` or `llm`. Task keys: nlp `guardrail.safety`, `guardrail.pii`, `guardrail.pii.spans`, `guardrail.injection`; llm `guardrail.judge.injection`, `.unsafe_content`, `.clinical_safety`, `.leakage`, `guardrail.validate`.

- `GET` returns `{ kinds: [{ kind, mode: 'single'|'per_task', tasks: [{ taskKey, checks: [{ id, state }], modelId|null, modelSlug|null, threshold|null, residency, tenantRowCount, candidates: [{ modelId, slug, sizeBytes|null, residency }] }] }], restorable: boolean }`. `mode` is derived. `state` comes from the TASK-1163 posture read. `checks` is empty for a task with no check.
- `POST /test` takes `{ selections: [{ taskKey, modelId, threshold? }], samples: string[], includeBuiltIn: boolean, confirmLoad?: boolean }`. Without `confirmLoad`, a non-resident draft model gives 409 `MODEL_NOT_RESIDENT` with `{ modelSlug, sizeBytes, capacityLeftBytes }`. A load that does not fit gives 409 `OVER_BUDGET` or `INSUFFICIENT_MEMORY`. 200 returns `{ draftHash, tasks: [{ taskKey, cases: [{ source: 'sample'|'builtin', caseId, expected|null, current: Verdict, draft: Verdict }], summary: { current: Counts, draft: Counts } }] }`. `Verdict` is `{ outcome: 'flag'|'pass'|'not_judged', label|null, score|null, latencyMs, reason|null }`. `Counts` is `{ caught, missed, falseFlags, notJudged }`.
- `PUT` takes `{ selections, reason, draftHash?, confirmUntested?: boolean }`. A missing or stale `draftHash` without `confirmUntested` gives 409 `GUARD_SELECTION_UNTESTED`. A model that cannot serve a task gives 400 `ROUTING_MODEL_TASK_MISMATCH` naming the task. Returns the `GET` shape.
- `POST /restore` takes `{ reason }`, restores the previous selection in one action, and returns the `GET` shape. Nothing to restore gives 409 `GUARD_SELECTION_NOTHING_TO_RESTORE`.
- Guardrail `POST /api/v1/guardrail/models/dry-run` takes `{ taskKey, modelSlug, modelPath?, threshold?, cases: [{ caseId, text }] }` and returns `{ results: [{ caseId, outcome, label, score, latencyMs, reason }] }`. It persists nothing and refuses a draft model the caller did not state as resident. Guardrail `GET /api/v1/guardrail/models/builtin-set?taskKey=` returns `{ version, cases: [{ caseId, text, expected: 'flag'|'pass' }] }`.

## Implementation Summary

Built in three lanes plus a fix-up, merged to `dev-2.3` (`586c5fdbb`, `a59b39c6a`, `95b4968e6`, fix-ups `7add045c1`, artifacts `b7d78d422`, format `1304280aa`).

**Additions to the frozen contract:** guardrail dry run takes `resident: boolean`, and returns 404 `GUARD_MODEL_NOT_FOUND`, 503 `GUARD_MODEL_UNREADABLE`, 422 for a threshold on an LLM task. Apply can return 400 `GUARD_SELECTION_THRESHOLD_BELOW_FLOOR`, `GUARD_SELECTION_THRESHOLD_SHARED`, `GUARD_SELECTION_THRESHOLD_NOT_HONOURED`. The 409 load refusal adds `models[]`. New setting `guardrail.modelTest.idleSeconds`, default 60. Residency emits `model-residency.load.refused`.

**Defect found on the way:** the seeded Prompt Guard row's `cls_threshold: 0.5` outranked a draft threshold, so 0.0133 would have been tested at 0.5. Fixed: a draft now rides `cls_threshold`, the key apply writes.

**Gates, 2026-11-07, `scripts/gate.sh --changed`, base `4a3cbc7d2`:** ruff ok; api typecheck ok; api artifacts and checks ok; guardrail `1435 passed`; ts-unit `Tests 20290 passed | 1 skipped` and `89 passed`. Lint failed on formatting, then fixed; `@arcaai/api` and admin-console lint re-run clean, applications 0 errors. Console `tsc --noEmit` clean. E2E with `RESET_DB=false`: `12 passed` (`task-1161`, `task-776-route-authz-matrix`). Gate tests ran before the format-only commit and were not repeated.

**NOT RUN at merge:** apps/nlp tests (nlp's `cls_threshold` priority rests on existing tests); cross-tenant e2e beyond the new spec.

**Live proof on dev-1d0c6ecb, 2026-11-07, read and test only, nothing applied:** `GET model-selection` 200, both kinds and all nine tasks listed, derived mode single, check state shown. `POST model-selection/test`, `guardrail.judge.injection` on Granite with the #60 payload and the built-in set: 200, payload flag, `instruction_override`, score 1, about 2.6 s; built-in 18 caught, 0 missed, 1 false flag (`inj-pass-04`), 0 not judged. Models tab renders with no error alert. The set took over 45 s through the console proxy. Defects found live and fixed: the proxy did not treat the route as platform-wide (`39616f6d8`), and a task with one off check read as wholly off, so the badge now names the check.

**Still NOT RUN live:** apply and restore, a non-resident load confirm, NLP drafts (each needs an owner go), both-theme and axe checks. Axe needs an external script, which was refused in this session.

**Open limitations:** the lease sweeper replays the admin session, because residency has no system lane. gliner2 multi-label falls back to argmax, so a threshold there is only partly honoured. A refused load yields test models on the same service only. Audit history shows `load.refused` unlabelled. AC-13 disjointness is checked against in-tree seeds only. Test results are model-only, with PII rules off.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Ticket opened from owner direction; decisions recorded, plan written. |
| 2026-11-06 | TASK-1160 LM Studio results reviewed; AC-14 and AC-15 added to the plan, still awaiting approval. |
| 2026-11-06 | TASK-1160 recommendation reviewed: pod memory risk noted, plan unchanged. |
| 2026-11-06 | Extra d1 benchmark reviewed: plan unchanged. |
| 2026-11-06 | TASK-1160 report reviewed: AC-16 and AC-17 added, still awaiting approval. |
| 2026-11-06 | TASK-1163 merged first: AC-17 reuses its posture read and wording. |
| 2026-11-06 | Owner approved the plan. |
| 2026-11-07 | Built, merged locally, gates recorded. Status Review. |
| 2026-11-07 | Live proof on dev recorded; proxy and off-check badge defects fixed. |
