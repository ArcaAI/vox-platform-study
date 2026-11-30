# TASK-1183 — Agent-level fact-ledger toggle and inline-citation switch (GitHub arcaai/project-hope#104)

| Field | Value |
|---|---|
| Status | Review — implemented, gate ② green apart from failures that were already there, not committed; awaiting commit, gate ③ and the dev-cluster proof |
| Type | feature |
| Tier | **Major**: config cascade, agent parameters contract (TS schema ↔ harness), note output contract, console |
| Branch | `dev-2.3` |
| Created | 2026-11-18 |
| Builds on | TASK-1177 (fact ledger controlled by workflow, tenant and platform) |

## Summary

Issue #104 asks for (1) a Fact Ledger on/off toggle on the agent and (2) notes without citation markers such as `[S9 E1]`.
TASK-1177 covered the workflow, tenant and platform levels, but not (1) or (2). The `[Sn En]` markers come from the transcript, not the ledger, so they appear whether the ledger is on or off.
Plan: (A) put a three-valued `parameters.note.factLedger` on the note-writing agent and read it inside the existing `FactLedgerPolicyService`; (B) add a `citations` switch that removes the markers from the stored note while the checks still run on the cited draft.
Next step: the owner approves OD-1…OD-5, then TDD.

## Requirement Analysis

### Ask (issue #104)
An "Enable Fact Ledger" toggle when creating or editing an agent. When it is off: no ledger, no ledger coverage check, and no citation or reference markers in the note. When it is on: behaviour does not change. Each agent keeps its own setting.

### Acceptance criteria

**Part A: agent-level fact ledger**

| # | Given | When | Then |
|---|---|---|---|
| A-1 | the governing workflow's note-writing agent has `parameters.note.factLedger = off`, tenant `true` | an encounter stops | no ledger job is queued, and the policy reports source `agent` |
| A-2 | agent `on`, tenant/SYSTEM `false` | an encounter stops | a job is queued |
| A-3 | agent `inherit` or the key is absent (every existing agent) | an encounter stops | TASK-1177 behaviour does not change (workflow → tenant → SYSTEM → on) |
| A-4 | agent and workflow both give an opinion | policy resolves | the order follows OD-1 |
| A-5 | an admin creates or edits a draft agent | they set the toggle | it is saved on the agent version, shown read-only on a published version, and kept separately for each agent and version |
| A-6 | the agent cannot be found or read | policy resolves | it falls through to the workflow/cascade (never throws), the same rule as TASK-1177 |

**Part B: inline citations**

| # | Given | When | Then |
|---|---|---|---|
| B-1 | citations are effectively `off` for the consultation | the note is stored (`persistDraft`, final and section regenerate) | the stored and exported note text has no `[S…]`, `[R…]`, `[A…]` or `[E…-F…]` labels and no leftover double spaces or `" ."` |
| B-2 | citations off | harness checks run | coverage, `citation_presence`, `citation_verify` and the regen guard run on the **cited draft**, so verdicts are unchanged and nothing fails for lack of labels (OD-3) |
| B-3 | citations off | provenance read (`citationsMap`) | still served from the cited draft; the console's inline source chips are hidden because the text has no labels |
| B-4 | citations on (default) | any note | byte-identical to today |
| B-5 | the fact ledger is off but citations are on | note | `[Sn En]` transcript citations remain (they are not ledger citations) |

### Out of scope
- Changing what the ledger extracts or the transcript label format.
- Stripping labels from notes already stored.
- A doctor-level override. An entitlement for either switch.

### Assumptions
- The note-writing agent is the `core.agent` finalizer node of the governing workflow (seed `casenote-finalization`, `seed/25-agents.ts:1148`; `interpreter/nodes/core.py:1351`). This needs checking in Phase 2. The listener already resolves the governing workflow (`expected-note-template.service.ts:246`), so the agent slug is known when the encounter stops.
- Agent `parameters` is JSON, so Part A **needs no migration**. The shape goes in `packages/workflow-contract/src/agent-schemas.ts:270` (TEXT_GENERATION parameters).

## Open questions (each with a recommendation)

| # | Question | Recommendation |
|---|---|---|
| OD-1 | Order between agent and workflow opinions? | **workflow → agent → tenant → SYSTEM → on.** The workflow is the per-consultation choice and can pick a different agent, and the agent's flag is the default it brings with it. Alternative: agent before workflow, which matches the issue's wording "respected across all consultations using that agent" more literally. |
| OD-2 | Which agent's flag counts when a workflow has several `core.agent` nodes? | The **finalizer**, the node whose output is the stored note. Other agents' flags are ignored, and the console shows the toggle only on agents whose task can write notes. |
| OD-3 | What does "citations off" mean? | **Strip at store time.** The model still cites, so coverage, sensors and provenance keep working; the clinician sees a clean note. Alternative: tell the model not to cite. That breaks `citation_presence`/`citation_verify`, coverage and provenance and needs those turned off, so it is not recommended. |
| OD-4 | Where does the citation switch live? | The same layers as the ledger: agent `parameters.note.citations` (on/off/inherit) → workflow `graph.settings.citations` → tenant/SYSTEM setting `consultation.note.citations.enabled` (default on). Minimum version if you prefer: agent + tenant/SYSTEM only. |
| OD-5 | Should ledger off also turn citations off, as the issue's "When Disabled" list implies? | **No, keep them separate.** `[Sn En]` are transcript citations; tying them together would surprise tenants who want one without the other. The console shows the two toggles next to each other, so turning both off takes two clicks. |

## Current State Evaluation (Phase 1 scan, 2026-11-18)

| Area | Where | State |
|---|---|---|
| Ledger policy | `consultation/fact-ledger/fact-ledger-policy.ts:51` | workflow → tenant → SYSTEM → on; no agent input |
| Listener / processor / composer | `fact-ledger.listener.ts:69`, `fact-ledger.processor.ts:150`, `note-input-composer.service.ts:2077` | all call `policy.resolve`, so one change point covers all three |
| Agent parameters schema | `workflow-contract/src/agent-schemas.ts:270`, finding paths `agent/agent-findings.ts:97` | no `note.*` keys |
| Console agent form | `admin-console/src/features/agents/components/parameters-form.tsx` | needs a "Note output" section |
| Citation instruction | `seed/25-agents.ts:871`, composer label renderer `note-input-composer.service.ts:565` | always on |
| Citation post-processing | `harness/services/note_plan/executor.py:873-882` | strips unknown labels only |
| Label pattern / strip | `packages/types/src/citation-labels.ts:8-19` (`stripCitationLabels`) | reuse as is; harness needs a Python version pinned to the same fixture |
| Consumers that need labels | `coverage.py`, `regen_guard.py`, `stale_doses.py`, `provenance.py:345`, `sensors/computational/citation_presence.py`, `activities.py:2884` (`citation_verify`), console `note-claims.ts` | must read the cited draft (B-2) |
| Stored note | `harness/harness-internal.service.ts:2407` `persistDraft` (+ Today's Recorded Facts block ~`:3424`) | the strip point, and the facts block's own labels must be stripped too |

## Implementation Plan

### Part A
1. Contract: add `parameters.note.factLedger: 'on'|'off'|'inherit'` to the TEXT_GENERATION parameters schema with a tolerant reader (pattern at `agent-schemas.ts:204`) and contract fixture cases.
2. `ExpectedNoteTemplateService`: return the governing workflow's finalizer agent slug alongside the ledger opinion (one workflow read, as today).
3. `FactLedgerPolicyService.resolve`: resolve that agent's active published version (tenant-scoped), read the flag, insert it at the OD-1 position, add source `agent`. It still never throws.
4. Console: a "Note output" section in `parameters-form.tsx` with *Fact ledger: Use workflow/tenant setting / On / Off*, read-only when published.

### Part B
5. Setting `consultation.note.citations.enabled` (descriptor next to `consultation.factLedger.enabled`, tenant-overridable, default true), plus workflow and agent opinions per OD-4, using one `NoteCitationPolicy` resolver modelled on the ledger policy.
6. Harness: the run payload carries `citations_enabled`. At the end of `executor.py`, after every check has used the cited text, produce `display_note = strip_citation_labels(note)` when off. A Python `strip_citation_labels` is pinned to the TS pattern by a shared fixture.
7. Gateway `persistDraft` stores the display note. The citations map is still built from the cited draft (B-3). The Today's Recorded Facts block is rendered without labels when off. The same path covers section regenerate and re-finalise.
8. Console: hide inline source chips when the note text has no labels (already true if `citationLabelsOf` returns empty; confirm).

### Test list (one per AC, lowest layer)
- A-1…A-4, A-6: `fact-ledger-policy.agent.task1183.test.ts` (unit, mocked workflow/agent/settings).
- A-5: `agent-schemas` contract fixture cases plus `parameters-form.fact-ledger.task1183.test.tsx`.
- B-1, B-4: `test_citation_strip_task1183.py` (shape and punctuation cases) plus TS↔Python parity fixture `tests/contracts/citation-labels.fixture.json`.
- B-2: `test_executor_citations_off_task1183.py`: sensors and coverage receive the cited text, and the output note has no labels.
- B-3, B-5: `harness-internal.persist-citations-off.task1183.test.ts`.

### Test-impact map (to finish in Phase 2 by grepping the changed symbols)
- `fact-ledger-policy.task1177.test.ts`: the resolver gains an agent dependency, and its expectations add `source: 'agent'` cases (existing cases stay green with no agent opinion).
- `fact-ledger.control.task1177.test.ts`, `note-input-composer.ledger-off.task1177.test.ts`: constructor mocks change.
- Agent schema fixtures and snapshot tests under `packages/workflow-contract`.
- Harness `test_replay_compat` if the run payload dataclass gains a field (default value, so it stays replay-safe).
- OpenAPI, portal and vox-node generated admin schemas if the agent DTO description changes.

### Stage-③ gates the risk flags require
`pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`; `pnpm harness:test` (replay-compat included); `test:e2e` for the agents and settings specs, or the dev-cluster proof as in TASK-1177 if the local stack stays ruled out; console both themes plus axe on the agent form.

### Lanes (if run in parallel after approval)
- Lane 1 (TS): steps 1–5, 7: `packages/workflow-contract`, `packages/applications`.
- Lane 2 (Python): step 6: `apps/harness`, plus the shared fixture (lane 1 freezes the fixture first).
- Lane 3 (console): steps 4, 8: `apps/admin-console`.

## Implementation Summary

Implemented 2026-11-18 on `dev-2.3` in the primary checkout. Single writer, no lanes. **Not committed.**

**Design change from the plan (step 6).** Citations are not stripped in the harness. They are stripped in the gateway's `persistDraft`, which every AI-written note passes through: first finalize, section regenerate and whole regenerate. The harness runs its checks (coverage, `citation_presence`, `citation_verify`, regen guard) on the cited draft before it calls back, and sends the citations map with the draft. The gateway stores the stripped text and builds the map from the cited text, so B-2 and B-3 hold without touching any harness check. Notes the clinician saves and clinician corrections are the clinician's own text and are not changed. The harness changed only in its workflow-contract validator.

| Area | Change |
|---|---|
| Agent contract | `parameters.note { factLedger?, citations? }`, each `inherit\|on\|off`, on the TEXT_GENERATION parameter schema; both tenant-editable; tolerant reader `readAgentNoteOutput` (`packages/workflow-contract/src/agent-schemas.ts`) |
| Workflow contract | `graph.settings.citations { mode? }` in TS (`workflow-settings.ts`), the Python mirror (`py-workflow-contract/.../workflow_settings.py`), the harness mirror (`interpreter/data_contract.py`) and the cross-language fixture (`tests/contracts/workflow-settings.fixture.json`, +4 cases) |
| Note agent | `note-switches.ts`: `noteAgentRefOf` (the `onEnd` `core.agent` of the published `compiledConfig`, with its frozen version), `citationsOpinionOf`, `stripNoteCitations` (the fixture-pinned `stripCitationLabels`, plus `[S9, S34]` list labels). `NoteAgentOpinionService` reads the agent for the **consultation's tenant** (pinned version or active published one, never SYSTEM) |
| Part A | `FactLedgerPolicyService`: workflow → **agent** (source `agent`) → tenant → SYSTEM → on. A failed agent read falls through. `ExpectedNoteTemplateService.factLedgerForConsultation` also returns `noteAgent` |
| Part B | Setting `consultation.note.citations.enabled` (tenant-overridable, default on). `NoteCitationPolicyService`: workflow → agent → tenant → SYSTEM → on, never throws. `persistDraft` strips after the recorded-facts block is added, when the policy is off |
| Console | Agent editor (text agents): "Fact ledger" and "Source citations in the note", each *Use the tenant setting / On / Off*, read-only when disabled. Workflow studio settings: new "Source citations" section; the fact ledger's "inherit" wording now names the note agent |

**TDD record.** RED was seen first for the policy agent step (A-1 and A-2 failed), the citation policy (module missing), `persistDraft` B-1, the workflow-settings fixture (TS and Python contract), the console switches (5/5) and the console settings model (3/3). Two were written after the code and never seen RED: the agent-schema contract test, and `stripNoteCitations`, which passed on its first run.

**Outdated expectations updated (behaviour grew, not a regression):** `agent-schemas.task1036.test.ts` (exact list of editable parameters), `composer-models.task1036.test.ts` and `fact-ledger-opinion.task1177.test.ts` (exact draft and reader shapes), two `HarnessInternalService.length - 3 → - 4` arity pins (a trailing constructor parameter), and the TASK-1177 dialog test's radio helper, now scoped to its own group because there is a second On/Off group.

### Review round 2 (2026-11-24) — OD-6 … OD-9 implemented

**OD-9 (live note), design approved by the owner 2026-11-24 ("Build it now").** One choke point: `LiveDocumentationService.subscribeToLiveSummary`, the SSE relay of `consultation:live-summary:{id}` plus its late-join replay, which every producer (live flush, section patches, warm start, harness interpreter relay) reaches. `live-citation-strip.ts`: `citationStripMap` computes the exact removed spans with the same two passes as `stripNoteCitations` (list labels included) and is checked against it (mismatch ⇒ text still stripped, offsets dropped); `stripLiveFrame` strips the snapshot (`runningSummary`, `sections[].content`, `entities`/`findings` offsets moved), `section.patch` (`content`, `appended`, `annotations` offsets moved) and `presummary` (`content`), and relays every other frame byte for byte; `withLiveCitationPolicy` resolves `NoteCitationPolicyService` once per subscription (on / failure / no tenant ⇒ untouched). The Redis snapshot, persisted sections and the `LIVE_SOAP_SNAPSHOT` row keep their labels (the next flush and the finalizer read them). New trailing optional `citationPolicy` on `LiveDocumentationService`; `NoteCitationPolicyModule` imported by its module. Not covered: the activity/history read of the stored `LIVE_SOAP_SNAPSHOT` row (a past live note, not the live stream).

OD-9 tests: `live-citation-strip.task1183.test.ts` (22 cases incl. all 14 `citation-labels.fixture.json` cases reproduced exactly, the `[S4 E1 Patient 00:12] Patient …` offset trap, snapshot / section.patch / presummary / pass-through, relay on / off / failing policy); RED first: `Cannot find module '../live-citation-strip'`. Outdated expectation updated: `live-documentation.template-resolution.task1102.test.ts` arity pin `length - 5 → - 6` (trailing constructor parameter). Gate ②: `vitest related` over the three changed live-documentation files → **1062 files / 13921 tests passed**; `tsc --noEmit` clean; ESLint 0 errors (the remaining warnings were already in HEAD). NOT RUN: a live SSE check against a running stack.

| Area | Change |
|---|---|
| F-1 validation toast | No code change: HEAD accepts `parameters.note` on API PATCH (v2 draft of a published agent), Agent Studio and Workflow Studio (local test stack). The environment that showed the toast serves an API whose `@arcaai/workflow-contract` predates `cdb2df43f` behind a console that has it; redeploy the API image from `dev-2.3`. |
| OD-6 / OD-7 | `note-switches.ts` `noteAgentRefsOf` (replaces `noteAgentRefOf`): every `core.agent` of the compiled workflow, deduped; `follow-active` ⇒ `versionNumber: null` (active version), pinned/bare number kept. `NoteAgentOpinionService.read(tenantId, refs[])`: per switch any `off` wins, else any `on`; a failed or foreign-tenant read counts as inherit (logged). `ExpectedNoteTemplateService` returns `noteAgents[]`; both policies pass the list. |
| OD-8 | `HarnessInternalService.persistDraft`: the Recorded Facts block is appended only when `FactLedgerPolicyService` says the ledger is on (new trailing optional `ledgerPolicy`, `FactLedgerPolicyModule` imported by the harness callback module). The OD-7 (TASK-1177) rescue stays; its plan already reports coverage `ledger_disabled`. |
| Console / contract copy | Agent switches and workflow settings now say the switch applies to every workflow that uses the agent and that an off on any agent wins; the workflow "Off" copy says rescue ledgers are never shown. |

Tests: new `note-agent-switches.od6-od7.task1183.test.ts` (8 cases, RED: `noteAgentRefsOf is not a function`, opinion combine/active-version assertions) and `persist-draft-recorded-facts-ledger-off.task1183.test.ts` (4 cases, RED: block still appended with the ledger off). Outdated expectations updated: the `noteAgentRefOf (OD-2)` block in `note-switches.task1183.test.ts` (rule replaced by OD-6/OD-7), `noteAgent` → `noteAgents[]` shapes in `fact-ledger-policy.agent.task1183`, `note-citation-policy.task1183`, `fact-ledger-opinion.task1177`, two `HarnessInternalService.length - 5 → - 6` arity pins (trailing constructor parameter), and the workflow settings "Off" copy matcher in `settings-dialog.fact-ledger.task1177.test.tsx`.

Gate ② (2026-11-24): `@arcaai/applications` `vitest related` over the 7 changed source files → **1071 files / 13985 tests passed**; `tsc --noEmit` clean; ESLint on the changed files: 0 errors (the remaining warnings were already in HEAD). `@arcaai/workflow-contract` `vitest run` → **85 files / 1478 passed**. `@arcaai/admin-console` `vitest run src/features/workflow-studio/components/settings src/shared/agent-wizard` → **18 files / 106 passed**; `tsc --noEmit` and ESLint on the two changed components clean. NOT RUN: stage ③, the API e2e and a dev-cluster proof (not committed yet), and a browser check of the copy changes.

### Gate evidence (stage ②)

- `@arcaai/workflow-contract`: `vitest run` → **84 files / 1466 tests passed**; `tsc --noEmit` clean.
- `@arcaai/applications`: `vitest related` over the 7 changed source files → 1171 files / 15007 tests, **2 failed**. Both were in `fact-ledger-opinion.task1177.test.ts` (shape expectation, updated above; 3/3 now pass). `tsc --noEmit` clean.
- `@arcaai/admin-console`: `vitest run src/features/workflow-studio src/shared/agent-wizard src/features/agents` → **219 files / 1574 tests passed**; `tsc --noEmit` clean. One run had a load-related failure in the new dialog test; it passed 5/5 alone and in the full rerun.
- ESLint on every changed TS/TSX file: no warnings, no errors.
- `py-workflow-contract`: 192 passed, 1 failed, `test_parity.py::test_property_names_match_the_normative_schema[promptTemplateRef]`. **Already failing and out of scope**: it compares schema files this ticket does not touch.
- Harness: `pytest -k "data_contract or workflow_settings or interpreter"` → **1503 passed, 10 failed**. All 10 are in `test_seeded_consultation_graph_task930.py` (5) and `test_consultation_transcript_ingress_task1006.py` (5). **They were already failing:** with `data_contract.py` reset to HEAD, the same files fail 5 + 5 the same way (`5 failed, 4 passed`; `5 failed, 52 passed`). Out of scope, not touched. The TASK-1036 data-contract fixture test: 35 passed.

**NOT RUN**
- Stage ③ (`turbo run build lint typecheck test --filter=...[dev-2.3]`) and API e2e: the orchestrator runs these after commit. Local e2e needs the local HOPE stack, which the owner has ruled out; a dev-cluster proof like TASK-1177's is the substitute.
- Runtime check of the console in a browser (both themes): not done. axe passes in unit tests.
- Realtime and live running note (`LIVE_SOAP_SNAPSHOT`): not covered. Citations there are unchanged.

## Change History

| Date | Change |
|---|---|
| 2026-11-24 | **Review round 2 (owner report: "validation error when disabling; facts and citations still generated").** Findings: (F-1) the Save-draft toast `SCHEMA: parameters/note: property is not declared and additionalProperties is false` comes only from `agent.service.ts` `structuralFindings` against `AGENT_PARAMETER_SCHEMAS`; `dev-2.3` HEAD accepts `note` on every path (API PATCH of a v2 draft, Agent Studio, Workflow Studio, reproduced on the local test stack), so the API that answered runs a contract build older than `cdb2df43f` while its console is newer (environment skew, not a code defect). (F-2) agent switches were read only from the `onEnd` finalizer (OD-2), so a switch on any other note agent did nothing. (F-3) the frozen `agentRef.versionNumber` was read even for `follow-active` refs, so a new agent version had no effect until the version cascade re-published the workflow. (F-4) with the ledger off, OD-7 rescue ledgers still fed the clinician-facing "Today's Recorded Facts" block. (F-5) the live running note keeps its citations. Owner decisions (Tap Huynh, 2026-11-24): **OD-6** the agent switches are read from EVERY `core.agent` of the governing workflow; per switch, any `off` wins, else any `on`, else inherit (replaces OD-2). **OD-7** a `follow-active` ref reads the agent's ACTIVE published version; only a `pinned` ref reads its number. **OD-8** ledger off keeps the OD-7 (TASK-1177) on-demand rescue internal only — no Recorded Facts block, coverage stays `ledger_disabled`. **OD-9** citations off also strips the live running note delivered to clients (scope and design to be confirmed: offsets, section patches, late-join snapshot). |
| 2026-11-18 | Plan approved by the owner (Tap Huynh), "Approve as recommended": OD-1 workflow → agent → tenant → SYSTEM → on; OD-2 finalizer agent only; OD-3 strip at store time, checks on the cited draft; OD-4 citations switch at agent / workflow / tenant / SYSTEM; OD-5 ledger and citations independent. |
| 2026-11-18 | Ticket opened from GitHub issue #104 after review showed TASK-1177 does not cover per-agent control or citation markers. Plan and OD-1…OD-5 written; awaiting approval. |
