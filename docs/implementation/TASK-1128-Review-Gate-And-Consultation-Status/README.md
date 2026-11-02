# TASK-1128 — Review gate and consultation status: state the design, show the review outcome

| Field | Value |
|---|---|
| Status | Pending |
| Type | docs + bugfix (small) |
| Tier | Major by rule. Risk flag: public API contract (a new run field, route docs). Size is small |
| Priority | P2. Nothing is signed wrongly; integrators and operators can misread two status values |
| Repos | hope-v2 dev-2.3 |
| Source | TASK-1118 findings F-37, F-35 |
| Related | TASK-1137 (owns proving the Sign to EMR path on the cluster; F-37 path verification). TASK-1068 (Sign to EMR scenario; run reconcile). TASK-972 Lane 3, read from code comments only (sign-off releases the gate). TASK-1045 (11be76da5, `PENDING_REVIEW` projection). TASK-1116 (auto-close WORM rows, adjacent). TASK-1072 (holds, adjacent) |
| Depends on | None. TASK-1137 confirms the closing path at runtime |

## Summary
From code, F-37 is by design: approving the run's review node releases the graph and writes nothing on the consultation. Only a clinician approval (`POST /consultations/:id/approve`, which Sign to EMR uses) signs it. The fix is docs plus correcting the evidence, not a new status path. F-35: the console list already shows "1 degraded step", but no surface says why or says the review timed out. Plan: name the review outcome on the run. Next: owner confirms OD-1.

## Findings covered
| ID | Sev | Finding | Evidence |
|---|---|---|---|
| F-37 | Medium (integration) | After the review gate was approved through the run API, the workflow reached COMPLETED but all 17 consultations stayed PENDING_REVIEW. Sign to EMR was not tested, so the path that closes a consultation is unverified. | results/14-workflow-runs.json |
| F-35 | Info (design) | An unreviewed gate times out after 3,600 s, and the run closes COMPLETED with `n_review` DEGRADED `review_timed_out` (GEN S1-E1, 70 min). The code treats this as never an approval, but a run list that shows only COMPLETED hides it. | results/14-workflow-runs.v1.json |

**Where the evidence differs from the finding text**
1. `14-workflow-runs.json` cannot show F-37 for 14 of its 17 rows. The script reads the consultation (`scripts/14-workflow-runs.mjs:27`, stored at `:30`) **before** it posts the decision (`:36`) and never reads it again. Tally: 14 rows `statusBefore: RUNNING`, `decideStatus: 200` (read before approval); 3 rows `statusBefore: COMPLETED` (read after).
2. Direct evidence is elsewhere: `14-workflow-runs.v1.json` has 15 rows with `statusBefore: COMPLETED`, all `PENDING_REVIEW`. One of them (GEN S1-E1) timed out rather than being approved. The conclusion holds, and the code confirms it, but "all 17 after approval" was not measured.
3. `PENDING_REVIEW` is not a stored state. The script sent no `x-hope-lifecycle: 2` header, so `status` was the legacy projection of `STOPPED` + `IDLE` + `NOTE_READY` (`packages/applications/src/services/consultation/lifecycle/legacy-status-projection.ts:9`, `:41`).
4. F-35: the console list does not show only COMPLETED. It renders "N degraded step(s)" under the badge (`apps/admin-console/src/features/workflow-runs/components/workflow-runs-screen.tsx:119-122`), and the DTO has `degraded` (`workflow-run/workflow-run.dto.mapper.ts:59`). Read from code; not seen in a browser. No run-list screenshot is in the evidence, so "hides it" was not observed. The narrower gap below stands.

## Requirement Analysis
- **AC-1** Given the OpenAPI text for `POST /workflows/:slug/runs/:runId/reviews/:nodeId/decide`, then it states the decision releases the graph only, does not change the consultation, and names `POST /consultations/:id/approve` as the clinical sign-off.
- **AC-2** Given a consultation-governed run decided through the run API, when the consultation is read after the run is terminal, then lifecycle is still `STOPPED` with `NOTE_READY` and no `ATTEST` WORM row exists. This pins the design.
- **AC-3** Given a run whose review node timed out, when it is read (`GET /workflows/:slug/runs/:runId` and `GET workflow-runs`), then it carries `reviewOutcome: "timed_out"`. Likewise `approved` and `rejected`; `null` when the graph has no review or it did not settle.
- **AC-4** Given the console runs list, when `reviewOutcome` is `timed_out` or `rejected`, then the row names it in text ("Review timed out"), not only a degraded count. Both themes; axe clean.
- **AC-5** Given `docs/architecture/overview.md`, then the lifecycle line reflects the seven-state vocabulary and the closing paths table below.
- **AC-6** Given TASK-1118, then F-37's evidence note and `scripts/14-workflow-runs.mjs` re-read the consultation after the decision, using the lifecycle header. Owned by TASK-1137 if it edits that script first.

**Out of scope**: signing from the run API. Proving Sign to EMR on the cluster (TASK-1137). Auto-close WORM rows (TASK-1116). Changing the 3,600 s timeout.

**Assumptions**: the node reason or decision can reach the run read model at terminal time. Hypothesis, because `WorkflowRun` holds only counts plus `_metadata` (`workflow-run/dto/record-run.input.ts:44-47`; `dto/workflow-run.response.ts:87`). Phase 2 confirms. If not reachable without a schema column, this ticket also gains the DB risk flag.

**Open questions**
- **OD-1 (owner)**: confirm the run API must not sign. **Recommend confirm.** A machine decision carries no clinician attestation: the sign-off path says the decision is "the graph resuming, not a second clinical act" (`summary.service.ts:1432-1436`). If the owner wants approval to sign: new ticket; needs a named clinician, the `ATTEST` WORM row, guardrail hold checks and If-Match, all of which `approve` already has. Do not add it to `decideReview`.
- **OD-2 (owner)**: should a machine credential be allowed to release a consultation-governed review gate at all? Today `svc:workflow:run:write` can (`workflows.controller.ts:406-410`), and TASK-1118 did. A code comment records this as a decision ("Under OD-2 the external consumer keeps its blind auto-approve", `summary.service.ts:1425-1427`). The source decision was not read (archived). **Recommend leave as is**, since it is harmless to the signature, and revisit under TASK-1135 scope limits. If no: refuse with a typed 403 when the run has a `consultationId` and the caller is not a human.

## Current State Evaluation
**What moves a consultation out of "PENDING_REVIEW"** (real state: `STOPPED`)
| Path | Result | Code |
|---|---|---|
| `POST :id/approve` | `APPROVED` (signs note, pins snapshot, needs If-Match) | `consultation.controller.ts:1360`; `lifecycle/consultation-approval.service.ts:156`, `:226` |
| `POST :id/close` | `CLOSED_COMPLETE` if approved, else `CLOSED_INCOMPLETE` | `lifecycle/consultation-lifecycle.service.ts:756`, `:772` |
| Sign to EMR / Copy to EMR (ALaaS) | calls `approve()` then `close()` | ALaaS `apps/audio-stream-svc/src/consultation/hope-consultation-finish.service.ts:306`, `:314` |
| Auto-close sweep | same close logic: unapproved → `CLOSED_INCOMPLETE` | `timeout-sweep/consultation-timeout-sweep.service.ts:103-105`, `:240` |
| `POST :id/start` from STOPPED | back to `RECORDING` (not a closure) | `ConsultationEntity.ts` matrix, lines 33-41 |
| Run API `decide` | **nothing** | below |

So Sign to EMR is not the only closer. Any client calling `approve`/`close` does the same, and the sweep closes as incomplete. But only `approve` signs.

**Why the run API does not move it**: `decideReview` resolves the run, forwards to the harness, emits a sys-event, returns (`workflow-exposure/workflow-exposure.service.ts:793-816`). No consultation read or write. The child `_run_review` only records the outcome and takes the branch (`apps/harness/src/harness/temporal/interpreter/workflow.py:2375-2381`).

**The link runs one way, on purpose**: approval → `afterSessionSigned` (`consultation-approval.service.ts:294`) → `releaseGoverningWorkflowReview` (`summary/summary.service.ts:1347`, `:1437`), so signing releases the gate. The comment states gate failures must never fail a signature and that "the WORM `ATTEST` row is the clinical system-of-record" (`:1425-1431`). The architecture assessment says the same (`docs/architecture/consultation-session-workflow/assessment/03-compliance-posture.md:39`, older, names `approveSummary` as sole writer of `SIGNED`). **Verdict: by design.** Status and documentation fix, not a behaviour fix.

**Timeouts**: `timedOut` gives `DEGRADED review_timed_out`, "never approval" (`workflow.py:2286`, `:2376-2380`). `approved` and `rejected` both give `SUCCEEDED` (`:2381`), so a **rejected** review also reads as a clean COMPLETED with `degradedNodeCount: 0`. That goes beyond F-35 and is covered by AC-3.

**After a timeout `n_output` still ran**: GEN S1-E1 v1 shows `n_review` DEGRADED, `n_output` SUCCEEDED, run COMPLETED. Whether `GET .../result` returns the unreviewed note was not verified. AC-3 gives a consumer the field it needs either way.

**Observed**: GEN S1-E1 ran 05:00:56 to 06:11:02 (`.v1.json`), about 70 min, matching the finding.

## Best Practice
- Temporal (https://docs.temporal.io/develop/typescript/failure-detection), R3 §5: discourages workflow-level timeouts and advises a Timer. The source supports the Timer; the explicit `approved|rejected|timed_out` outcome is R3's reading. The harness already races this way. Changes the plan: AC-3 surfaces that outcome rather than altering the wait.
- [P] R3 §5: parent status derived from, or written with, the workflow's terminal outcome, plus a reconciler. **Inference, not sourced, and I do not follow it here**: signing needs a human attestation, so deriving the consultation from the run would be wrong for this design.

## Implementation Plan
**Test list**
| AC | Test | File |
|---|---|---|
| AC-1 | OpenAPI text assertion | `apps/api/src/modules/workflows/__tests__/workflows.reviews.task890.test.ts` (extend) |
| AC-2 | unit: `decideReview` touches no consultation repository; e2e pin | `workflow-exposure/__tests__/workflow-exposure.reviews.task890.test.ts`; `apps/api/tests/e2e/task-1128-review-vs-consultation.spec.ts` (new; needs the harness, else NOT RUN) |
| AC-3 | mapper and service unit | `workflow-run/__tests__/workflow-run.review-outcome.task1128.test.ts`, `workflow-exposure/__tests__/workflow-exposure.run-counts.task1036.test.ts` (extend) |
| AC-4 | component + axe | `apps/admin-console/src/features/workflow-runs/components/__tests__/workflow-runs-screen.review-outcome.test.tsx` (new) |
| AC-5, AC-6 | docs, script; no test | — |

**Test-impact map**: `workflow-exposure.reviews.task890.test.ts`, `workflow-exposure.run-counts.task1036.test.ts`, `summary/__tests__/summary.service.governing-review.task972.test.ts` (must stay green; pins sign→release), `apps/api/tests/e2e/task-890-workflow-review-proxy.spec.ts`, `apps/admin-console/.../__tests__/failure-panel.test.tsx` and `run-trace-screen.inspector.task1114.test.tsx` (fixtures carry `degradedNodeCount`; add the field where the type requires it), `apps/api/tests/e2e/harness-gate.spec.ts` (`PENDING_REVIEW` assertions unchanged).

**File order**: Services (`workflow-run` DTO, mapper, record input; `workflow-exposure.service.ts` read path) → API (`workflows.controller.ts` description, `workflow-run` controller) → Console (`workflow-runs-screen.tsx`, `run-status-badge`) → vox-node doc comment (`resources/workflows.ts:563`) → docs. Harness only if Phase 2 finds the outcome is not on the event; then replay-compat tests apply (`06-python-services.md`).

**Stage-③ gates**: `test:e2e` for the affected specs; the five artifacts and checks; console quality gates (`13-nextjs-apps.md`: runtime check, both themes, axe).

**Rollback**: additive field; revert safely. Old runs read `reviewOutcome: null`.

**Parallel lanes**: owns `workflow-run/**` DTOs, `workflow-runs-screen.tsx`, the decide route's description. TASK-1127 edits the same OpenAPI artifacts: merge one first, regenerate in the second. TASK-1137 may edit `scripts/14-workflow-runs.mjs`: agree the owner (AC-6).

**Model tier**: lane `sonnet`, review `opus` for OD-1 wording and AC-2.

**Re-verify**: fixed `E2E/scripts/14-workflow-runs.mjs --approve` shows lifecycle `STOPPED` after the decision and `reviewOutcome: approved`. A timed-out run shows `timed_out`. TASK-1137 proves `approve` + `close` reach `CLOSED_COMPLETE`.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
