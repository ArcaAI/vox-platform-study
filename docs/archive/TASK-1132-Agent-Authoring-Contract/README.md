# TASK-1132 — Agent authoring contract: variables, invocation slots, managed parameters, codegen input type

| Field | Value |
|---|---|
| Status | Pending |
| Type | bugfix (F-12, F-14, F-30) + docs/explanation (F-09) |
| Tier | Major. Risk flags: public API contract (agent invocation error body, OpenAPI text), public SDK output (`@arcaai/vox-codegen`), config/authoring gate vocabulary. Falls to Standard if OD-1 and OD-2 are answered as recommended (no vocabulary or scope change) |
| Priority | P2. No data is wrong. Authors lose time and ALaaS hand-writes a type (F-30) |
| Repos | hope-v2 dev-2.3 only |
| Source | TASK-1118 findings F-12, F-14, F-09, F-30 |
| Related | TASK-1035 (790f7effb, 12c619f8d: gate and `PLATFORM_CONTEXT_VARIABLES`), TASK-1036 (e529ba565, 212a2f001: platform-managed paths; Review), TASK-983 (5c595fd1c: `requiredVariables`), TASK-890, TASK-931/982 (vox-codegen). Overlaps none open. Extends 983/1035/1036: they shipped the mechanisms, this ticket fixes how they read to an author |
| Depends on | none. Shares no files with 1133 or 1134 |

## Summary
Four authoring-contract defects. (1) Publish refuses `{{context.formatted_vitals}}` etc., and nothing tells the author the accepted routes. (2) A template-bound agent run needs the same map under `context` and `variables`, and the 400 names the wrong slot. (3) The platform-managed parameter 403 is by design but unexplained, and its text is wrong for create. (4) Codegen emits `unknown` input types for agents with no authored input schema.
Plan: fix messages and docs, add a seed-through-the-gate parity test, fix the codegen transpiler. No vocabulary change unless the owner asks (OD-1).
Status: draft. Next: owner answers OD-1, OD-2.

## Findings covered
| ID | Severity | Finding text (from TASK-1118 findings.md) | Evidence |
|---|---|---|---|
| F-12 | Medium | Agent publish refuses `{{context.formatted_vitals}}`, `{{context.pre_summary_text}}`, `{{context.prior_visit_summary}}` (PROMPT_VARIABLE_UNDECLARED) because they are not in `PLATFORM_CONTEXT_VARIABLES`, yet the seeded `general-medicine-summarization` agent uses `formatted_vitals` (seeds bypass the gate). A tenant cannot author an agent the way the platform's own reference agent is written. The context-schema `context` kind declares these names but is not consulted unless it is the sole kind | results/05-agents-summary.json; results/05-pin-publish-1793560836993.json (the 400 text) |
| F-14 | Medium (DX) | A template-bound agent whose instruction binds variables to `trigger.context.<name>` and whose prompt reads `{{context.<name>}}` needs the SAME map sent twice on `POST /agents/:slug/invocations`: under `context` (for `{{context.*}}`) AND under `variables` (for the `trigger.context.*` bindings). Sending one gives 400 PROMPT_VARIABLES_MISSING naming the other set. The error text ("send under `context`") is misleading for the `trigger.context.*` half | results/pre/GEN-PS-3.json (smoke runs) |
| F-09 | Info (by design, undocumented in console) | A tenant cannot set NER `threshold`/`aggregation` nor ANY `SPEECH_TO_TEXT` parameter (decoding.languageMode, beamSize, fallback.*, audioFrontEnd.*): `POST /admin/agents` gives 403 "These agent parameters are managed by the platform ... send the stored value back unchanged, or omit it". Cloning an existing agent's parameters verbatim into a NEW agent is therefore refused | results/05-agents-ner.json, 05-agents-asr.json (only the successful retry is saved: create 201, publish 200) |
| F-30 | Low (DX) | `@arcaai/vox-codegen`: an agent with `inputSchema: null` (all UAT pre-summary agents) generates `Input = (unknown \| unknown \| unknown)`, so its input has no compile-time checking. ALaaS now declares the pre-summary body by hand; the runtime body was verified live (202 then COMPLETED on `case-notes-pre-summary` and `uat-gen-pre-summary`, 11-12 s). The generator should render the gateway's default input schema | evidence/11-codegen/hope-published-catalogue.uat.ts:18; results/12-pre-summary-text-body.json; ALaaS `hope-published-catalogue.ts:18` |

Evidence notes. F-14: `results/pre/GEN-PS-3.json` was not opened; the mechanism below was read in code. F-09: the 403 body itself is not saved; the code that produces it is read.

## Requirement Analysis
**Acceptance criteria**
- AC-1 (F-12). Given every seeded TEXT_GENERATION agent, when its instruction is run through the same publish gate a tenant agent passes (`AgentService` template check, `agent.service.ts:2593-2620`), then no seeded agent yields a `PROMPT_VARIABLE_UNDECLARED` finding, or each exception is named in the test with a reason.
- AC-2 (F-12). Given a template that reads `{{context.formatted_vitals}}` and a tenant agent with no context-schema kind declaring it, when it is published, then the refusal names the two accepted routes: declare the name in a context-schema kind, or read it as a bare variable bound with `{ path }`. Today the text says only "`formatted_vitals` is not declared by the schema bound to `context`" (`template.ts:538`).
- AC-3 (F-14). Given an agent with binding `pre_summary_text -> {path: trigger.context.pre_summary_text}` and a request that omits `variables.pre_summary_text`, when invoked, then the 400 `suppliedUnder` entry for that path is `variables` (name `pre_summary_text`), not `context`. Given a request that supplies it under `variables` but omits a `{{context.x}}` name, the entry is `context`.
- AC-4 (F-14). Given the same agent, the agent summary (`GET /agents/:slug`) documents which required names go under which key (the data exists: `requiredVariables`), including the bound-name case.
- AC-5 (F-09). Given a tenant admin `POST /admin/agents` with a platform-managed parameter, when refused, then the 403 message says what to do for CREATE (omit the path; the model defaults apply) and keeps `code: AGENT_PARAMETER_PLATFORM_MANAGED` and `paths`. Today the text says "send the stored value back unchanged", which has no meaning on create.
- AC-6 (F-09). The create and import routes' OpenAPI description lists the platform-managed paths rule and a 403 response. The console shows a plain-language message for that code.
- AC-7 (F-30). Given an agent whose `inputSchema` is the gateway default (`AGENT_IO_DEFAULTS.TEXT_GENERATION`), when `@arcaai/vox-codegen` emits its input type, then the type is a union of three object shapes (`message`, `text`, `variables` forms), not `unknown`.

**Out of scope.** Letting tenants edit platform-managed parameters (by design, TASK-991 OD-3, TASK-1036 OD-11). Changing which names the gateway binds. Run-API error detail (see TASK-1133 OD-3).

**Assumptions.** The gate's per-name rule is correct; the problem is that the message and docs do not state the routes. The ALaaS hand-written type can be deleted after AC-7 (ALaaS repo, separate step, not in this ticket).

**Open questions**
- OD-1 (owner). Should `formatted_vitals`, `pre_summary_text`, `prior_visit_summary` join `PLATFORM_CONTEXT_VARIABLES`? Recommended: no. The list means "names the gateway binds itself on every lane" (`platform-context-variables.ts:45-58`). On a direct agent invocation the gateway binds none of these three; `formatted_vitals` is only an alias of `safe_vitals` in prompt assembly (`prompt-assembly.service.ts:477-484`), and the other two are caller or workflow data. Adding them would pass the gate and then fail at invoke time. If the owner says yes: each name needs a binding on the invocation lane, the alias-parity test (`consultation-read-schema.task1036.test.ts:156`) and a PHI class.
- OD-2 (owner). For F-14, fix the message only (recommended), or make a `trigger.context.<name>` binding also resolve from the flat context on the invocation plane so one map is enough? The second changes seeded-agent behaviour and run scope (`agent-invocation.service.ts:469`), needs a Major gate and replay checks. If the owner picks it, AC-3/4 change to "one map works" and this ticket grows by a lane.
- OD-3 (owner). Fix F-30 only in the transpiler (recommended; no gateway change) or also add `type: 'object'` to the default schema branches? The second alters a frozen default (`agent-schemas.ts:1217-1245`) and every stored agent that copied it.

## Current State Evaluation
Observed facts are from code read in this run; causes marked hypothesis are not proven.

**F-12.** The gate adds `PLATFORM_CONTEXT_VARIABLES` (11 names: current_department, dna_redaction_rules_text, dna_style_text, formatted_previous_visits, formatted_test_results, language_name, safe_age, safe_dob, safe_gender, safe_vitals, visit_type) under `context` for TEXT_GENERATION (`agent.service.ts:2612-2616`, `platform-context-variables.ts:41-53`). `formatted_vitals`, `pre_summary_text`, `prior_visit_summary` are not in it. Contradiction with the finding text: the seeded `general-medicine-summarization` agent does not read `{{context.formatted_vitals}}`. Its template reads the bare `{{formatted_vitals}}` (`07-prompt-template.ts:1775`) and its agent binds `formatted_vitals -> {path: trigger.context.formatted_vitals}` (`25-agents.ts:738-750`, `1133`). A bare name with a binding is a declared variable (`template.ts:524`), so that spelling passes the gate. The UAT failure came from the UAT templates writing `{{context.formatted_vitals}}` (results/05-pin-publish-1793560836993.json shows that exact text). So "seeds bypass the gate" is true as a process fact (seed rows are written directly), but the seeded form and the refused form are different spellings. The real gap: an author cannot discover the bare-variable route. Whether every seed passes the gate today is unverified (AC-1 measures it).

**F-14.** On the invocation plane `trigger` is the flat request `context` (`agent-invocation.service.ts:469`, `contextScopeFor` 376-385; `buildPromptScope` aliases `trigger` and `context`, `prompt-scope.ts:105-114`). Seeded bindings are written `trigger.context.<name>`, which assumes the workflow-lane envelope `{context: {...}}`. On the flat scope `trigger.context.<name>` does not resolve, so the binding is "unresolved" (`splitBindings`, `agent-required-variables.ts:123-138`) until the caller sends a `variables.<name>` override (`variables = {...bound, ...input.variables}`, `agent-invocation.service.ts:458`). The `{{context.<name>}}` reads resolve from `context`. Hence two copies. The misleading text: `promptVariableSlot` returns `context` for any path rooted at `trigger` (`agent-required-variables.ts:60-68`), so the 400 says "send under `context`" for a path that is only satisfied by `variables`. Mechanism is read, not reproduced.

**F-09.** Create calls `guardPlatformManagedParameters(task, params, undefined)` (`agent.service.ts:648`). With no current value, any platform-managed value counts as a change, so cloning parameters into a new agent is refused (`1819-1832`; a super admin is exempt). The 403 text says "send the stored value back unchanged, or omit it" (`1827-1829`), which fits update, not create. The console already explains it inside the parameter forms (`parameters-form.tsx:32`, `simple-parameters.tsx:360`: "Managed by the platform"), but nothing in the console maps the error code (grep found only comments). Evidence shows omitting the paths works: create 201 and publish 200 for the NER and ASR agents (`05-create-agents.mjs:62-77` omits them).

**F-30.** The finding says `inputSchema: null`. Contradiction: with null the generator emits a single `unknown` (`generate-catalogue.ts:100-102`). A three-way `(unknown | unknown | unknown)` comes from a non-null schema, which matches the gateway default: an `anyOf` of three branches, each with `required`, `properties` and `additionalProperties: false` but no `type` (`agent-schemas.ts:1217-1245`). `jsonSchemaSubsetToTs` renders each `anyOf` branch alone (`schema-to-ts.ts:132-135`), and a branch with no `type` falls to the final `return 'unknown'` (`:143-146`). Hypothesis (high confidence, not run): the agent detail returns that default for agents with no authored schema. The agent fetch uses `detail.inputSchema` as is (`fetch-catalogue.ts:152`).

**Already done.** TASK-983 added `requiredVariables` and the one-shot 400 with `suppliedUnder`; TASK-1035 added the platform vocabulary and context inheritance; TASK-1036 added platform-managed paths and the console notes. None covers the points above.

## Best Practice
Research R3 has no topic for authoring contracts, so none is cited. Not padded. Practice from the repo itself: a refusal should say what to do next (TASK-983's own stated aim, `agent-required-variables.ts:1-14`).

## Implementation Plan
**Test list (one failing test per AC; lowest layer)**
- AC-1: new `packages/applications/src/services/agent/__tests__/agent.seed-publish-parity.task1132.test.ts` (loads seed agents + templates as `agent.context-schema-inheritance.task1035.test.ts` does).
- AC-2: `packages/workflow-contract/src/__tests__/` template reference test file that covers `templateReferenceProblems`; if none exists, new `template-reference-message.task1132.test.ts`.
- AC-3, AC-4: extend `agent.required-variables.task983.test.ts` and `agent-invocation.missing-variables.task983.test.ts` (same dir).
- AC-5: extend `platform-managed-parameters.task1036.test.ts`.
- AC-6: console test beside `parameters-form.test.tsx`; OpenAPI check via `pnpm api:openapi:check`.
- AC-7: `packages/vox-codegen/src/__tests__/schema-to-ts.test.ts` and `catalogue.task931.test.ts`.

**Test-impact map.** Message text assertions: grep `is not declared by the schema bound to` finds only `template.ts` (no test pins the string), but grep the workflow-contract and workflow-definition tests for `not a declared variable` before editing. `PROMPT_VARIABLES_MISSING` / `suppliedUnder`: `agent-invocation.od10.task1036.test.ts`, `agent-invocation.missing-variables.task983.test.ts`, `chain-summary.agent-plane.task1006.test.ts`, SDK types `packages/vox-node/src/types/agent.ts`, `packages/agentic-sdk-v2/src/types/agent.ts`. `AGENT_PARAMETER_PLATFORM_MANAGED`: `platform-managed-parameters.task991/1036.test.ts`, `parameters-form.test.tsx`. Codegen: all of `packages/vox-codegen/src/__tests__/catalogue.task931.test.ts` and fixtures; the committed catalogue evidence file is data, not a test.

**File order.** (1) `packages/vox-codegen/src/schema-to-ts.ts` (treat a node with `properties`/`required` and no `type` as an object; do not touch the gateway). (2) `packages/workflow-contract/src/template.ts` message. (3) `packages/applications/src/services/agent/agent-required-variables.ts` and `agent-invocation.service.ts` (slot for bound paths). (4) `agent.service.ts:1827` text. (5) Create/import route description and 403 response in `apps/api/src/modules/agent*/` (route file not located in this run; find with `grep -rn "admin/agents"`). (6) Console error mapping in `apps/admin-console/src/features/agents/api/`. (7) `.changeset` entry for vox-codegen.

**Gates (stage 3).** `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`; affected Python none. Public API: the five artifacts (`pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`) and their three `:check` commands, only if a route description or response doc changes (AC-6). Route authz matrix `task-776-route-authz-matrix.spec.ts` if the route file is touched.

**Rollback.** All changes are text or transpiler output; revert the commit. Regenerated catalogues change type text only.

**Parallel lanes.** This ticket owns `packages/vox-codegen/**`, `packages/workflow-contract/src/template.ts`, `packages/applications/src/services/agent/**`, console `features/agents/api/**`. No conflict with 1133 (console `features/agents/components/studio/**`, `lib/invocation-body.ts`) or 1134. Lane split: A codegen (haiku/sonnet), B messages and parity test (sonnet), C docs and console mapping (sonnet). Judge stage (is the message right, OD answers): opus, once.

**Re-verify on the cluster.** `E2E/scripts/05-create-agents.mjs` and `05d-pin-publish.mjs` (publish the `{{context.formatted_vitals}}` template, read the new message); `12-pre-summary-text-body.mjs` (one-map body); `11-codegen-api-key.mjs` (regenerate; expect no `unknown | unknown | unknown`).

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
