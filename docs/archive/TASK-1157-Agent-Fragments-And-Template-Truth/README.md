# TASK-1157 — Agent fragments access and document-template truth

| Field | Value |
|---|---|
| Status | Review (deployed to dev at `ddcbf4dce`; real note proven; API e2e, axe and light theme outstanding; follow-up tests merged locally, not pushed) |
| Approval | Plan and all recommended decisions approved by the owner (Tap Huynh), 2026-11-05: OD-1 anyone who can edit agents, under Advanced; OD-2 make the agent template real, node slug first; OD-3 ERROR at validate/publish, draft save allowed; OD-4 workflow tier; OD-5 add `workflowCount`; OD-6 separate ticket; OD-7 keep UAT test data until Wave 2 is verified. Ticket number TASK-1157 accepted. |
| Type | bugfix + feature |
| Tier | **Major** — crosses admin console, application services and runtime |
| Risk flags | public API contract (lineage response, new findings), workflow/runtime behaviour, config cascade |
| Base branch | `dev-2.3` |
| Found by | Cluster and ArcaAI UAT walkthrough, 2026-11-05 |

Ticket number: highest found is TASK-1156 (`docs/implementation` and `git log`). `docs/archive` is off-limits and was not scanned, so the owner confirms the number.

## Requirement Analysis

### Problem

1. Admins cannot choose composable fragments when creating an agent, although 42 of 148 agent rows use them and the output language policy can only travel as a fragment.
2. Editing a fragments agent is a one-way door: choosing another source removes the fragments option.
3. The agent's document template appears to have no effect on generated notes, while the console presents it as the template in use.
4. Screens disagree about which template is used, and agent validation accepts a template that does not exist.

### Acceptance criteria

Each becomes a test, seen RED first.

**Wave 1 — fragments access**

- **AC-1** Given a new text agent, when the admin opens "Advanced" under Instruction source, then "Composable fragments (conditional)" can be selected and the fragment editor works.
- **AC-2** Given a wizard run with fragments, when the admin creates the agent, then the request carries `instruction.fragments` and any document template.
- **AC-3** Given an agent with fragments, when the admin selects another source, then the fragments option stays visible and returning restores the rows.
- **AC-4** Given unsaved fragment rows and another source selected, when the admin saves, then the console warns that the fragments will be replaced and requires confirmation.

**Wave 2 — template truth**

- **AC-5** Characterisation: a test pins which runtime paths read `instruction.documentTemplate` before any behaviour changes.
- **AC-6** Given a summary node with no `documentTemplateSlug` and an agent naming a servable template, when a note is generated, then the agent's template is used (subject to OD-2).
- **AC-7** Given a node slug and a different agent template, then the node slug wins and the inspector says so.
- **AC-8** Given a node bound by `documentTemplateSlug`, when the inspector opens, then it shows that template, never "Tenant default".
- **AC-9** Given an agent whose template is missing or not servable, when validated for publish, then `DOCUMENT_TEMPLATE_UNAVAILABLE` blocks publish at `instruction.documentTemplate`. Saving a draft stays allowed.
- **AC-10** Given a tenant with no default but workflows naming templates, when the Document Templates page opens, then the banner does not claim everything is generated as SOAP.
- **AC-11** Given an agent with a template, when a Studio test runs, then the result states which template a consultation would use and that this test does not apply its layout.
- **AC-12** Every template label says "current published version" where the runtime serves the pinned published or approved version; none says "never pinned".

**Wave 3 — reporting and guidance**

- **AC-13** Given an agent used only by a published workflow, then the list shows it as in use, not `Unassigned`.
- **AC-14** Given a fragment `when` that reads a path with no `has(...)` guard, when validated, then a WARNING names the fragment and suggests the guarded form.
- **AC-15** Given `condition_error` in a Studio test, then it appears as a visible warning naming the fragment.
- **AC-16** Given a guardrail refusal, then the visible message contains no region hashes. `regions` stays in the structured finding.

**Wave 4 — polish**

- **AC-17** The wizard preselects the first provider that has a model for the task.
- **AC-18** A fresh inline prompt field shows no error until it has had text.
- **AC-19** Publishing a template refreshes the picker's catalog with no delay.
- **AC-20** If the agent picker's catalog fails to load, it shows an error and Retry, not an empty list.
- **AC-21** The template picker is sorted by name and searchable; Review shows the template name.
- **AC-22** Switching task clears the document template, and the "lose answers" check counts it.
- **AC-23** The draft tab does not say "not validated yet" above a validation report.
- **AC-24** New template form derives the slug from the name until the slug is edited; the placeholder reads as a placeholder.

### Out of scope

- Adding the language policy to new agents automatically (see OD-6).
- The workflow "Pinned document version" removal already scheduled by the publish-pins deprecation.
- `INPUT_MULTIPLE_PRODUCERS` warnings on exclusive branches. Record as a separate ticket if confirmed.
- Changing any approved document template structure (`owner-document-templates-frozen`).

### Assumptions

- Agent `documentTemplate` was meant to work: `agent-schemas.ts:985` calls the node field a per-node override, and OD-7 / OD-22 describe the agent as the source.
- A tenant template is CONTENT, so resolution stays in the request tenant with no SYSTEM read.

### Open decisions (recommended answer first)

| ID | Decision | Recommended | Alternative |
|---|---|---|---|
| OD-1 | Who gets fragments in the create flow? | Anyone who can edit agents, behind a collapsed "Advanced" control | Platform admins only |
| OD-2 | What should the agent's template do? | Make it real: order is node slug, then agent template | Remove the agent picker and bind on workflow nodes only |
| OD-3 | Severity for an unusable template | ERROR at validate/publish; draft save allowed | WARNING only |
| OD-4 | Tier position of the agent template | Same workflow tier, so assignments still outrank it | Above assignments |
| OD-5 | "Used by" for workflow-only agents | Add `workflowCount` to the lineage response | Relabel the badge "No direct assignment" |
| OD-6 | Language policy on new agents | Separate ticket | Include here |
| OD-7 | UAT test data from the walkthrough | Keep until Wave 2 verification, then delete | Delete now |

## Current State Evaluation

### Evidence (2026-11-05, cluster `hope-v2-dev`, tenant ArcaAI UAT)

| Finding | Evidence |
|---|---|
| Fragments hidden | `instruction-binding-form.tsx:222`; both callers pass `simple`; reproduced in the wizard |
| One-way door | Reproduced in draft editor; unit probe saved `{"systemPrompt":"x"}` |
| Fragment backend intact | API create returned 201; editor renders for that agent |
| Bad template accepted | `POST admin/agents` 201; validate `VALIDATED`, `findings: []`; Studio `No problems found.` |
| Agent template not consumed | Readers end at `agent-resolver.service.ts:360-424`; `agent_version_cache.py:48` only avoids caching it. Code search, **not yet proven at runtime** |
| Runtime uses the node field | `realtime-lane.ts:456` reads `node.config.documentTemplateSlug` |
| Node field invisible | 46 published nodes carry it; `document-binding.ts` reads only `documentTemplateId`, so the inspector shows "Tenant default" |
| Agent and node agree today | 0 mismatches where both exist |
| Stricter publish is safe | 0 of 33 enabled agents name an unusable template |
| Banner misleading | UAT shows "Generating the platform SOAP Note shape" with 11 workflows naming templates |
| `Unassigned` misleading | Lineage uses assignments only; `uat-gen-summary-new-visit` runs in a published workflow |
| Wrong label | UAT template is `PUBLISHED`; UI says "latest approved" and "never pinned"; publish says "Publish and pin" |
| Fragment dropped silently | `condition_error` in Studio; all 12 live conditions use `has(...)`, so no live impact |

### Not yet tested

Real model output, a full consultation note, workflow publish with a bad node slug, light theme, mobile width, axe.

## Implementation Plan

### Sequence and gates

| Wave | Content | Risk | Depends on |
|---|---|---|---|
| 1 | Fragments access (AC-1 to 4) | Low, console only | OD-1 |
| 2 | Template truth (AC-5 to 12) | **High**, runtime | OD-2, 3, 4 |
| 3 | Reporting and guidance (AC-13 to 16) | Medium, API contract | OD-5 |
| 4 | Polish (AC-17 to 24) | Low, console only | none |

Waves 1 and 4 touch overlapping console files, so they run in order. Wave 2 starts with AC-5 and stops for owner review if the code conclusion turns out wrong.

### File order (layer chain)

**Wave 1**
- `features/agents/components/instruction-binding-form.tsx` — Advanced disclosure; keep the option once fragments rows exist
- `features/agents/lib/draft-patch.ts`, `features/agents/components/draft-config-form.tsx` — replacement confirmation
- `shared/agent-wizard/agent-wizard.tsx` — same confirmation in edit mode

**Wave 2**
- `packages/applications/src/services/agent/agent-findings.ts`, `agent.service.ts` (`collectFindings`) — `DOCUMENT_TEMPLATE_UNAVAILABLE`; `packages/workflow-contract/src/publish-findings.ts`
- `packages/applications/src/services/consultation/live-documentation/realtime/realtime-lane.ts`, `live-documentation.service.ts`, `note-composition/expected-note-template.service.ts`, `harness/harness-internal.service.ts` — one shared "node slug, then agent template" derivation feeding `laneSlug`
- `apps/admin-console/.../workflow-studio/lib/document-binding.ts`, `inspector/document-binding-field.tsx`, `inspector/agent-summary-section.tsx`
- `features/document-templates/lib/effective-template.ts`, `components/effective-template-banner.tsx`
- `features/agents/components/draft-test-panel.tsx`, `agent-draft-test.service.ts`
- Copy: `shared/agent-wizard/simple-parameters.tsx:258`, `agent-summary-section.tsx:185`

**Wave 3**
- `agent.service.ts` (lineage summary reuses the `archiveBlockers` workflow read, batched, no N+1), lineage DTO, `shared/versioning` state badges
- `agent.service.ts` `conditionFindings`, `packages/workflow-contract/src/prompt-composition.ts`
- `agent.service.ts:2401` screening message; `draft-test-panel.tsx:330`

**Wave 4**
- `model-picker.tsx:145`, `instruction-binding-form.tsx:197`, `shared/catalog/document-templates.ts`, `features/document-templates/api/hooks.ts:84`, `simple-parameters.tsx`, `agent-wizard.tsx:421`, `agent-detail.tsx:872`, `create-template-form.tsx`

### Test list

| AC | Lowest layer | New test |
|---|---|---|
| 1, 3 | Component | `instruction-binding-form.fragments.task1157.test.tsx` |
| 2 | Unit | extend `create-agent-wizard.fragments.task947.test.ts` |
| 4 | Component | `draft-config-form.fragments.task1157.test.tsx` |
| 5, 6, 7 | Unit, then integration | `document-template-agent-tier.task1157.test.ts`; realtime branch test |
| 8 | Unit + component | `document-binding.test.ts`, `document-binding-field.test.tsx` |
| 9 | Service | `agent-document-template.task1157.test.ts` |
| 10 | Component | `effective-template-banner.task1157.test.tsx` |
| 11 | Service + component | draft-test ack; `draft-test-panel.task1157.test.tsx` |
| 12 | Component | update copy assertions |
| 13 | Service + e2e | `agent.lineages.task1157.test.ts`; `task-965-lineage-activate.spec.ts` |
| 14 | Contract + service | `prompt-composition` unit; `agent.composite-publish` |
| 15, 16 | Component + service | draft-test panel; screening finding |
| 17–24 | Component / unit | one colocated test each |

### Test-impact map

| Existing test | Change | Why |
|---|---|---|
| `instruction-binding-form.simple.task1036.test.tsx:90` | **Rewrite** | Pins "hides composable fragments", the decision being reversed |
| `agent-detail.task947.test.tsx:156` | Review | Locates the fragments radio |
| `simple-parameters.task1036.test.tsx:160` | Update | Copy changes |
| `instruction-extras.task1036.test.ts`, `draft-patch.task1080.test.ts` | Review | Wording and template patch behaviour |
| `agent-document-template.task1036.test.ts` | Extend | New finding; the repository injection stays optional |
| `agent.composite-publish.task947.test.ts`, `publish-findings.test.ts` | Extend | New finding codes |
| `realtime-template-branch.task946.test.ts`, `realtime-core.task864.test.ts`, `live-documentation.template-from-lane.task891.test.ts` | Extend | Lane slug derivation |
| `document-binding.test.ts`, `document-binding-field.test.tsx` | Extend | Slug binding |
| `document-templates-screen.test.tsx:181-206`, `effective-template-banner.task1102.test.tsx:47` | Update | Banner state |
| `agents-lineage.task965.test.tsx:244-252`, `state-badges.test.tsx:64`, `agent.lineages.task965.test.ts`, `task-965-lineage-activate.spec.ts` | Update | `Unassigned` meaning |
| `model-picker.task{890,952,958,1150}.test.tsx` | Review | Default provider |
| `minors.task1094.test.tsx:115-117` | Keep green | Empty-prompt behaviour |
| `agent-detail.blocking.task1059.test.tsx:152` | Update | "not validated" label |

### Stage-③ gates

| Gate | Applies because |
|---|---|
| `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]` | All waves |
| `pnpm harness:test`, if harness files change | Runtime derivation |
| API e2e for lineage, plus the five generated artifacts and checks | Lineage response changes |
| Console runtime check, both themes, axe | UI screens |
| ArcaAI UAT browser pass on the cluster after deploy | Owner-approved test tenant |

### Lanes

One writer at a time on `dev-2.3`, or one worktree per wave if the owner wants parallel work. Waves 2 and 3 both edit `agent.service.ts`, so they cannot run in parallel.

## Implementation Summary

All four waves are implemented in worktree `../hope-v2-task-1157`, branch `task-1157`. Nothing is committed.

### Changes from the plan

| Plan | What was built | Why |
|---|---|---|
| Change each runtime reader to fall back to the agent's template | Workflow publish stamps the agent's slug on the compiled node (`publish-pins.ts`) | One point instead of three note paths; the readers already use the node field; the authored graph stays untouched |
| "node slug, then agent template" per node | Stamp only when NO node in the graph authors a template | `realtimeDocumentTemplateSlug` takes the first reachable node, so an upstream stamp would outrank a template authored further down |
| Finding on validate and publish in every phase | Publish phase only; WARNING in SYSTEM | The test bench never applies the layout; a SYSTEM agent runs in tenants, where the template is a clone |
| Searchable template picker (AC-21) | Sorted by name; Radix type-ahead only | No searchable select exists in this form; a search box is a separate component change |
| Studio states the template via the API | Console note from the agent's own instruction | No API change needed |

### Known limits

- An agent's template takes effect when a workflow using it is next published, as with any agent version change.
- A workflow mixing authored and agent-only templates gets no stamp, so its agent-only steps fall to the tenant default.
- Two agent steps with different templates and no authored node: the first reachable one wins.
- `template-usage.service.ts` scans the authored graph, so a stamped workflow is listed through its agent, not as a workflow.
- A transient database failure during agent publish reports the template as unusable.
- `unguardedConditionPaths` is advisory and does not reason about `||`.

### Review outcomes (round 1, correctness)

| Finding | Outcome |
|---|---|
| HIGH stamp hijacks the first-match lane | Fixed, test added |
| MEDIUM unusable stamp suppresses the tenant default | Fixed: not stamped, `AGENT_DOCUMENT_TEMPLATE_UNAVAILABLE` warning |
| MEDIUM draft bench refused with 400 | Fixed: publish phase only |
| MEDIUM promotion strands a SYSTEM draft | Fixed: WARNING in SYSTEM |
| LOW condition edge cases | Fixed: method calls, `has (`, guard direction |
| LOW transient false ERROR, usage scan | Accepted, listed under Known limits |

### Review outcomes (round 2, UX and accessibility; tenancy and API)

| Finding | Outcome |
|---|---|
| MEDIUM `Used by` filter still filed workflow-only agents under `unassigned` | Fixed |
| MEDIUM activate dialog said nothing depends on a workflow-only agent | Fixed: says workflows keep their pinned version |
| MEDIUM banner wording omitted the agent tier | Fixed |
| MEDIUM misleading refusal when a template read fails | Fixed: message no longer claims a cause it cannot know |
| MEDIUM unbounded per-list read, and LOW overcount of superseded versions | Fixed: `isActive: true`, so only live versions are read and counted |
| LOW Advanced link read as plain text; retry alert too assertive; empty derived slug not flagged | Fixed |
| LOW keyboard order: revealed radio sits before the button | Accepted: reachable by Shift+Tab, no focus trap |
| LOW `role="status"` on a pre-populated line | Accepted |
| LOW publish check skips dangling-pin detection | Accepted: a dangling pin is already logged as a data defect |
| No problem found | Tenant isolation, entity-tenant reads, message content, generated artifacts, confirm dialogs in a form |

### Gate evidence (2026-11-05, branch `task-1157` before merge)

| Gate | Result |
|---|---|
| `pnpm --filter @arcaai/workflow-contract test` | 82 files, 1432 tests passed (run before the last two server edits; contract unchanged since) |
| `pnpm --filter @arcaai/applications test` | 1836 passed, 1 skipped; 24289 tests passed, 4 skipped |
| `pnpm --filter @arcaai/admin-console test` | 742 files, 6687 tests passed |
| `pnpm --filter @arcaai/api test` | 516 passed, 2 skipped; 5952 tests passed, 5 skipped |
| `pnpm turbo run typecheck lint` on the five touched packages | 26 of 26 tasks successful |
| `pnpm api:openapi:check`, `api:portal:check`, `gen:admin:check` | no drift |

An earlier `applications` run reported 1 file failing to load with no failing test, during concurrent edits. It did not recur, and the file was not identified.

### Merge evidence (2026-11-05)

Merged into local `dev-2.3` as `bf241c93e`, not pushed. Branch `task-1157` first took TASK-1158 and was gated clean: workflow-contract 1432, applications 24289 (4 skipped), admin-console 6691, api 5952 (5 skipped), typecheck and lint 26 of 26, artifact checks no drift. TASK-1159 landed after that and touched only `apps/text` and docs.

Stage ③ on merged `dev-2.3`: `pnpm turbo run build lint typecheck test --filter=...[a0ff60fac]` **did not pass cleanly**. `@arcaai/admin-console#test` failed in both parallel runs: the forced rerun failed 2 of 742 files, `ai-providers-screen.test.tsx` (axe test, `Timed out in waitFor`) and `settings-registry-screen.test.tsx` (element not found in time). Neither file is in this diff. Run alone, the whole console suite passes (742 files, 6691 tests) and those two files pass (79 tests). They were not run on the pre-merge base, so "already flaky" is an inference, not a measurement. Artifact checks show no drift.

**NOT RUN:** API e2e `task-965-lineage-activate.spec.ts` (needs the test infra; owner's shared surface); console runtime check, both themes and axe per screen (not deployed; `owner-no-local-hope-for-e2e`); UAT browser pass and a real consultation note (AC-6 is proven by unit test only); `pnpm harness:test` (no harness files changed).

### Deploy evidence (2026-11-05)

`dev-2.3` pushed at `ddcbf4dce`, including TASK-1158, TASK-1159 and a TASK-1154 seed fix. Pipeline 1595 passed; Argo synced deployment `0e9e7038`. Verified on the live cluster in ArcaAI UAT:

| Check | Result |
|---|---|
| New agent opens on a provider with models | `Hope provider` |
| Advanced options reveals fragments; wizard builds and publishes a fragments agent | `zz-claude-test-stamp-agent`, PUBLISHED, source `composite` |
| Review shows the template name; picker sorted | Yes |
| Nonexistent template at validate | `DOCUMENT_TEMPLATE_UNAVAILABLE`, blocking, status DRAFT |
| Unguarded condition | `PROMPT_FRAGMENT_CONDITION_UNGUARDED` warning |
| Workflow publish stamps the agent's template | Compiled node `documentTemplateSlug: zz_claude_test_template`; authored graph unchanged |
| Leaving fragments and returning | Option stays, both rows restored, no early red error |
| `Used by` | 25 agents report workflows |
| Banner on UAT | `No tenant default is being served` |
| Inspector on `n_summary_new` | Shows the bound template, not Tenant default |
| Draft label after a blocking validation | `has problems to fix before it can be published` |

### Real note evidence (2026-11-05, owner approved the model load)

`uat-gen-consultation` was cloned with every template removed from its steps and published. Publish stamped `n_summary_new` with `uat_gen_new_visit` and `n_summary_revisit` with `uat_gen_revisit`, from the agents alone. A synthetic General Medicine new-visit case (TASK-1118 `testdata/GEN.json`, UAT service account) ran on it as consultation `01a1ab26-791a-738a-af38-8ab1d04a0176`.

The note took 42.8 s. It has the template's 10 sections in order, Presenting Complaints to Plan of Care, and no SOAP headings. `GET consultations/:id/document-template` answered `slug: uat_gen_new_visit, resolvedFrom: department, resolvedVia: workflow, enforced: true`. UAT has no tenant default, so the template could only have come from the agent. This proves section structure and provenance. Note content quality was not assessed.

The workflow set needed a non-default sibling row, which cannot change default routing, and it was removed after the run. All UAT test data is soft-deleted (OD-7): 0 live `zz-claude` agents, workflows, templates or assignments; 11 UAT workflows still active. Consultation `01a1ab26-791a…` stays in UAT, STOPPED.

**Still NOT RUN:** API e2e, per-screen axe, light theme, the Studio template note and condition warning in the live console, the live realtime lane with audio.

Follow-up tests added after the merge: `simple-parameters.task1157.test.tsx`, `agent-wizard.task1157.test.tsx` (5 tests, each seen failing against a deliberate break; the AC-4 test covers the publish button only).

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Ticket created from the UAT walkthrough; plan awaiting owner approval |
| 2026-11-05 | Owner approved the plan and every recommended decision; implementation started |
| 2026-11-05 | All waves implemented in worktree `task-1157`; two review rounds resolved; stage ② gates green; awaiting commit and merge decision |
| 2026-11-05 | Owner approved commit and merge; merged into local `dev-2.3` as `bf241c93e`; stage ③ has two load-sensitive console failures outside this diff |
