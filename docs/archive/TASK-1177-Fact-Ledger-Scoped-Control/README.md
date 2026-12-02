# TASK-1177 — Fact-ledger scoped control

| Field | Value |
|---|---|
| Status | Review — merged (`dff7c7ea9`), pushed, deployed to `hope-v2-dev` (pipeline 1662), proven on the ArcaAI UAT tenant; fact ledger OFF platform-wide on dev by owner request; awaiting owner closure |
| Type | feature |
| Tier | **Major**: config tier/cascade, workflow vocabulary, note-plan contract (harness ↔ API ↔ console ↔ vox-node) |
| Branch | `dev-2.3` |
| Created | 2026-11-11 |

## Summary

Built: the fact ledger is now controlled by the governing workflow (`graph.settings.factLedger`:
on / off / inherit + extractor agent), then the tenant, then the platform default
(`consultation.factLedger.enabled`, default on). Off ⇒ no ledger, no wait, coverage `ledger_disabled`;
a note that does not fit is rescued by on-demand ledgers (OD-7 A). Tenants can set the wait and chunk size.
Deployed to dev (pipeline 1662, `58cb7023e`) and proven on the UAT tenant; the platform default is now OFF for all 7 dev tenants. Local Playwright API e2e NOT RUN (owner rule: no local HOPE stack); covered by the cluster proof below.

## Requirement Analysis

### Ask (owner, 2026-11-11)

> make sure it can be controlled by platform admin and tenant admin, in each workflow or agent or
> tenant configuration, or global platform-wide configuration

### Acceptance criteria

Effective switch = **workflow opinion → department → tenant → SYSTEM → built-in default (on)**
(settings cascade per `00-project-context.md` rule 2, with the governing workflow as the most
specific tenant-owned opinion; see OD-1/OD-2).

| # | Given | When | Then |
|---|---|---|---|
| AC-1 | no row at any scope | an encounter stops | a ledger job is queued (today's behaviour, unchanged) |
| AC-2 | SYSTEM `consultation.factLedger.enabled = false`, tenant has no row | an encounter stops | no job is queued, no extractor call, no `AiActivityRun` |
| AC-3 | SYSTEM `false`, tenant `true` | an encounter stops | a job is queued (tenant wins over the platform default) |
| AC-4 | tenant `true`; the department's assigned workflow says `off` | an encounter stops in that department | no job is queued (department control through `WorkflowAssignment`, Phase 2 finding 2) |
| AC-5 | the governing workflow says `off`, tenant `true` | an encounter stops | no job is queued; the workflow says `inherit` (or nothing) ⇒ the cascade decides |
| AC-6 | ledger disabled for the consultation | the note is composed | the composer does not wait (`ledgerWaitSeconds` ignored) and plans exactly as it does today when no current ledger exists |
| AC-7 | ledger disabled | coverage runs in the harness | coverage is `unchecked` with gap kind `ledger_disabled` (not `ledger_unavailable`), and the console shows it as information, not as a failure warning (OD-4) |
| AC-8 | a tenant admin | sets `consultation.note.ledger.waitSeconds` / `consultation.note.ledger.chunkInputTokens` for the tenant | the tenant's value is used for that tenant; others keep SYSTEM / default |
| AC-9 | the governing workflow names `factLedger.extractorAgentSlug = X` | a ledger is built | the tenant's published agent `X` is invoked; absent ⇒ `fact-ledger-extraction`; `X` missing/not TEXT_GENERATION ⇒ terminal failure with a named code, no retries (OD-5) |
| AC-10 | the tenant has deactivated `fact-ledger-extraction` and the switch is on | an encounter stops | the job fails terminally with `FACT_LEDGER_AGENT_UNAVAILABLE` (no 3× retry + D4 re-run), and the composer stops waiting at once |
| AC-11 | a request with no tenant context | the switch is resolved | SYSTEM → default only; never the Global playground tenant |
| AC-12 | a platform admin / tenant admin | reads the settings console | the switch shows one row with its source scope; a tenant admin cannot write the SYSTEM row |

### Out of scope

- Entitlements / plan matrix gating the ledger as a paid feature (could follow; OD-6).
- Changing what the ledger extracts, its schema (`hope.fact_ledger.v1`), or the recap renderer.
- Back-filling or deleting ledgers already built; turning the switch off keeps existing artifacts.
- Doctor-scope override.

### Assumptions

- A consultation's governing workflow is the one `ExpectedNoteTemplateService.governingWorkflow`
  already resolves (engine marker → selection marker → `WorkflowAssignment` by department +
  visit type), `packages/applications/src/services/consultation/note-composition/expected-note-template.service.ts:240`.
  The ledger reuses that resolution and does not add a second one.
- The settings cascade already supports `department` scope (`registry.types.ts:22`,
  `ConfigResolutionContext.departmentId`), though no descriptor uses it yet.

### Open decisions (each with a recommendation)

| # | Question | Recommendation |
|---|---|---|
| OD-1 | Does a workflow's opinion beat the tenant/department settings rows? | **Yes.** The workflow is tenant-owned content chosen for this consultation, so it is the most specific tenant opinion. It is three-valued (`on` / `off` / `inherit`, default `inherit`) so an old graph changes nothing. |
| OD-2 | Deepest settings scope: `tenant` or `department`? | **`department`.** Clinics differ (e.g. short GP visits vs long multi-encounter cases). First `maxScope: 'department'` descriptor, so the console's department editor must be checked in Phase 2. |
| OD-3 | Should a platform admin also have a hard **veto** (off for everyone, regardless of tenants)? | **No for now.** Rule 2 makes SYSTEM a fallback only; a veto is a documented exception that needs your explicit decision. If yes: a separate `globalOnly` kill-switch key, never the same row. |
| OD-4 | When disabled, what does the note coverage say? | New gap kind **`ledger_disabled`**, status `unchecked`, shown as neutral information. Alternative: no gap at all (hides that the note was not checked, so not recommended). |
| OD-5 | How is the extractor agent chosen per workflow/department? | **Workflow field `factLedger.extractorAgentSlug`**, else the tenant's `fact-ledger-extraction`. Not through `AgentAssignment` by task: every `TEXT_GENERATION` assignment would then compete with the summarizers. |
| OD-6 | Add an entitlement so plans can exclude the ledger? | **Not in this ticket**: entitlements bound what a tenant may set and need a price-book decision. Open a follow-up if wanted. |

## Current State Evaluation (2026-11-11, `dev-2.3` @ `72ff4089a`)

| Scope | Today | Gap |
|---|---|---|
| Platform | `consultation.note.ledger.waitSeconds` (120 s) and `consultation.note.ledger.chunkInputTokens` (12000): `global-kv`, `maxScope: 'system'`, `globalOnly: true` (`settings-registry/descriptors/consultation-note-composition.descriptors.ts:275,389,424`) | no on/off |
| Tenant | edit its cloned `fact-ledger-extraction` agent (model, fallbacks, prompt, parameters) | no on/off; can't tune wait/chunk |
| Department | nothing | nothing |
| Agent | fixed slug `FACT_LEDGER_AGENT_SLUG` (`fact-ledger/fact-ledger.schema.ts:14`), resolved by slug (`fact-ledger.service.ts:190`) | can't choose another extractor |
| Workflow | nothing: jobs are queued by `FactLedgerListener` on `EncounterStopped` / `FullTranscriptRebuilt` / TRANSCRIPT `ContextAdded` with no check (`fact-ledger.listener.ts:37`); `waitForLedgers` is hard-coded per call site (`harness/harness-internal.service.ts:1813,1877,1927,2044`) | workflow can't opt out |

The only way to "turn it off" today is to deactivate the agent. That makes the resolver throw
`NotFoundException` (`agent/agent-resolver.service.ts:308`). The job then retries 3× with
exponential backoff and is re-run once more (D4, `fact-ledger.processor.ts:52`). Every note waits
up to `waitSeconds` and then reports `ledger_unavailable`
(`apps/harness/src/harness/services/note_plan/coverage.py:2197`). So switching it off works only as an outage.

## Implementation Plan

### Design

1. **Switch descriptor**: `consultation.factLedger.enabled`, boolean, `global-kv`,
   `failMode: 'open-to-default'`, default `true`, `maxScope: 'tenant'` (OD-2 fallback, Phase 2),
   `globalOnly: false`, category `Consultation Note Composition`. No `consumedBy`: it is read only
   in Node.
2. **Widen** `consultation.note.ledger.waitSeconds` and `consultation.note.ledger.chunkInputTokens`
   to `maxScope: 'tenant'`, `globalOnly: false`, following the
   `NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY` precedent in the same file. Resolve both
   with the consultation's tenant (already the case in code).
3. **Workflow opinion**: a `factLedger` block `{ mode: 'on'|'off'|'inherit', extractorAgentSlug?: string }`
   in the workflow definition, compiled into `compiledConfig` and validated by the workflow
   validator (an unknown agent slug is a validation error at publish, not at run time). *Phase 2
   decides where it lives: on the graph's top level or on the realtime lane
   (`live-documentation/realtime/realtime-lane.ts:115`). Pick whichever carries no node
   semantics, so no interpreter or replay vocabulary changes.*
4. **One resolver**: `FactLedgerPolicyService.resolve(consultation) → { enabled, source, extractorAgentSlug }`
   in `consultation/fact-ledger/`. It reuses the governing-workflow lookup (factored out of
   `ExpectedNoteTemplateService`, not copied) and then the settings cascade with
   `{ tenantId, departmentId }`. Never throws: a failed workflow read falls through to the cascade;
   a failed cascade read gives the default (`open-to-default`).
5. **Producer**: `FactLedgerListener` checks the policy before computing the digest; when off it
   skips and logs at debug once per consultation. The processor re-checks before the extractor
   call (the switch may change between enqueue and run). `buildForEncounter` uses the policy's
   `extractorAgentSlug`. A missing/inactive/wrong-task agent becomes
   `FactLedgerAgentUnavailableError` → `UnrecoverableError` with code
   `FACT_LEDGER_AGENT_UNAVAILABLE`. `retryIfFailed` and `failedOnOutput` treat it as terminal,
   like `FACT_LEDGER_OUTPUT_INVALID`.
6. **Composer**: `NoteInputComposer.gather` waits `0` when the policy is off. The plan carries
   `coverage.ledger: 'disabled' | 'unavailable' | 'current'` (additive, optional, in the zod
   contract `note-plan.types.ts`).
7. **Harness**: `coverage.py` emits `ledger_disabled` when `plan.coverage.ledger == 'disabled'`,
   otherwise today's `ledger_unavailable`. Add the kind to `models.py` and the TS enum list.
8. **Console**: one switch row in the settings screen (platform admins: SYSTEM row; tenant
   admins: tenant/department rows). A `Fact ledger` section with mode + extractor agent picker in
   the workflow studio. `note-coverage-warning.tsx` renders `ledger_disabled` as neutral information.

### Test list (one RED first per AC, lowest layer)

| AC | Test (new) | Layer |
|---|---|---|
| 1–5, 11 | `fact-ledger/__tests__/fact-ledger-policy.task1177.test.ts`: cascade table incl. workflow `inherit`/`on`/`off`, department row, no-tenant ⇒ SYSTEM only, workflow-read failure falls through | unit |
| 2, 5 | `fact-ledger/__tests__/fact-ledger.listener.task1177.test.ts`: off ⇒ `queue.enqueue` not called, on ⇒ called once | unit |
| 2 | processor re-check: switched off after enqueue ⇒ no `invokeText` | unit |
| 6 | extend `note-input-composer.ledger-wait.task1079.test.ts`: disabled ⇒ no wait, `coverage.ledger = 'disabled'` | unit |
| 7 | `apps/harness/.../test_coverage_ledger_disabled_task1177.py` | pytest |
| 8 | `settings-registry/__tests__/consultation-note-composition.descriptors.task1177.test.ts`: scopes/globalOnly of the three keys; tenant value read for that tenant | unit |
| 9, 10 | `fact-ledger.agent-choice.task1177.test.ts`: workflow slug used; missing agent ⇒ `UnrecoverableError` with code; `retryIfFailed` returns false for it | unit |
| 12 | settings e2e for the key (platform write, tenant write, tenant blocked from SYSTEM) | Playwright `apps/api/tests/e2e` |
| 7 (UI) | `note-coverage-warning.task1177.test.tsx` | Vitest (console) |
| 3 | workflow validator: unknown `extractorAgentSlug` rejected at publish | unit |

### Test-impact map (existing tests to update)

| File | Why |
|---|---|
| `packages/applications/src/services/consultation/fact-ledger/__tests__/fact-ledger.task1045.test.ts` | service gains a policy dependency; agent slug no longer a constant |
| `.../fact-ledger/__tests__/fact-ledger.job-live.task1079.test.ts` | new terminal code alongside `FACT_LEDGER_OUTPUT_INVALID` |
| `.../note-composition/__tests__/note-input-composer.ledger-wait.task1079.test.ts` | wait now depends on the policy |
| `.../harness/__tests__/persist-draft-coverage.task1045.test.ts` | new gap kind passes through |
| `.../history/__tests__/note-coverage-gaps.task1066.test.ts`, `note-coverage-gaps.task1111.test.ts` | gap-kind vocabulary |
| `apps/harness/src/harness/tests/unit/note_plan/test_coverage_task1045.py`, `test_vital_limits_task1154.py` | `ledger_unavailable` path must stay identical when `coverage.ledger` is absent |
| `tests/contracts/note-plan.fixture.json` | additive `coverage.ledger` field |
| `apps/admin-console/.../note-coverage.task1111.test.tsx`, `note-coverage-warning.task1111.test.tsx` | new kind rendering |
| `settings-registry/__tests__/*governance*` (`fail-mode`, `consumed-by-resolvability`, `console-route.governance.task1033`) | first `department`-scope descriptor; widened keys |
| `apps/api/openapi.json`, `apps/admin-console/src/server/api-docs/openapi.*.json`, `packages/vox-node/src/resources/admin/schemas.ts` | regenerated (gap-kind description, workflow DTO) |

### File order and lanes (after approval)

Frozen contract first (orchestrator, one commit): the policy type, the `factLedger` workflow
block, `coverage.ledger`, gap kind `ledger_disabled`, error code `FACT_LEDGER_AGENT_UNAVAILABLE`.

| Lane | Owns | Gate it stops at |
|---|---|---|
| A (`hope-lane-deep`) | `packages/applications/src/services/consultation/fact-ledger/**`, `settings-registry/descriptors/consultation-note-composition.descriptors.ts`, `note-composition/note-input-composer.service.ts`, the extracted governing-workflow helper, workflow validator + compile for the `factLedger` block | ② |
| B (`hope-lane`) | `apps/harness/src/harness/services/note_plan/{coverage,models}.py` + tests | ② |
| C (`hope-lane`) | `apps/admin-console/**` (settings row, studio section, coverage warning) | ② + `13-nextjs-apps.md` UI gates |

Merge order A → B → C; the orchestrator regenerates the API artifacts after A.

### Stage-③ gates (orchestrator, once, after merge)

- `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`
- `pnpm harness:test`
- API e2e for the settings and workflow-definition specs (`npx dotenv -e .env.test -- npx playwright test settings workflow-definition`)
- generated artifacts + checks (`05-nestjs-api.md` §Definition of Done)
- harness replay-compat only if Phase 2 places the block on a node (design aims to avoid that)
- console runtime check in both themes + axe for the two touched screens

### Phase 2 findings (2026-11-11)

1. **Workflow block → `graph.settings.factLedger`**, beside `noteAddons` (TASK-1092 w6d), which is
   the same kind of per-workflow opinion and is read straight off the stored graph through the
   governing workflow (`ExpectedNoteTemplateService.noteAddonsForConsultation`,
   `expected-note-template.service.ts:225`). It is checksummed and frozen at publish, needs no
   column, no node, no DTO change (`graph` is opaque JSON), and is not emitted into
   `compiledConfig`, so the harness's strict `CompiledSettings` model is untouched. The settings
   key list is closed in two places that must both learn `factLedger`:
   `packages/workflow-contract/src/workflow-settings.ts:142` and its Python mirror
   `apps/harness/src/harness/temporal/interpreter/data_contract.py:570`. Console: the existing
   workflow settings dialog (`workflow-studio/components/settings/settings-dialog.tsx:178`).
   No publish check validates an agent slug in the tenant today; the `extractorAgentSlug` check
   is new.
2. **Department scope does not exist for `global-kv`.** Read ignores `departmentId`
   (`effective-settings.service.ts:124`), write refuses any scope deeper than tenant
   (`settings-registry-write.service.ts:596`), the console offers only system/tenant. Per the
   plan's fallback, **OD-2 becomes `tenant`**. A department still gets its own behaviour through
   the workflow assigned to it (`WorkflowAssignment` is department-aware), which AC-4 now tests.
3. **Ledger off breaks long consultations.** The ledger is the ONLY way the budget planner
   shrinks earlier encounters (`note-budget-planner.ts:217-237`). With no ledger, inputs between
   `singlePassRatio` and the window stay verbatim (fine); inputs over the window fail closed with
   `NOTE_INPUT_EXCEEDS_CONTEXT`. Today those notes are written. **Needs owner decision OD-7.**
   Every other consumer (recorded facts, coverage gaps, pre-summary medications, history)
   degrades cleanly when no ledger exists; only the composer waits.
4. Contract: `noteCoverageSchema` is `.strict()` (`note-plan.types.ts:250`), so
   `coverage.ledger` must be added there, in `NotePlanCoverage` (`models.py:210`, `extra="ignore"`)
   and in `tests/contracts/note-plan.fixture.json`.

### OD-7 (decided 2026-11-11, owner: **A, build on demand**) — what "off" means for a consultation that does not fit without a ledger

| Option | Behaviour | Cost |
|---|---|---|
| **A (recommended)** On-demand | Off = no ledger at encounter stop. When the composer finds the inputs over the window, it queues ledgers for the earlier encounters and waits for them (bounded by the wait setting), then reduces as today. Coverage still reports `ledger_disabled`. | Extra 10–30 s only on those rare long notes; the extractor runs only when needed. |
| B Fail closed | Off = never a ledger. Over-window notes fail with `NOTE_INPUT_EXCEEDS_CONTEXT`; the setting's description and the console say so. | Simplest; long multi-encounter cases cannot be written while off. |

## Approval

Approved 2026-11-11 by the owner (Tap Huynh), "Approve as recommended": OD-1 yes (workflow
opinion is most specific), OD-2 `department`, OD-3 no platform veto, OD-4 gap kind
`ledger_disabled`, OD-5 workflow field `factLedger.extractorAgentSlug`, OD-6 no entitlement in
this ticket.

## Implementation Summary

### What changed

| Area | Change |
|---|---|
| Workflow contract (TS + Python + harness mirror) | `graph.settings.factLedger` `{ mode?: on\|off\|inherit, extractorAgentSlug? }` admitted and validated: `packages/workflow-contract/src/workflow-settings.ts`, `packages/py-workflow-contract/.../workflow_settings.py`, `apps/harness/.../interpreter/data_contract.py`; fixture `tests/contracts/workflow-settings.fixture.json` (+5 shape cases, +1 effective case) |
| Policy | `fact-ledger/fact-ledger-opinion.ts` (pure graph reader), `fact-ledger/fact-ledger-policy.ts` (`FactLedgerPolicyService`: workflow → tenant → SYSTEM → on, never throws), `fact-ledger-policy.module.ts`; `ExpectedNoteTemplateService.factLedgerForConsultation` reuses the governing-workflow lookup |
| Settings | `consultation.factLedger.enabled` (new, `global-kv`, `maxScope: 'tenant'`, default `true`); `consultation.note.ledger.waitSeconds` and `.chunkInputTokens` opened to tenants (`maxScope: 'tenant'`, `globalOnly: false`) |
| Producer | Listener skips enqueue when off; processor re-reads the policy at run time (skips unless `onDemand`), passes the policy's extractor slug; missing / inactive / wrong-task extractor ⇒ terminal `FACT_LEDGER_AGENT_UNAVAILABLE` (ERROR run recorded, `UnrecoverableError`, not re-run by the composer, composer stops waiting) |
| Composer | Off ⇒ ledgers neither read nor waited for, `coverage.ledger = 'disabled'`, `criticalFacts = null`. On `NOTE_INPUT_EXCEEDS_CONTEXT` with the ledger off ⇒ second pass queues ledgers on demand for the encounters BEFORE the latest, waits (bounded by the wait setting), composes again. On / unwired ⇒ byte-identical plan |
| Note-plan contract | `noteCoverageSchema.ledger: 'disabled'` (optional; emitted only when off); gap kind `ledger_disabled` (TS `NOTE_GAP_KINDS`, Python `GapKind`, `NotePlanCoverage.ledger`); harness `check_coverage` raises `ledger_disabled` instead of `ledger_unavailable` when off |
| Publish gate | `workflow-definition/publish-fact-ledger.ts`: a named extractor that is not a published active TEXT_GENERATION agent in the tenant is an ERROR finding `WF-FL-001` / `FACT_LEDGER_EXTRACTOR_UNAVAILABLE` |
| Console | Workflow settings dialog: "Fact ledger" section (Use the tenant setting / On / Off + extractor agent picker, read-only when published); case-note coverage notice shows "Coverage check is off for this consultation" as neutral information for `ledger_disabled` |
| Generated | `apps/api/openapi.json`, `apps/admin-console/src/server/api-docs/openapi.{admin,business}.json`, `packages/vox-node/src/resources/admin/schemas.ts` — only the gap-kind description string; route manifest unchanged |

No DB schema change, no new route, no new node type, no interpreter vocabulary change.

### Tests (new)

`fact-ledger/__tests__/fact-ledger-policy.task1177.test.ts` (12), `fact-ledger/__tests__/fact-ledger.control.task1177.test.ts` (14),
`note-composition/__tests__/fact-ledger-opinion.task1177.test.ts` (3), `note-composition/__tests__/note-input-composer.ledger-off.task1177.test.ts` (8),
`settings-registry/__tests__/fact-ledger.descriptors.task1177.test.ts` (5), `workflow-definition/__tests__/publish-fact-ledger.task1177.test.ts` (6),
`apps/harness/.../test_coverage_ledger_disabled_task1177.py` (3), console `note-coverage-warning.task1177.test.tsx` (3),
`settings-model.fact-ledger.task1177.test.ts` (3), `settings-dialog.fact-ledger.task1177.test.tsx` (6), plus the fixture cases.

Seen RED first: contract fixture (TS, Python, harness), policy, descriptors, producer control, composer ledger-off,
harness coverage, console coverage notice, settings model, publish check. **Not seen RED** (written after the code):
`fact-ledger-opinion.task1177` and `settings-dialog.fact-ledger.task1177`.

### Test-impact map — actual

- Updated: `apps/admin-console/.../composer-models.task1036.test.ts` — exact-equality on the settings draft, which now also carries `factLedgerMode` / `factLedgerAgentSlug` (outdated expectation, not a regression).
- Not needed: every other listed file stayed green unchanged (the `ledger` field is emitted only when off, so existing plans, fixtures and coverage tests are byte-identical). `tests/contracts/note-plan.fixture.json` was NOT given a `ledger` case; the harness test covers the field by mutating a fixture plan.

### Deviations from the plan

- Department scope: dropped (Phase 2 finding 2); department control is the department's assigned workflow.
- Lanes: done by one writer in one worktree instead of three lanes (a concurrent TASK-1176 session was running gates in the primary checkout).
- Export/import: a workflow bundle's `factLedger.extractorAgentSlug` is NOT registered as a portable reference, so importing into a tenant without that agent is caught at publish (WF-FL-001), not at import. Follow-up candidate.

### Gate evidence (2026-11-11, worktree `../hope-v2-task-1177`)

```
① per-file vitest/pytest — every new file above green (see Tests).
② applications: vitest src/services/consultation src/services/workflow-definition → Test Files 717 passed, Tests 7549 passed
   applications: vitest src/services/settings-registry → 85 files, 796 tests passed
   applications: tsc --noEmit → clean; eslint (touched files) → 0 errors; 2 warnings pre-existing on dev-2.3
     (note-input-composer.service.ts no-silent-catch, workflow-definition.service.ts prettier), none added
   workflow-contract: data-contract fixtures + workflow-settings → 42 passed; eslint clean
   py-workflow-contract: pytest → 193 passed
   harness: ruff → All checks passed; black --check → clean; mypy (3 files) → no issues
③ pnpm turbo run build lint typecheck test --filter='...[dev-2.3]' --continue
   → Tasks: 32 successful, 33 total; Failed: @arcaai/admin-console#test (1 test: composer-models.task1036, outdated expectation)
   → after the update: composer-models 20/20; settings + coverage console files 56/56; console eslint --max-warnings 0 + tsc clean
   pnpm harness:test → 5703 passed (696.97s)
   five artifacts regenerated: api:build, api:route-manifest, api:openapi, api:portal, vox-node gen:admin → exit 0
```

### Deployment and cluster proof (2026-11-11, `hope-v2-dev`)

Push coordinated with TASK-1176 (its D-3 push; the D-14 spike released GPU 0 first) and TASK-1174.
Pipeline **1662** on `58cb7023e`: success, 3366 s. One retry: `scan-gpu-process-exporter` failed when
Trivy timed out downloading its DB from `mirror.gcr.io` (infra), retried as job 31135 and passed.
The gateway reported `0.0.0-dev-2-3.58cb7023` afterwards. UAT runs started only after TASK-1176's load
steps ended (11:55 UTC). Scripts and JSON in `scripts/` and `evidence/` here.

| Check | Result | Evidence |
|---|---|---|
| Every tenant's effective value after deploy | 7/7 tenants `true`, source `code-default` (no tenant row anywhere) | `evidence/switch-read-*.json` |
| AC-12 tenant admin (ArcaAI UAT) | read 200; write SYSTEM row **403** "restricted to super administrators"; own tenant row `false` → 200, read `false` source `tenant`; DELETE → back to `true` `code-default` | `evidence/tenant-admin-scope-*.json` |
| Baseline, ledger ON (`01a1ca76-b544-…`) | 1 `FACT_LEDGER` item; `FACT_LEDGER` + `ENCOUNTER_RECAP` runs; note in 41 s; coverage `unchecked` / `ledger_unavailable` (see finding below) | `evidence/t1177-ledger-on-baseline-*.json` |
| **Owner request: ledger OFF for all tenants** | `PUT consultation.factLedger.enabled scope=system value=false` as platform admin → 200, version 1; 7/7 tenants then read `false` source `system` | `evidence/switch-set-*.json` |
| Ledger OFF (`01a1ca79-5b92-…`) | **0** `FACT_LEDGER` items, **no** `FACT_LEDGER` / `ENCOUNTER_RECAP` run; note in 33 s; coverage `unchecked` / **`ledger_disabled`** | `evidence/t1177-ledger-off-*.json` |
| Console, consultation page (UAT, ledger-off run) | "Review gaps · 1 gap · ledger disabled · The fact ledger is off for this consultation, so the note was not checked.", dark and light themes | browser check |
| Console, workflow studio settings (`uat-gen-consultation` v2, published) | "Fact ledger" section renders: Use the tenant setting (selected) / On / Off, extractor "Built-in fact-ledger extraction", all read-only on a published version; nothing saved | browser check |

To turn the ledger back on platform-wide: `node scripts/fact-ledger-switch.mjs set true` (platform admin), or a
tenant admin sets its own tenant row, or a workflow sets `factLedger.mode = on`.

**Finding (pre-existing), fixed 2026-11-11 (owner: "fix it here"):** with the ledger ON, a consultation whose
only speech is an uploaded audio file reported `ledger_unavailable` though its ledger existed. The composer
skipped attaching a ledger to an encounter with no live segments, and its completeness check counted only
segment encounters. Fix (`note-input-composer.service.ts`): an encounter is "heard" when it has segments OR an
uploaded-audio transcript; its ledger is attached and required like any other. Side effect, intended: a
consultation with a recorded encounter AND an audio-only encounter now needs both ledgers before it reports
coverage as checked (it used to ignore the audio-only one). Test `note-input-composer.attachment-only-coverage.task1177.test.ts`
(RED: `expected null not to be null`, `findEncounterArtifact` never called; GREEN 2/2). Gate ②: `vitest related`
→ 1019 files / 13517 tests passed; `tsc --noEmit` clean; eslint: no new warning. Committed and merged locally, NOT pushed.

**NOT RUN**
- Local Playwright API e2e (`settings`, `workflow-definition`): needs a local gateway + test DB, i.e. the local
  HOPE stack, which the owner has ruled out for e2e (agent-hub `owner-no-local-hope-for-e2e`). The same
  behaviour was proven on the dev cluster above.
- On-demand path (OD-7) on the cluster: needs a consultation that exceeds the model window; proven by unit tests only.

## Change History

| Date | Change |
|---|---|
| 2026-11-11 | Follow-up fix: attachment-only encounters get their ledger attached and checked (coverage no longer `ledger_unavailable` with a ledger present). Merged into `dev-2.3`, not pushed (owner: commit only). |
| 2026-11-11 | Owner: push, test on the ArcaAI UAT tenant, disable the fact ledger for all existing tenants. Pushed `dev-2.3` (coordinated with TASK-1176/1174), pipeline 1662 green, deployed. Cluster proof and console check above. Platform default `consultation.factLedger.enabled = false` (SYSTEM row v1): all 7 dev tenants off. |
| 2026-11-11 | Ticket created from the fact-ledger control review; plan drafted, awaiting approval. |
| 2026-11-11 | Owner: "Commit and merge". Committed `1d55f9295`, merged into `dev-2.3` as `dff7c7ea9` (base had moved by docs-only commits). Post-merge re-run from the primary checkout: applications fact-ledger + note-composition + settings-registry + workflow-definition 180 files / 1656 tests passed, tsc clean; workflow-contract 64 passed; py-workflow-contract 193 passed; harness (3 affected modules) 55 passed; console settings + coverage 30 files / 292 tests passed. Worktree removed, branch deleted. |
| 2026-11-11 | OD-7 decided by the owner: A, build on demand. Implemented in worktree `../hope-v2-task-1177` (branch `task-1177-fact-ledger-control`); gates above; status Review. |
| 2026-11-11 | Plan approved (OD-1…OD-6 as recommended). Phase 2: workflow block placed in `graph.settings`; OD-2 falls back to `tenant` (no department scope in `global-kv`; department behaviour via workflow assignment); OD-7 raised (ledger off vs over-window notes). Code not started. |
