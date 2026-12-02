# TASK-1129 — Reference-set consultation workflows: dangling schema id, the `api` trigger, and `n_presummary`

| Field | Value |
|---|---|
| Status | Pending |
| Type | bugfix + decision |
| Tier | Major. Risk flags: public API (a run start becomes 404 on these slugs), seed content for every new tenant. Tenancy reviewed: no defect found, see F-10 |
| Priority | P2. New tenants get a consultation workflow they cannot publish; workaround exists (re-point by hand) |
| Repos | hope-v2 dev-2.3. ALaaSv3.0 only as a consumer note (F-40 in TASK-1135) |
| Source | TASK-1118 findings F-10, F-20 (and its correction), F-44 (residual) |
| Related | TASK-930 D-5 (read from test header: a reference-set clone must land PUBLISHED; this ticket finds the case its test mocks away). TASK-1102 (Completed; added reference-set kinds, no overlap with the schema id). TASK-1036 (commit 3edd34a4f; no README in docs/implementation, not read). TASK-1006 (read from seed comment: added `n_transcript`). TASK-1135 (F-40 depends on OD-3) |
| Depends on | None. TASK-1135's F-40 outcome follows OD-3 here |

## Summary
F-10 is **not a tenancy defect**: nothing reads the SYSTEM schema at runtime, and publish refuses the id. It is a provisioning defect: the runtime clone copies the graph verbatim, publish fails, the failure is counted as a skip, and re-sync never repairs it. Fix: re-target the schema on clone. F-20: recommend dropping `api` from these triggers. F-44 residual is an owner decision; recommendation is to remove `n_presummary` from SYSTEM and the ArcaAI seed. Next: owner answers OD-1 to OD-3.

## Findings covered
| ID | Sev | Finding | Evidence |
|---|---|---|---|
| F-10 | Info | Workflows / reference set. The cloned `general-medicine-consultation` workflow arrives in the new tenant as DRAFT and points its trigger at a SYSTEM schema id (`79000000-…0002-…001`), not the tenant's cloned `consultation_note_context` — unusable until re-pointed and published | results/08-cloned-gm-workflow.json |
| F-20 | Medium (design) | Consultation workflows on the `api` trigger. The department workflows (and the ArcaAI reference graph they follow) declare trigger kinds `consultation` AND `api` and carry an `n_transcript` data node for text runs, but an API run with a transcript FAILS at once: `n_scribe` (onError `fail`) gets no audio ("no audio artifact reference arrived on the `audio` port"), and `n_presummary` degrades because `trigger.context.visit_type` etc. are computed only on consultation-governed runs. Run payload kinds must sit at the root of `input` (`'encounter' is a required property` otherwise). Owner decision: either drop `api` from these triggers or make the scribe degrade when a transcript is supplied | results/workflows/NEPH-new-visit-wf-*.json |
| F-20 (corrected 2026-11-02) | — | I wrongly reported that no workflow had completed. Live consultations ARE governed by the department workflow (`governingEngine.engine = tenant-workflow`): 14 runs across all 11 departments reached COMPLETED with 0 failed nodes (`results/14-workflow-runs.json`). The API-trigger failure below still stands. On the durable record, scribe, NER, pre-summary and summary show SKIPPED `realtime_lane` because they run live. | results/14-workflow-runs.json |
| F-44 (residual of the resolved finding) | Medium (decision) | Owner chose to remove `n_presummary`. All 11 UAT department workflows are at v2 without it (`scripts/08c-remove-recording-start-presummary.mjs`; `--rollback` reactivates v1). Other tenants and the SYSTEM reference set are unchanged. Verified: 17 live encounters with 0 pre-summary frames, 14 consultations with no stored PRE_SUMMARY, 14 workflow runs COMPLETED with 0 failed nodes. Hand review: critical errors 31 to 23, recall 0.42 to 0.45, score 1.29 to 1.41. Six earlier critical errors traced word for word to pre-summary text, and no new critical error traced to its absence. One run per note, so most other differences could be variation. DIET got worse (recall 0.45 to 0.35, critical 0 to 2). | findings.md F-44 (resolved row); results/08c-remove-presummary-*.json |

**Evidence checks.** F-10: file confirms `status: DRAFT`, `isActive: false`, `sourceTemplateSlug` set, trigger `contextSchemaId` `79000000-0000-0000-0002-000000000001`, and a `validationReport` with `CONTEXT_SCHEMA_NOT_FOUND`, severity ERROR. F-20: confirmed in `NEPH-new-visit-wf-1793564463153.json` (`n_scribe` FAILED, `n_presummary` DEGRADED) and `…1793564405454.json` (trigger FAILED on `'encounter'`). The correction's "14 runs" matches the 14 rows that got a decision in `14-workflow-runs.json`; that file has 17 rows in all.

**F-10 finding's severity**: logged as Info. Given the clone is meant to land PUBLISHED, I propose Medium. Owner may keep Info.

## Requirement Analysis
- **AC-1** Given a SYSTEM workflow whose trigger names a SYSTEM context schema, when it is cloned for a tenant holding a clone of that schema (same slug), then the tenant's graph names the tenant's schema id, and no SYSTEM schema id remains anywhere in `graph` or `compiledConfig`.
- **AC-2** Given a new tenant provisioned at runtime, when the reference set syncs, then every cloned consultation workflow is PUBLISHED and active with a compiled config against the tenant's schema pin (TASK-930 D-5), proved against a real `resolveReference`, not a mock.
- **AC-3** Given a clone whose publish fails, when the sync reports, then the outcome counts as `failed` with the validation code in the warning, not as `skipped`.
- **AC-4** Given a tenant already holding the stuck DRAFT v1 (provenance set, never published), when `reference-set/sync` runs, then the row is repaired and published. A row the tenant has edited or published is left alone (missing-only stays true).
- **AC-5** Given a SYSTEM id on a tenant graph, when publish runs, then it still answers `CONTEXT_SCHEMA_NOT_FOUND` (pinned; tenant boundary unchanged).
- **AC-6** (OD-2 = drop `api`) Given the SYSTEM and ArcaAI consultation graphs, then `kinds` is `['consultation']`; a `POST /workflows/:slug/runs` answers 404 per `workflow-exposure.service.ts:354-361`; consultation-bound dispatch, `GET …/runs/:id` and `…/reviews/:node/decide` still work, including the sign-off release.
- **AC-7** (OD-2 = drop `api`) Given `platform-default-summarization` (`kinds: ['api']`), then a transcript run reaches COMPLETED: it is documented as the text-run path.
- **AC-8** (OD-3 = remove) Given the SYSTEM and ArcaAI seed graphs, then no `n_presummary` node exists, and a live consultation on them emits 0 pre-summary frames. The `case-notes-pre-summary` agent stays, because the button uses it.

**Out of scope**: rewriting content a tenant already owns; editing UAT workflows (`scripts/08-workflows.mjs` is TASK-1118's); the scribe's own quality; the ALaaS lookup (TASK-1135).

**Assumptions**: tenant schema clones share the SYSTEM slug (`copyContextSchemas` at `tenant-reference-set.service.ts:288-312` calls `cloneFromSystem(source.slug, tenantId)`). `REFERENCE_SET_KINDS` copies schemas before workflows (`ITenantReferenceSetService.ts:54-63`), and the selection keeps that order (`tenant-reference-set.service.ts:237-240`).

**Open questions**
- **OD-1 (owner)**: F-10 severity and repair scope. **Recommend** Medium, and repair on re-sync (AC-4). If the owner prefers no repair: drop AC-4; affected tenants re-point by hand.
- **OD-2 (owner)**: F-20: drop `api`, or make the scribe degrade when a transcript is supplied? **Recommend drop `api`.**
  | | Drop `api` | Scribe degrades |
  |---|---|---|
  | Change | Seed data, regen, one test family | Conditional `onError` semantics, `trigger.context` for non-consultation runs, finalize and review on a run with no consultation |
  | Risk flags | Public API (404) | Plus workflow vocabulary; replay-compat tests |
  | Why | `platform-default-summarization` already is the text path (`seed/28-workflow-library.ts:325`, `kinds: ['api']`). `core.agent` turning `no_audio` into DEGRADED is then failed by `onError: fail` (`nodes/core.py:3082`; `workflow.py:207`), and persistence needs a `consultation_id` (`nodes/core.py:1311`). A text run would still have to fix each of these | Keeps one graph for both. But a degraded scribe hides a real capture failure on live runs unless the rule can tell them apart |
  If the owner picks "degrade": AC-6 and AC-7 are replaced by a harness change with its own ACs, and this ticket grows by a lane. Also unverified: whether any client starts these graphs on the API plane today; the seed header (`28-workflow-library.ts:6-10`) and the cloned description ("exposed on the API plane") say it was intended. The Phase 2 grep should check `vox-codegen` output and Workflow Studio's sandbox entry.
- **OD-3 (owner)**: F-44 residual. Should `n_presummary` leave the SYSTEM reference set and the ArcaAI seed too? Options: (a) remove from both; (b) keep, leaving each tenant to decide; (c) wait for the TASK-1122 eval set. **Recommend (a)**: the owner's 2026-11-02 decision makes the button the only source of a pre-summary and says its result never reaches the note, and a new tenant would otherwise regress to the behaviour UAT removed. Limit of the evidence: one run per note, and DIET got worse. Whichever is chosen, existing tenants are not changed: content is tenant-owned and re-sync is missing-only (`tenant-reference-set.service.ts:665`, `00-project-context.md`). Removal for them is a per-tenant publish (as `08c`), each needing owner approval. If (b): AC-8 is dropped and TASK-1135's F-40 keeps meaning for those tenants. If (c): AC-8 waits on TASK-1122.

## Current State Evaluation
**F-10: is SYSTEM content read at runtime? No.**
- Clone reads SYSTEM once, at provisioning, which the owner rule allows (`findCloneSource`, `workflow-definition.service.ts:742-745`; `findSystemTemplates`, `:854`).
- Publish resolves the reference only inside the tenant: `entity.tenantId !== tenantId` answers `CONTEXT_SCHEMA_NOT_FOUND` even for SYSTEM ("CLONED into a tenant… never shared", `consultation-context-schema.service.ts:503-510`). Called at `workflow-definition.service.ts:2686`.
- A run reads the schema frozen on the compiled trigger, with no database read (`apps/harness/src/harness/temporal/interpreter/nodes/core.py:369-375`). A DRAFT has no compiled config (evidence: `compiledConfig: null`), and nothing dispatches it.
- What a tenant can see is the SYSTEM row's id in its own graph JSON, a fixed seed value, not content. `SYSTEM_SHARED_READ_MODELS` is not involved. **Conclusion: no breach of the content rule; no tenancy defect.** Cross-tenant e2e was not run; this rests on reading code plus the evidence file.

**F-10: the real defect.**
- `clone` copies `graph: source.graph` verbatim (`workflow-definition.service.ts:785`), and `validatedDraftReport` records the failure (`:758`).
- `cloneFromSystem` then publishes (`:877-878`, "D-5"). Publish fails on the report above. Inferred from the DRAFT evidence; the provisioning warning itself is not in the evidence.
- The reference set treats any 4xx as a deliberate refusal (`tenant-reference-set.service.ts:109-112`, `:627-631`), so it reads as `skipped`.
- A later sync finds `existing > 0` and returns `created: false` (`workflow-definition.service.ts:862-870`), so it never heals.
- The seed copier does not have this bug: it re-targets the schema through `repointTriggerGraph` (`seed/26-tenant-reference-set.ts:560-566`, used at `:617`). The parity contract (`tests/contracts/tenant-reference-set-parity.contract.test.ts`) and the D-5 test did not catch it because `resolveReference` is mocked to `resolved` (`workflow-definition.clone-from-system-publish.task930.test.ts:136-140`).
- `assertNoUnresolvableCatalogBindings` (`:2332`) covers prompts and templates only.
- A comment is now misleading: "landed as a DRAFT" (`tenant-reference-set.service.ts:599`) against D-5. Fix in the same change.
- `platform-default-summarization` names the same schema id (`28-workflow-library.generated.ts:2002`), so it should fail the same way. Unverified on the cluster.

**F-20**: mechanism is as logged. `visit_type` in `trigger.context` comes from the live handoff context (`workflow.py:2131-2170`, read in part). Kinds are enforced only on invoke (`workflow-exposure.service.ts:349-361`). Reads and decide do not check kinds (`resolveOwnedRun`, `:1090-1096`), and the list filter uses the palette boundary (`:236`). So dropping `api` does not strand a gate.

**F-44**: `n_presummary` is authored in the shared builder (`seed/28-workflow-library.ts:184`, edges `:273-280`) and appears in 11 ArcaAI graphs (`29-arcaai-agents-and-workflows.generated.ts`; 33 mentions). `runOnStartNodes` with no such node produced 0 frames on UAT (finding text).

## Best Practice
Research R3 has no item on template cloning or trigger design; the research is silent here. The plan rests on the owner rules in `00-project-context.md` (content is cloned, then tenant-owned), which already decide the F-10 design. No external source is cited.

## Implementation Plan
**Test list**
| AC | Test | File |
|---|---|---|
| AC-1 | unit, real graph, fake schema repo | `packages/applications/src/services/workflow-definition/__tests__/workflow-definition.clone-context-schema.task1129.test.ts` (new) |
| AC-2 | integration, real `resolveReference` | `packages/applications/src/services/tenant/reference-set/integration/reference-set-workflows.task1129.test.ts` (new) |
| AC-3, AC-4 | unit | `tenant/reference-set/__tests__/tenant-reference-set.service.test.ts` (extend) |
| AC-5 | keep, confirm SYSTEM-id case | `consultation-context-schema/__tests__/context-schema-reference.task890.test.ts` |
| AC-6 | seed unit; e2e 404 and decide | `seed/__tests__/task-930-workflow-seeds.test.ts`; `apps/api/tests/e2e/task-1129-consultation-trigger-kinds.spec.ts` (new) |
| AC-7 | e2e (harness needed, else NOT RUN) | same spec |
| AC-8 | seed unit | `seed/__tests__/task-930-workflow-seeds.test.ts:355-383` (invert) |

**Test-impact map**: `workflow-definition.clone-from-system-publish.task930.test.ts` (fixture schema id, expect re-target). `tests/contracts/tenant-reference-set-parity.contract.test.ts`. `seed/__tests__/task-930-reference-set-workflows.test.ts`. `seed/__tests__/task-930-workflow-seeds.test.ts:300-383` (presence of `n_presummary`, edges). `seed/__tests__/arcaai-department-document-templates.task932.test.ts:249` (node list). `tenant-reference-set.hidden-agents.task974.test.ts` (uses `cloneFromSystem`). `apps/api/tests/e2e/task-779-workflow-lifecycle.spec.ts:75`, `task-965-lineage-activate.spec.ts:81`: own graphs with both kinds, unaffected.

**File order**: Seeds (`28-workflow-library.ts`, `29-arcaai-agents-and-workflows.ts`, regen by `pnpm --filter @arcaai/database seed:regen:workflows`) → Services (`workflow-definition.service.ts` re-target inside `clone` when `fromSystemTemplate`; `cloneFromSystem` repair; `tenant-reference-set.service.ts` outcome count, comment) → API docs → `docs/architecture`. No schema migration.

**Stage-③ gates**: `gen:*:check` for seeds, `pnpm test:integration`, `test:e2e` for the new spec, tenant cross-check (`tests/cross-tenant`). Harness replay tests only if OD-2 picks "degrade".

**Rollback**: seed change reaches new tenants only. Re-sync repair (AC-4) writes a new compiled config on a row that was never servable. Removing `n_presummary` from ArcaAI on the dev seed needs a database re-seed, an orchestrator act.

**Parallel lanes**: owns `workflow-definition.service.ts` (clone block), `tenant-reference-set.service.ts`, seeds 28 and 29. Conflict: any ticket regenerating workflow seeds; check TASK-1122, TASK-1132 before merge. TASK-1135 depends only on OD-3's answer.

**Model tier**: lane `sonnet`; re-target and repair rule review `opus`.

**Re-verify**: provision a throwaway tenant, read the workflow as in `results/08-cloned-gm-workflow.json`: expect PUBLISHED, tenant schema id. `E2E/scripts/08b-workflow-api-run.mjs NEPH`: expect 404 on start under OD-2 drop. `14-workflow-runs.mjs` still reads and decides.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
