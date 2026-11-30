# TASK-1133 — Agent Studio test run: result must render, and a failed run must say why

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Tier | Standard (console only, one feature module). No risk flag under the recommended plan. Becomes Major if OD-1 adds fields to the run error (public run protocol) |
| Priority | P1. The Studio is the only in-product way to test an agent live; today a tester cannot see a finished result or a failure reason (UAT hit this on 5 runs) |
| Repos | hope-v2 dev-2.3 |
| Source | TASK-1118 findings F-15, F-18 |
| Related | TASK-1114 (archived; `docs/archive` not read, cited by git: f0843e900 Studio route, 148c9911a U-6, 1fac854af C-7). Hub items `task-1114-fu-agent-run-trace-fidelity` (C-4/C-5/C-6 trace order; does not cover this) and `task-1114-studio-run-debugger` (done). TASK-1132 (F-14 explains why the form builds a partial body; shares no files). TASK-1080, TASK-1094 (M9: `invocation-body.ts`) are the origin of the form logic |
| Depends on | none. If OD-2 is "send both slots", it should merge after TASK-1132 AC-3 so the 400 text is already right |

## Summary
In Agent Studio, when the live trace stream drops, a run that finished on the server still shows "Not started", a spinning Run and no output (F-15). When the form builds a body the gateway refuses, the run fails in about 3 s and the panel shows nothing about why (F-18). Code already has a status-poll fallback, but no test covers it and the failed outcome carries no error.
Plan: reproduce with a unit test first; make the status read, not the stream, decide completion; show the failure code and the missing prompt values.
Status: draft. Next: owner answers OD-1; step 0 checks which console build the cluster ran.

## Findings covered
| ID | Severity | Finding text (from TASK-1118 findings.md) | Evidence |
|---|---|---|---|
| F-15 | Medium | A live test of a pre-summary agent showed "The live trace is unavailable - the trace connection was lost"; the run COMPLETED server-side in 36.5 s and the console kept polling `.../runs/:id` + `.../result` (200, COMPLETED, text present) yet the panel stayed "Pending / Not started" with 0 events, also after Retry. The result never renders once the trace stream is lost | evidence/05-pre-summary/01-agent-studio-neph-trace-lost.jpg (also 02-05 and the two `agent-studio-*-run.md` notes) |
| F-18 | Medium | Agent Studio "Run test" of `uat-orth-summary-new-visit` (live v1) gave run `01a198c3-5729-7f42-b8c1-4f4748f3399f`, FAILED in 3.4 s with INPUT_INVALID "The run input does not match its schema", while the panel showed "Pending / trace lost" (F-15). The same agent succeeds via `POST /agents/:slug/runs` with `{message, context, variables}` (ORTH SU-1 to SU-4 all 200). The Studio form for a template-bound agent with a `\| default()` placeholder asks `trigger.context.pre_summary_text` but not `context.pre_summary_text` and builds an input the run schema rejects. Pre-summary agents (no defaulted placeholders) ran fine from the Studio (NEPH run COMPLETED) | evidence/06-summary/01-agent-studio-orth-new-visit-inputs.jpg, 02-agent-studio-orth-trace-lost.jpg; results/summary/ORTH-agent-studio-run.json |

Run ids from the evidence notes: NEPH `01a1989f-29a3-7cae-93c0-40ed61d61e27` (COMPLETED, 36,463 ms; 19:38:50 to 19:39:26 UTC); BREN run 1 `01a19aff-fe65-76b5-8759-0296a8d50bd7` (INPUT_INVALID after 3.2 s, only the first form fields filled); BREN run 2 `01a19b01-9b5d-757a-a917-f1ebb8b5a73f` (COMPLETED 5.8 s, panel stuck "Not started", Stop and spinning Run, 0 attempts); GEN `01a19b0e-53b9-7924-82bf-e6cf5451ea0a` (COMPLETED 3.5 s, panel stuck).

What I saw in the screenshots (01, 02, 04, 06/01): the Inspector header reads "Not started", Duration and Tokens are empty, span is "Pending"; in 04 the toolbar shows Stop plus a spinning Run, so the page still believes the run is in progress. The alert text says "The run keeps going; its result still appears when it finishes." That promise is not kept. Screenshot 06/01 shows the Context schema line is "None" for the ORTH agent.

## Requirement Analysis
**Acceptance criteria**
- AC-1 (F-15). Given a live test run whose trace stream ends in `error` and whose status read returns COMPLETED with a result, when the status read answers, then within two poll intervals (3 s) the Output pane shows the text, Stop is gone, Run is enabled, and the Inspector header shows "Completed" (not "Not started").
- AC-2 (F-15). Given the same case after the user presses Retry on the alert, then the outcome is unchanged: one result, no second run, no stuck spinner.
- AC-3 (F-15). Given a trace that is lost and a status read that returns FAILED, the panel shows the failure (AC-4), not an empty Output.
- AC-4 (F-18). Given a run that settles FAILED, when the panel renders, then it shows the error code and the gateway's fixed message from the status read (for example `INPUT_INVALID: The run input does not match its schema.`), with or without a trace.
- AC-5 (F-18). Given an agent whose `requiredVariables` includes names the form has blank, when the user presses Run, then the panel tells them which prompt values are empty before or right after the call, by name (`context.pre_summary_text`, `variables.x`), and a run that the gateway refuses with a missing-variable 400 is reported with those names. (The form copy today promises this: "Leave one empty to see what the prompt says is missing", `live-text-panel.tsx:141`.)
- AC-6 (F-18). Given a template-bound agent with a `| default()` placeholder and a binding to `trigger.context.<name>`, when the body is built from the form, then it contains every slot the gateway needs: either the form asks for both spellings, or the body copies one value into both (see OD-2).
- AC-7. Both themes, axe clean, keyboard path unchanged (`13-nextjs-apps.md` gates).

**Out of scope.** Why the SSE stream drops on the dev cluster (proxy, ticket, tunnel): a platform question, listed under OD-3. The trace-ordering minors C-4/C-5/C-6 (hub item). Draft-version test path (it uses a different transport and already reports `missingVariables`: `lib/test-failure.ts:61`).

**Assumptions.** The gateway status and result endpoints are correct (the UAT notes say they returned 200 and COMPLETED). The fixed error label (`INPUT_INVALID`) is intentional: `agentRunErrorCode` says it never carries exception text because it may echo patient values (`agent-run.service.ts:211-231`).

**Open questions**
- OD-1 (owner, recommended: console only). Should the gateway add the names of missing prompt variables to the run error? Variable paths are template names, not patient values. Recommended no for now: the console already knows `requiredVariables` and can name blanks itself (AC-5). If yes: `RunError` in `packages/async-contract/src/run-protocol.ts:275` and both SDK copies change, so Major, five artifacts, a protocol version note.
- OD-2 (owner/lead, recommended: copy the value into both slots in the body builder). For a `trigger.context.<name>` binding plus a `{{context.<name>}}` read, ask once and send under both `context` and `variables`. Alternative: show two fields. TASK-1132 OD-2 may remove the need by changing the gateway; this fix must not wait for it.
- OD-3 (owner, platform). Is the dev tunnel the cause of the repeated "connection was lost"? Not provable from the repo. Recommended: separate infra ticket if step 0 shows a healthy console build.

## Current State Evaluation
**Mechanism for F-15 (read, not reproduced).** `useLiveAgentRun` (`features/agents/components/studio/use-live-agent-run.ts`) holds one run and a `useRunTraceStream`. When the stream status is `error`, an effect polls `getAgentRunStatus` every 1.5 s and calls `settle` when the state is not RUNNING (`:76-100`, `POLL_MS` at `:26`); `settle` reads `/result` and resolves the promise `LiveTextPanel` awaits (`:59-67`, panel `live-text-panel.tsx:95-110`). By reading, this path should end the spinner and fill Output. The evidence shows it did not: Stop and the spinner stayed. So one of these is true (hypotheses, none proven):
 (a) the deployed console build predates or differs from this source (the polling effect is in the first Studio commit f0843e900, 2026-11-01 09:06; deployed image unchecked);
 (b) the effect does not run because the stream status was `closed`, not `error`, in some paths (`connection` is set to `closed` for both, but `streamFailed` tests only `error`, `:76`; the stream sets `closed` after a terminal frame or after `abort`, `use-run-trace-stream.ts`);
 (c) `getAgentRunResult` or the status call never settles for the browser (the status poll swallows every error and retries, `:96-98`);
 (d) a state race between `pending.current` and `runId` when Retry reconnects.
The existing test file covers only U-6 and C-7 (`__tests__/use-live-agent-run.review.task1114.test.tsx`, two cases); the fallback has no test. Separate fact: the Inspector status comes only from folded trace events (`foldRunTrace`), so with no events it says "Not started" even after a successful settle. That alone explains the label in screenshots 02 and 04 and is a real defect regardless of (a)-(d).

**Mechanism for F-18 (hypothesis).** The finding's cause ("input the run schema rejects") is not what the code says. `INPUT_INVALID` is the fixed label for ANY 4xx raised while the run executes (`agentRunErrorCode`, `agent-run.service.ts:228`), including `PROMPT_VARIABLES_MISSING` (a 400 from `assertPromptVariablesSupplied`, `agent-invocation.service.ts:967`) and context-schema refusals. The text "does not match its schema" is copy for the code (`run-protocol.ts:275`), not a statement about a schema. So the run most likely failed on missing prompt values, which matches F-14: the form lists `trigger.context.pre_summary_text` (a binding path) and builds `context: {context: {pre_summary_text}}` (`lib/invocation-body.ts:73-76,130-134`: only the root `trigger` is stripped), while a `{{context.<name>}}` read or the bound name needs another slot. The exact request body of run `01a198c3-...` is not saved (the result file holds only the run state), so this is unproven. Second fact, proven by reading: `LiveRunOutcome` has no error field (`task-panels/types.ts:12-17`), `settle` drops `state.error`, and `LiveTextPanel` only shows `failure` for a thrown call, so a FAILED run renders an empty Output. With a working trace the Inspector would show `run.failed`; with a lost trace nothing shows.

**Already fixed since TASK-1114 (what not to redo).** U-6 (148c9911a): a stream that gave up shows a closed connection, its error and Retry. C-7 (1fac854af): a superseded run is cancelled on the gateway. U-2 connection names, U-4 focus handoff. The status-poll fallback exists but is untested.

## Best Practice
- Async request-reply: a status endpoint reports the state and error of a long job. Source: Azure Architecture Center, Async Request-Reply, https://learn.microsoft.com/en-us/azure/architecture/patterns/async-request-reply (ms.date 2026-03-30; R3 topic 2). [P] Our inference, not stated there: the status read is the authority on completion, and the stream only adds detail. Changes: completion must come from the status read for every run, not only after the stream reports `error`. Recommended AC-1 design: start the status poll when the run starts, at a slow interval (3 s), and stop it on terminal.
- SSE: any non-200 or wrong content type permanently fails the connection, and a 5xx during an outage kills `EventSource`; use fetch-based SSE with explicit retry. Source: WHATWG HTML Standard, Server-sent events, https://html.spec.whatwg.org/multipage/server-sent-events.html (R3 topic 2). Changes: a lost stream is an expected state, so the UI must be correct without it. The repo's stream hook already retries with its own backoff; no change proposed there.
- R3 has no source on error-detail UX; that part is plain reasoning, not a cited practice.

## Implementation Plan
Step 0 (before code): read the console image tag on dev (`hope-admin-console` deployment) and compare to dev-2.3 history of `use-live-agent-run.ts`. If the build is older than 2026-11-01 09:06 or lacks 148c9911a, F-15 may be a stale build, and the work shrinks to AC-1's header and AC-4/5. Do not touch the cluster for this; ask the deployer.

**Test list (RED first, `apps/admin-console/src/features/agents/components/studio/__tests__/`)**
- AC-1, AC-2, AC-3: new `use-live-agent-run.fallback.task1133.test.tsx` (mock `useRunTraceStream` to `error`, mock `getAgentRunStatus` RUNNING then COMPLETED; assert the promise resolves with output, and again with `closed`). If it passes before any change, hypothesis (a) gains weight: record that and keep the test as the missing coverage.
- AC-1 header: extend `agent-studio.review.task1114.test.tsx` (Inspector shows "Completed" with no events).
- AC-4: new `live-text-panel.failed-run.task1133.test.tsx`.
- AC-5, AC-6: new `lib/__tests__/invocation-body.task1133.test.ts` (plan and body for `requiredVariables = ['trigger.context.pre_summary_text','context.safe_age']`).
- AC-7: existing axe/theme test pattern in the same folder.

**Test-impact map.** Grep result: `buildInvocationBody` / `planInvocation` users are `live-text-panel.tsx`, `draft-test-panel.tsx` and their tests (`draft-test-panel.simple.task1036.test.tsx`; the invocation-body tests from TASK-1080/1094). `LiveRunOutcome` is used in `task-panels/types.ts`, `use-live-agent-run.ts`, `live-text-panel.tsx` and the studio tests. Check each before widening the type. Nothing outside `features/agents` uses them.

**File order (console only).** `features/agents/components/task-panels/types.ts` (add `error?: {code; message}`), `studio/use-live-agent-run.ts` (poll from run start; carry `state.error`; expose `statusOverride` for the Inspector), `studio/live-text-panel.tsx` (failure block; blank-value hint), `studio/agent-studio.tsx` (Inspector status when no events), `lib/invocation-body.ts` (OD-2). Per `13-nextjs-apps.md`, polling on a timer inside an effect is the existing pattern here; if rewritten, prefer TanStack Query `refetchInterval` over a hand-rolled timer. Skeleton rule (`10-skeleton-loading.md`): the Output pane while running uses the existing reserved space, no text "Loading".

**Gates (stage 3).** `pnpm --filter @arcaai/admin-console build lint test`; `typecheck`; runtime check with `next-dev-loop` against `next dev` for both themes and axe; no API or SDK change under the recommended plan, so no generated artifacts. If OD-1 is "yes", add the five-artifact set and `async-contract` tests.

**Rollback.** Revert the commits; no data or contract change.

**Parallel lanes.** Owns `apps/admin-console/src/features/agents/components/studio/**`, `components/task-panels/types.ts`, `lib/invocation-body.ts`. Conflicts: TASK-1132 touches `features/agents/api/**` only (error-code mapping), so none; keep `lib/invocation-body.ts` edits out of 1132. Tier: tests and fallback in sonnet; the root-cause judgement for F-15 (which hypothesis) and the final review in opus; the `invocation-body` mapping tests in sonnet.

**Re-verify.** Re-run the Studio steps of `E2E/scripts` UI notes: NEPH pre-summary (36 s run) and ORTH `uat-orth-summary-new-visit` from the Studio with the same fields as in `evidence/06-summary/01-...jpg`; compare with the API control that produced the ORTH SU-1..SU-4 results (`results/summary/ORTH-SU-1.json`; the generating script is not identified in this run, `E2E/scripts/06-abstractor-tests.mts` and `07-consultation-path.mjs` write under `results/summary` and are the candidates). Pass means: result visible, no spinner, header "Completed". A deliberate blank value shows the named missing value. Also save the request body of any failing Studio run this time (the evidence gap above).

## Implementation Summary
Console only (`apps/admin-console/src/features/agents`); no gateway, SDK or contract change (OD-1 stays "console only"), so no generated artifacts.

**F-15 root cause (judgement).** The status-poll fallback existed but ran only when the trace stream's status was exactly `error`. A stream that was still retrying (`connecting`, up to about 15 s of backoff), had been Retried (`connecting` again, which stopped the poll), or was `closed` without a terminal frame never polled, so a run that finished on the server stayed pending. Separately, the Inspector status came only from folded trace events, so a run whose stream delivered nothing read "Not started" even after a successful settle. Hypothesis (a) (stale build) could not be checked and is NOT RUN; hypotheses (b) and (d) are confirmed by tests that were RED on the old code; (c) is not reproducible without the cluster. The `error` path alone already worked in the unit test (it passed on the old code), which is why the live run "sometimes worked".

**Changes.**
- `use-live-agent-run.ts`: the status read is polled from run start for every run (1.5 s while the stream is not `open`, 3 s while it is), whatever the stream is doing; only `COMPLETED | FAILED | CANCELED | CANCELLED | TIMED_OUT` end a run (any other status keeps it open, which also guards the new from-start poll against an unknown state). `settle` carries the failed run's `{code, message}` from the status read or the trace's `run.failed`. When the trace delivered no events the returned `trace` takes its status, duration and error from the settled state, so the Inspector header says Completed or Failed.
- `task-panels/types.ts`: `LiveRunOutcome.error?: { code; message }` (console type only).
- `live-text-panel.tsx`: a FAILED outcome renders through `TestFailurePanel` as `CODE: message` with Retry. For an `INPUT_INVALID` (or unexplained) failure it also lists the required prompt values the form left empty, by the path the prompt reads (`blankPromptValues`). A thrown gateway refusal keeps the gateway's own `missingVariables` list (already in `describeTestFailure`).
- `lib/invocation-body.ts` (OD-2, recommended answer): a `trigger.context.<name>` value is also sent as the `{{context.<name>}}` read (`context.<name>`, skipped when the agent is bound to a context schema, because that schema may refuse an undeclared key) and the bare `{{<name>}}` variable (`variables.<name>`); nothing the user typed elsewhere is overwritten. Unproven: the exact body of run `01a198c3-...` was never saved, so whether this closes the ORTH case is for the re-verify below to confirm. The two existing exact-body expectations (TASK-1080, TASK-1094 tests) were updated for the extra keys.

**Not done / deferred.** OD-3 (why the dev stream drops) stays open: platform question.

## Acceptance
| AC | Result | Evidence |
|---|---|---|
| AC-1 | Met in unit and component tests | `use-live-agent-run.fallback.task1133` (error, closed, connecting, healthy) and `agent-studio.live-result.task1133` (Output text, Stop gone, Run enabled, header "Completed"). Within 1.5 s of the status read answering while the stream is quiet |
| AC-2 | Met (hook level) | Retry test: one result, one `POST .../runs` |
| AC-3 | Met | FAILED with a lost trace renders the failure, not an empty Output |
| AC-4 | Met | `live-text-panel.failed-run.task1133`, `agent-studio.live-result.task1133` |
| AC-5 | Met | named empty values after a failed run; gateway `missingVariables` list kept |
| AC-6 | Met in the body builder; effect on the real ORTH agent NOT RUN | `invocation-body.task1133` |
| AC-7 | axe clean in light and dark in the component tests; real browser, both themes: NOT RUN | see Re-verify |
| Step 0 (deployed console build) | NOT RUN: needs the cluster | ask the deployer for the `hope-admin-console` image tag |

## Files changed
`features/agents/components/studio/use-live-agent-run.ts`, `live-text-panel.tsx`, `components/task-panels/types.ts`, `lib/invocation-body.ts`; tests: `studio/__tests__/use-live-agent-run.fallback.task1133.test.tsx`, `agent-studio.live-result.task1133.test.tsx`, `live-text-panel.failed-run.task1133.test.tsx`, `studio-harness.tsx` (a `setStatus` helper), `lib/__tests__/invocation-body.task1133.test.ts`; expectations updated in `invocation-body.task1080.test.ts`, `invocation-body.task1094.test.ts`.

## Gate evidence (stage 2)
RED (old code): `Tests 7 failed | 2 passed` for the fallback and live-result files; e.g. `settles when the stream is closed without a terminal frame` timed out, and the Studio test could not find "Completed". GREEN: `src/features/agents` 77 files, 401 tests passed. ESLint (`--max-warnings 0`) clean on the touched folders. `tsc --noEmit`: no error under `features/agents`; the remaining errors are unbuilt workspace packages (`@arcaai/vox`, `@arcaai/stt`, `@arcaai/vox-node`) in this fresh worktree. `vitest related` reports 9 unrelated files that fail to import those unbuilt packages (environment, not this change).

## Re-verify (orchestrator, needs a running console against the dev gateway)
Screen: Agents, open an agent with a live version, Studio, choose "Live vN". (1) NEPH pre-summary: Run, with the trace blocked or lost. Expect Output filled within about 3 s of the run ending, no Stop or spinner, Inspector header "Completed". (2) `uat-orth-summary-new-visit`: fill the fields as in `evidence/06-summary/01-...jpg`, Run: expect a result; then leave `trigger.context.pre_summary_text` blank, Run: expect an alert reading `<message> (INPUT_INVALID)` listing that path. (3) Press Retry on the trace alert after the run ended: no second run. Check light and dark and axe on both states. Save the request body of any failing run.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: As recommended: no new run-error fields unless the ticket's recommended plan requires them (OD-1), and the status read decides completion. OD-3 stays open. |
| 2026-11-02 | Implemented by lane TASK-1133 (console only). Status Review. Step 0, browser runtime and axe checks NOT RUN. |
| 2026-11-02 | Console review fixes (lane fix-console): the Run Inspector trace now takes the status read's status, duration and error whenever the folded trace is not terminal (a stream lost after some events no longer stays "running"); a failed run's alert reads `<message> (<CODE>)`; tests added for lost-after-events, unmount cleanup and a superseded run. TASK-1124 flag marker is selectable, reads "(transcript segment S12)", and the autofill count reads "N values in the transcript may need checking". Browser, both-theme and axe checks NOT RUN. |
| 2026-11-03 | Merged to `dev-2.3` at `610cc361a` on the owner's go-ahead. Not pushed or deployed. Post-merge gates are in the TASK-1118 fix-tickets index. |
