# TASK-1136 — ALaaS broker: connection-loss resilience, visible token failure, slug-prefix safety

| Field | Value |
|---|---|
| Status | Pending (draft) |
| Type | bugfix |
| Tier | Major. Risk flags: public protocol contract between the broker and the web UI (a new error code regenerates `consultationProtocol.generated.js`); boot-time configuration behaviour; clinician-facing guardrail and coverage visibility |
| Priority | P1. A note that HOPE finished can stay invisible, and a failed token exchange hides guardrail notices and coverage gaps from the clinician |
| Repos | ALaaSv3.0 `design/web-ui-shadcn-redesign` (all code). hope-v2 `dev-2.3`: this README only. hope-v2-deployment: none |
| Source | TASK-1118 findings F-45, F-32 (residual), F-29 (residual), F-31 (residual). F-40 is only linked (below) |
| Related | TASK-1135 (owns F-40, the missing `svc:admin:workflow-definition:manage` scope). TASK-1090 (ALaaS web security, owner hold: no overlap by design, see Parallel lanes). TASK-1068, TASK-1117 (service-account token, already shipped in HOPE). TASK-1137 (re-runs the live UI test). Extends TASK-1075 and TASK-1077 (note-job polling and token cache, ALaaS code, git history only) |
| Depends on | None |

## Summary
After Stop, the broker gets the note only from HOPE's lifecycle events; its own 15-second re-read updates local state but never delivers the note, and a lost connection can leave the screen waiting. A failed token exchange logs one WARN and sends nothing to the browser. The committed catalogue names `uat-*` but the runtime default prefix is `arcaai`.
Plan: deliver the note from any fresh read, make Stop failures honest and retryable, send a typed error frame for token failure, require the slug prefix at boot, and make `hope:codegen:check` say when it points at the wrong tenant.
Status: nothing built. Next step: owner answers OD-1 to OD-3.

## Findings covered
| ID | Severity | Finding text (as recorded in TASK-1118) | Evidence |
|---|---|---|---|
| F-45 | Medium (resilience) | One rerun lost the connection to the cluster (repeated `fetch failed`, 07:23-07:27 UTC; cause not found, cluster healthy afterwards). SONC's consultation stayed RECORDING with a HOPE_UNAVAILABLE error. HOPE finished SURG's note, but the screen still read "The note is still being written" when the test's 8-minute wait ended. An immediate rerun with a connectivity probe passed: 0 of 29 probes failed. | `evidence/13-ui-e2e/ui-SONC-1793603929846`, `ui-SURG-1793603929845` |
| F-32 | High (test gap) | The UAT `.env` set `HOPE_API_URL` with `/api/v1`, but `service-account-token.ts:22` appends `api/v1/auth/service-token`, so the broker's own token exchange called `/api/v1/api/v1/auth/service-token` and got 404 (the correct path answers 400 to an empty body). It only logged WARN, with no error frame, so all live runs reported 0 errors while reading no guardrail notices and no coverage gaps: 41 + 9 warnings in the first 9 encounters, 4 + 1 in the rerun. Those two features were therefore untested on the live path. | `evidence/10-alaas-e2e/broker.log` |
| F-32 (resolved 2026-11-02) | n/a | `HOPE_API_URL` is now the gateway base URL (ALaaS `ea912d6`). Verified live: no token warnings, `note.coverage` frames in 17 of 17 encounters and `guardrail.notice` frames in 10 of 17. The cause was the UAT env value, not ALaaS code. **Residual for this ticket:** the silent WARN. | same |
| F-29 | Medium (decision) | Committed codegen was single-tenant (ArcaAI). Owner decided 2026-11-02 to commit the UAT catalogue (ALaaS `9069f5a`). The committed contract now names `uat-*`, so deployments must set `ALAAS_HOPE_SLUG_PREFIX=uat`; the runtime default is still `arcaai`; `.env.example` documents the variable. | `results/12-pre-summary-text-body.json` |
| F-31 | Medium (decision) | The primary checkout `.env` targeted another host and tenant and had no `ALAAS_HOPE_SLUG_PREFIX`. With that env `hope:codegen:check` failed: tenant mode reported drift (that tenant's schema has `soap_note`, the committed UAT context has `recap`), and catalogue mode got 401 `Invalid API key`. Owner chose UAT; the primary `.env` was updated 2026-11-02. **Residual:** the check does not say it is pointed at the wrong target. | findings.md F-31 rows |
| F-40 | Low | Owned by TASK-1135 (service-account scope). Not planned here. | broker log |

## Requirement Analysis
Acceptance criteria. Test files are in Implementation Plan.
- **AC-1 (note delivered without a lifecycle event).** Given a stopped consultation with an `after_stop` note request pending and a silent lifecycle stream, When a re-read shows HOPE `AWAITING_REVIEW` (or `IDLE` with `NOTE_READY`), Then the broker sends `note.final` within one probe interval (15 s) and ends the wait. No `SUMMARY_TIMEOUT`.
- **AC-2 (ceiling).** Given the same request at the three-budget ceiling, When the fresh read shows the note ready, Then the note is delivered, not `SUMMARY_TIMEOUT`. A fresh read of `IDLE` without `NOTE_READY` still times out (existing spec stays green).
- **AC-3 (stream recovery).** Given the lifecycle stream errored and the first re-read after resubscribing also fails, When the network returns, Then the adapter retries the re-read with back-off instead of stopping after one failure.
- **AC-4 (Stop failure is honest).** Given Stop is clicked and `stop` fails (HOPE unreachable), When the `error` frame arrives, Then the screen does not say "Recording continues", says the stop did not reach the AI service, and offers a retry; a second `stop` on the same session is accepted by the broker.
- **AC-5 (typed token failure).** Given the service-token exchange fails (404, 401, 5xx after retries, or network), When guardrail notices or coverage gaps are read, Then the broker sends one `error` frame `HOPE_SERVICE_TOKEN_FAILED` per session (not per read), non-fatal, session status unchanged, carrying the HTTP status only. The web UI shows a persistent chip. Ordinary read failures stay fail-soft.
- **AC-6 (base URL shape).** Given the `vox-node` adapter and `HOPE_API_URL` ending in `/api/v1`, When the service boots, Then boot fails naming `HOPE_API_URL`.
- **AC-7 (prefix required).** Given the `vox-node` adapter and `ALAAS_HOPE_SLUG_PREFIX` unset or invalid, When the service boots, Then boot fails naming the variable (OD-1).
- **AC-8 (example agrees with the catalogue).** Given the committed catalogue, When tests run, Then the prefix in `.env.example` equals the prefix of the catalogue's `*-summary-new-visit` slugs.
- **AC-9 (codegen target check).** Given the env target differs from the `Source:` host or `Tenant:` id in the committed generated headers, When `hope:codegen:check` runs, Then it exits non-zero with "target mismatch: committed against X, env points at Y" and does not advise running `hope:codegen`.

**Out of scope:** the service-account scope (TASK-1135, F-40); a full circuit breaker (single upstream, few sessions; see Best Practice); security work in TASK-1090; the clinical quality of notes; changing HOPE-side behaviour; cutting the real cluster connection in the dev cluster.
**Assumptions:** the broker may call `handle.refresh()` every 15 s while a note is awaited (it already does, `consultation-broker.service.ts:3705`). The base URL contract is "gateway base, no `/api/v1`" (`hope.service.ts:30-31`, example at `:268`).

**Open questions**
- **OD-1 (owner).** Slug prefix: no default, required at boot (recommended; one line of config per deployment, fails at start not at first click). If the owner keeps the default `arcaai`, the committed UAT catalogue is a trap for every new deployment; then only AC-8 and the `.env.example` fix are done.
- **OD-2 (owner).** How the token failure shows: an `error` frame with a new code (recommended: small, uses the existing chip placement) versus `note.coverage` with `available:false` plus a notice (no protocol code, but guardrail notices have no such field).
- **OD-3 (owner).** Stop gave no feedback for about 160 s in SONC (stop at tS 347.7, error at 507.4). The adapter timeout is 60 s with 2 retries (`hope-consultation.vox-node.adapter.ts:457-458`), which fits but is unproven. Shorten the stop budget, or keep it and only fix the wording? Recommended: keep the budget (stop alone took up to 35 s behind the tunnel, `consultation-broker.service.ts:340-346`); fix the wording and add the retry.
- **Question for the lane, not the owner:** does the gateway accept a second `stop` while session status is `error`? Unverified; read `stopCapture` (`:1950-1965`: needs `runtime.capturing` and handle status RECORDING/PAUSED, both still true after a failed stop) and prove it with a test.

## Current State Evaluation
**Facts observed in evidence (not interpretation).**
- SONC: `stopping` frame at tS 347.7; `error` `HOPE_UNAVAILABLE` "fetch failed" at tS 507.4; `status error` at 507.4; a second `error` "terminated", `retryable:true`, at 529.1 (`S1-E1.frames.jsonl`, last 3 lines). The last `consultation.state` frame says RECORDING (serverNow 07:22:11). The failure screen text shows both "Recording stopped. Writing the note." and the chip "AI service unreachable. Recording continues. The note may still arrive later through the batch path."
- SURG: stop clicked at about 282 s; the last frames are `transcript.final`, `consultation.state` SUMMARIZING, `note.requested` (07:23:47.9) and `note.progress` `summarizing` at tS 297.9. No later frame; the test failed at 480 s after the click. In the passing rerun SURG had its note 180 s after the click (`results/_ui-SURG.log` lines 7-8).
- Not in the evidence folders: the broker log for 07:23-07:27, so "repeated fetch failed", the window itself, and "HOPE finished SURG's note" are **unverified here**. Also unverified: HOPE's state of the SONC consultation after the failure.

**Mechanism: how the broker gets the note after Stop (code read, `consultation-broker.service.ts`).**
1. `stopCapture` (`:1950`) drains STT, calls `stopUntilFinal` (`:4153`, re-POSTs stop while the transcript is pending, up to 180 s, `:311`), emits `transcript.final`, then `requestNote('after_stop')` (`:3420`).
2. For `after_stop`, `keepsNote` and `tracksJob` are false (`:3474-3478`), so the job-polling added for regenerate (TASK-1075) does not run. The note arrives only through `onStatus` -> `followNote` (`:2705`, `:3755`) -> `deliverNote` (`:3911`), driven by HOPE's lifecycle stream.
3. `armNoteWait` (`:3502`): budget 180 s, extended while the local `processing` shows work in flight, ceiling 3 budgets = 540 s (`:386`), then a fresh read (`freshProcessing`, `:4115`) may extend to 30 min. If the fresh read shows anything but work in flight, the wait ends with `SUMMARY_TIMEOUT` and `note.failed` (`:3571-3625`). It does not deliver a note the fresh read shows as ready.
4. `guardrailWaitTick` (`:3705`) re-reads HOPE every 15 s while a note is awaited, but after `handle.refresh()` it acts only on a guardrail hold. Nothing calls `followNote` after the refresh. So a ready note seen only by a re-read is not delivered. `followRecoveredNote` (`:2983`) also runs only from lifecycle events.
5. The adapter re-subscribes with back-off after a stream error (`hope-consultation.vox-node.adapter.ts:1163-1180`, max 30 s) and reads the current state once (`deliverCurrentState`, `:1181`). If that one read throws, it logs a WARN and returns (`:1183-1189`) with no retry.

**Hypotheses for SURG (cause not proven; the evidence cannot separate them).**
- H1: the lifecycle stream died in the outage and the single re-read after resubscribe failed (point 5).
- H2: the stream stayed up but missed the HOPE state change; the 15 s re-read updated local state and delivered nothing (point 4).
- H3: HOPE had not finished yet at the broker's 464 s mark. The test's 480 s wait is shorter than the broker's 540 s ceiling, so by design the broker was still waiting; a fixed test timer cannot tell "stuck" from "still waiting".
Points 3-4 are real gaps by reading alone; H1-H3 decide which one bit this run. The fix covers all three by making delivery independent of the stream.

**F-32 residual.** The finding says `service-account-token.ts` logged the WARN. It does not: it throws `ServiceAccountTokenExchangeError` carrying the status only (`service-account-token.ts:65-74`, `:153-154`, `:161`; a 404 is not retried). The WARN is written by the callers that swallow it: `relayGuardrailNotices` (`consultation-broker.service.ts:2845-2849`, returns `[]`) and `relayNoteCoverage` (`:2941-2946`, returns). Both are documented fail-soft by design. Other token users: `hopeRest` (`hope-consultation.vox-node.adapter.ts:1055`) and `serviceAccountGet` (`hope-realtime.vox-node.adapter.ts:1028`). The SDK client accepted the same URL, so only this hand-written exchange disagreed with the variable.

**F-29 residual: what happens with the variable unset.** `hopeSlugPrefix()` returns `arcaai` (`agent-routing.ts:261`, `:277-279`).
- `resolveSummaryAgentSlug` (`:318-324`) and `consultationWorkflowSlug` (`:358-361`) build `arcaai-<dept>-summary-<visit>` and `arcaai-<dept>-consultation`; the UAT tenant publishes `uat-*` (`hope-published-catalogue.ts:59-66`).
- The pre-summary job picks its fallback agent `case-notes-pre-summary` when the prefix equals the default (`department-pre-summary-job.service.ts:65`, `:1629-1634`); the comment at `:1625-1628` says a `uat` tenant ships no department-agnostic agent. The Generate button would fail at HOPE with an unknown agent (exact HOPE error code: **unverified**, not run).
- The failure is late (first use), per department, and generic to the clinician. The types compile because they follow the catalogue (`agent-routing.ts:64-76`), so `tsc` cannot catch it.
- The `.env.example` line for this variable (line 75 as seen in a grep match; the file was not opened) still shows the old default, which contradicts the committed catalogue. Whether deployment manifests set the variable: **not checked** (no ALaaS manifests in hope-v2-deployment were read).

**F-31 residual.** `hope-codegen.mjs` prints "DRIFT ... Run `npm run hope:codegen` to refresh it" for any difference (`:264`, `:340`). Against another tenant that advice would overwrite the committed UAT contract. The generated headers already record the target: `Source: https://api-dev.taphuynh.dev` (`hope-published-catalogue.ts:4`) and `Tenant: 01a19875-...` (`hope-tenant-context.ts:4`).

**Existing work.** TASK-1077 added the shared token cache with retry (`service-account-token.ts:36-40`). TASK-1072 added the 15 s probe. TASK-1045 pinned the ceiling behaviour (`consultation-broker.note-wait-processing.task1045.spec.ts:349`). No ticket covers the gaps above.

## Best Practice
- Circuit breaker (Azure Architecture Center, https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker, ms.date 2025-02-05): tell users instead of hanging, distinguish error types, expose state changes. Changes here: the Stop failure and the token failure become distinct, visible states. A full breaker is not planned (one upstream; the adapter already retries with back-off); that is my judgement, [P].
- R3 topic 4, marked [P] (inference, not a source claim): a bounded deadline then a visible degraded state; a failed token exchange is a typed error shown in the UI, never swallowed. Changes here: AC-4 and AC-5.
- SSE (WHATWG, https://html.spec.whatwg.org/multipage/server-sent-events.html): reconnect resumes from `Last-Event-ID`; a 5xx during an outage ends a native `EventSource`, so use fetch-based SSE with explicit retry. Changes here: the adapter already does this; AC-3 and AC-1 add the missing step, a re-read that retries and whose result is acted on. The research does not cover reconciling after a missed event; the reconcile design is mine.
- Research is thin on UI copy for a failed Stop; none was used.

## Implementation Plan
**Test list (RED first).** All Jest in `apps/audio-stream-svc` unless noted.
| AC | Test file |
|---|---|
| AC-1, AC-2 | new `src/consultation/consultation-broker.note-reconcile.task1136.spec.ts`, using the silent-state change pattern of `consultation-broker.note-wait-processing.task1045.spec.ts:349-364` |
| AC-3 | extend `src/consultation/hope-consultation.vox-node.adapter.resubscribe.spec.ts` (existing case at `:82`) |
| AC-4 | `apps/web_ui/tests/clinicalSessionErrors.test.mjs` (cases at `:26`, `:32`, `:58`) plus a broker case for a second `stop` in new `consultation-broker.stop-retry.task1136.spec.ts` |
| AC-5 | new `src/consultation/consultation-broker.token-failure.task1136.spec.ts` (fake port throwing `ServiceAccountTokenExchangeError`); web chip in `apps/web_ui/tests/clinicalSessionErrors.test.mjs`; `npm run protocol:web:check` |
| AC-6, AC-7 | new `src/consultation/consultation.module.config.task1136.spec.ts`; extend `src/hope/agent-routing.spec.ts` |
| AC-8 | new `src/hope/slug-prefix-consistency.spec.ts` (reads the generated header and `.env.example` as text) |
| AC-9 | extend `src/hope/hope-codegen-lib.spec.ts` (add a pure `compareTargets` helper to `scripts/hope-codegen-lib.js`) |

**Test-impact map.** Behaviour changes in: `agent-routing.spec.ts:210-250` (the unset case expects `arcaai`; becomes a boot error under OD-1); `department-pre-summary-job.service.spec.ts:636-660` (prefix branch; keep the check against the literal `arcaai`, not "the default"); `brk6.task1077.spec.ts` and `consultation-broker.guardrail.task1050.spec.ts` (token-failure paths now emit a frame); `consultation-broker.note-wait-processing.task1045.spec.ts:349` (must stay green); `apps/web_ui/src/consultationProtocol.generated.js` (regenerated); `apps/web_ui/tests/consultationReconnect.test.mjs:45` (reads `HOPE_UNAVAILABLE` as ending). Grep `HOPE_UNAVAILABLE`, `hopeSlugPrefix`, `DEFAULT_HOPE_SLUG_PREFIX` again before editing.

**File order.**
1. `src/consultation/protocol.ts` (add `HOPE_SERVICE_TOKEN_FAILED` to `CONSULTATION_ERROR_CODES`, `:1573`); run `npm run protocol:web`.
2. `src/hope/hope-codegen-lib.js`, `scripts/hope-codegen.mjs` (AC-9).
3. `src/hope/agent-routing.ts`, `src/consultation/consultation.module.ts` (boot checks next to the existing list at `:294-312`; AC-6, AC-7), `.env.example` one line (AC-8).
4. `src/consultation/hope-consultation.vox-node.adapter.ts` (`deliverCurrentState` retry, AC-3).
5. `src/consultation/consultation-broker.service.ts`: call `followNote` and `followRecoveredNote` after the 15 s refresh in `guardrailWaitTick`; deliver in the ceiling branch when the fresh read is ready; once-per-session token-failure frame in `relayGuardrailNotices` and `relayNoteCoverage`.
6. `apps/web_ui/components/agentic/consultationSessionErrors.js` (copy and action for the new code; stop-time wording for `HOPE_UNAVAILABLE`, `:42-49`) and the one place that handles its retry action. Note: `check-again` appears in this table only; no handler was found by grep (unverified), so the lane must find or add it.
Not touched: `service-account-token.ts` (it already throws a typed error).

**Stage-3 gates.** `npx tsc -p tsconfig.build.json --noEmit` (broker), Jest for changed specs then the broker suite, web_ui `npm test` and `tsc`, `protocol:web:check`, `hope:codegen:check` (needs the UAT env). Known: 3 logger failures that pass alone (TASK-1118 README, 2026-11-02). No HOPE repo gates (no code change there).
**Merge order:** ALaaS only; one branch. The HOPE README move is separate.
**Rollback:** each change is a small commit; the boot checks are the only start-up behaviour change: a deployment without the variable stops starting. Tell the owner before merging (OD-1).
**Parallel lanes and conflicts.** This ticket owns the broker files above, `agent-routing.ts`, `consultation.module.ts`, the codegen script and `consultationSessionErrors.js`. TASK-1090 (hold) is reported in its README to change `AppAuthGuard`, about 25 web_ui files that read the web-session token, `.env.example`, Dockerfile and compose files, and Playwright config; this ticket must not touch those, and `.env.example` is a one-line hunk that merges apart. None of the files named here is in the 136 uncommitted ALaaS files (checked with `git status --short`; those are docs, `dist` and evidence). TASK-1135 AC-11 to AC-13 edit `department-pre-summary-job.service.ts` and `hope.service.ts` in ALaaS: merge this ticket first and rebase TASK-1135 on it. TASK-1137 reuses the UI script but changes no ALaaS code.
**Model tier (rule 14 section 1).** Reconcile design and broker changes (the stage whose verdict is acted on): `opus`, high effort. Adapter retry, boot checks, codegen helper: `sonnet`, medium. Web copy and chip: `sonnet`, low. Review: `hope-reviewer`, one correctness lens on the broker, `opus`.
**Re-verify.** `scripts/13-alaas-ui-e2e.mjs` on SONC and SURG with the harness changes in TASK-1137 (wait on the broker's verdict, not 480 s). Fault test: run the broker against a local forwarding proxy and pause it for 4 minutes after Stop (local only; no cluster change). `scripts/10-alaas-e2e.mjs` for notices and coverage frames. Evidence to paste: `note.final` frame time after the proxy resumes; the `error` frame with the new code when the exchange is forced to fail with a wrong path.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1 required at boot. OD-2 error frame. OD-3 keep the budget and fix the wording. |
