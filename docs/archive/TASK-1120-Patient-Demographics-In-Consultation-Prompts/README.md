# TASK-1120 — Patient age and sex reach consultation prompts

| Field | Value |
|---|---|
| Status | Pending |
| Type | feature |
| Tier | Major. Risk flags: PHI (protected health information) enters a prompt; a context-schema contract gains a marker. No database migration |
| Priority | P2. Notes lack age and sex, and open with "Patient Details: Not discussed", but no critical error in the review traces to this |
| Repos | hope-v2 `dev-2.3`. ALaaSv3.0 `design/web-ui-shadcn-redesign` only for a schema version check, no code expected |
| Source | TASK-1118 findings F-06, F-25 (demographics part) |
| Related | TASK-1104 (`patientDisplay` marker, archived per git log), TASK-951 (client context at open, per code comments), TASK-799 commit `20355d490` (PHI boundary), TASK-1035 (egress contract, per `llm_egress.py`). In this batch: TASK-1119, TASK-1122 (eval), TASK-1129 (reference set) |
| Depends on | None |

## Summary
- `safe_age`, `safe_dob` and `safe_gender` are always `Unknown`, because nothing reads them, although the client sends them at open in the `patient` context item.
- We will add a schema marker that names the age and sex fields, read only those fields, and pass them to the prompt surfaces. Name and MRN (hospital record number) are not read at all.
- Expected value: 0 of the 23 critical errors. It removes the "Not discussed" patient line and gives the model two facts the templates ask for.
- Status: plan only. Next step: owner answers OD-1 to OD-3.

## Findings covered
| ID | Sev | Finding text | Evidence |
|---|---|---|---|
| F-06 | Medium (accuracy) | `prompt-assembly.service.ts:~1000`: "Demographics have no source in the v2 data model" — `safe_age` / `safe_dob` / `safe_gender` are always `Unknown` in consultation-path prompts (pre-summary, summary) even when the client sends age/DOB/gender in the open context. Notes then lack age/sex, which most templates' Biodata/Demographics headings need | code read; confirmed in tests (05/06 results) |
| F-25 (demographics part) | Medium (accuracy) | Case-notes open with "Patient Details: Not discussed", although the ALaaS open context carries patient_name, mrn, dob, age and gender (`alaasv3_consultation` v1 `patient` kind). It is the same root cause as F-06 (no demographics source in prompt assembly). (Vitals part is TASK-1119.) | GEN S1 case-note; ORTH S2-E2 case-note |

Correction to the F-06 wording: "most templates' headings need" overstates it. A grep finds "Patient Details", "Biodata" or "Demographic" in 7 of the 24 files in `scripts/data/doc-templates`. Separately, 33 prompt files under `scripts/data/prompts/` mention `safe_age` or `safe_gender`.

**Expected value.** Critical errors removed: 0 of 23 (ASR 10, abstractor 8, prior notes 4, wrong date 1). The review lists demographics under format problems ("no note gives the name"; "age and sex appear only where copied from older notes"). What it does change: fewer placeholder lines, and notes that state age and sex from the record. Evidence that the model uses the values when given: the agent-run path receives them as variables, and `results/summary/SURG-SU-7.json` writes "Age: 34", "Sex: male". The same run type still wrote "Menstrual history" for a 34-year-old man (SU-6, SURG and BREN), so the values alone will not fix template padding.

## Requirement Analysis
- **AC-1.** Given a published schema whose kind carries the demographics marker, and a client that sent age and gender at open, when any consultation prompt surface renders, then `safe_age` and `safe_gender` hold those values.
- **AC-2.** Given the same consultation, then no prompt, plan block, cached plan or log carries the `patient_name`, `mrn` or `dob` values from that kind. A declared `dobField` is read only to derive age in code, and its value is never returned by the reader. Test with sentinel values, asserted across the whole composed payload.
- **AC-3.** Given no marker, no item, an unreadable item or a blank value, then each variable is `Unknown`, as today, and generation still succeeds (the reader never throws).
- **AC-4.** Given a note template with a patient details heading, when the final note path composes, then the Today block has one metadata line stating age and sex, and how to use it. The model is told to omit the field if unknown, not to write "Not discussed".
- **AC-5.** Given a tenant's schema with no marker, then nothing is read from SYSTEM or another tenant (content rule, see below).
- **AC-6.** A marker on a field that is not a declared string, a second marker in a definition, or a marker field equal to the kind's `patientDisplay` field, is a definition problem at publish. Without this, `ageField` could point at `patient_name`.
- **AC-6a (value shape).** At read time, age must be a number in 0 to 130 with an optional unit ("58", "58 years", "8 months"), sex must be one of the schema's values (`male`, `female`, `other`, `unknown`), and DOB must be a valid `YYYY-MM-DD` not in the future. Anything else is `Unknown`, and the value is not logged. So a name or `MRN-GEN-0001` in the wrong field does not reach a prompt.
- **AC-7.** Adding the marker is classified ADDITIVE by the definition diff, and `payloadSchemaFromDefinition` is byte-identical with and without it.
- **AC-8 (counterfactual).** Given the same transcript with sex or age changed, 3 runs each, then the difference in fact recall between the pair is no larger than the difference between repeat runs of the same input (TASK-1122 AC-5; TASK-1118's noise guide is about 0.05 recall). A model is not repeatable enough to require identical facts. Hard check: no sex-specific finding is stated that was not discussed. A placeholder heading ("Menstrual history: Not discussed") is template padding, out of scope.
- **AC-9 (measured, proposed, OD-3).** On the frozen set of TASK-1122: 100% of notes whose template has a patient details heading state age and sex correctly; 0 notes state them wrongly; 0 sentinel leaks of name or MRN through this route.

**Out of scope.** Removing names already spoken in transcripts (GEN has "Mr. Mohanan" in 3 of 3 new-visit transcripts) or written in old notes: the model already sees those. Sex-specific template padding. Vitals provenance (TASK-1119).

**Assumptions.** ALaaS keeps sending `age` as a string such as "58 years", per `scripts/build-schema.mjs:34`. `gender` is the enum in that schema (`male`, `female`, `other`, `unknown`).

**Open questions.**
- **OD-1 (owner). Marker or fixed kind key?** Recommended: a marker, `patientDemographics: { ageField?, sexField?, dobField? }`, on the same grammar as `patientDisplay`. A fixed key `patient` would be wrong: the ArcaAI seed schema has no such kind, and it keeps `patient_name` on `encounter` (`07g-arcaai-two-schemas.ts:229`). If the owner wants a fixed key instead, it works for UAT only.
- **OD-2 (owner). DOB.** Recommended: never send DOB to the model. If `age` is absent and `dob` is present, code derives age in years at the consultation date and sends only that. `dobField` exists only for this derivation. `safe_dob` stays `Unknown`. A template that reads `{{safe_dob}}` would then say Unknown, so list those templates and remove the line in a content update. If the owner wants DOB sent to the model, that is one line in the reader plus AC-2's test; the identifier risk is the owner's call.
- **OD-3 (owner). AC-9 numbers.** Recommended as written.
- **OD-4 (owner). Name and hospital number in the note.** The review counts missing names as a problem, while the rule for this ticket is that name and MRN must not reach the model. Recommended: code writes the identity header after the model, the same way the Recorded Facts block is appended (`recorded-facts.ts`, `withRecordedFacts`), in a follow-up. Note the existing conflict: `encounterMetadataLines` already sends a hospital or visit number to the model (`note-input-composer.service.ts:995-1001`, from `consultation.metadata.patientRegNo`, `note-inputs.ts:56`). If `patientRegNo` is an MRN at a real client, that breaks the same rule. Owner to decide whether to stop it. I did not change the plan for it here. Unverified: what ALaaS sends as `patientRegNo`.
- **OD-5 (owner). Reference set.** Recommended: add the marker and fields to the SYSTEM reference schemas, so new tenants get it by cloning; existing tenants publish a new version or use `POST /admin/tenants/:id/reference-set/sync`. If refused: only tenants who edit their schema get it.

## Current State Evaluation
**Where it is lost.**
- `prompt-assembly.service.ts:996-1008` calls `buildPreSummaryVariables` with vitals, previous visits and test results, and no demographics. The comment at `:1002-1003` states the reason: "Demographics have no source in the v2 data model".
- `pre-summary-variables.ts:129-131` falls to `Unknown`. Other callers do the same: `live-documentation.service.ts:6326` and `:11094`, `chain-summary.service.ts:689`. `live-documentation.service.ts:6285-6286` repeats the reason.
- The final note path does not use those variables for its Today block. `encounterMetadataLines` (`note-input-composer.service.ts:988-1014`) carries only the hospital number and preparer, and `NoteIdentity` (`:196`) has no age or sex.

**Where the data lives.** The comment is out of date. The patient has no local demographic store, but since TASK-951 a client's context kinds are validated and stored as PRE context items.
- `scripts/build-schema.mjs:26-39` declares the UAT `patient` kind: `phiClass: 'PHI'`, `STRUCTURED`, `ONE`, `lifecycle: 'PRE'`, fields `patient_name`, `mrn`, `age`, `dob`, `gender`, with `patientDisplay: { field: 'patient_name' }`. Published as `alaasv3_consultation` v1 (`results/04-schema-publish.json`).
- `context/client-clinical-context.ts:41-51` reads the vitals, encounter, case-note and investigation kinds by fixed key, with `findLatestByKindKey` and one decrypt path (`contextItemDecryptor`, `:358`). It holds no patient reader. It has a precedent for adding a kind with its own method: `readTestResults`, kept apart so `read()` stays pinned (`:47-50`).
- `consultation-note.notifier.ts:174-184` shows the exact pattern to copy: schema binding, then newest item of that kind, then `payload[field]`.

**Recommended source.** The `patient` context item, addressed through a new schema marker. The marker names fields, so a reader can only touch those fields. Publish rejects the display field, and read-time shape checks reject a value that is not an age, a sex or a date (AC-6, AC-6a). That is the PHI control. It is not absolute: a tenant could mark a free-text field whose value happens to look like an age, and a short numeric MRN could pass as an age if mapped to `ageField`. Those are authoring errors in the tenant's own schema.

**Tenant schema, and the configuration rules.** `ConsultationContextSchema` is content under `00-project-context.md`: cloned, then tenant-owned, never read from SYSTEM at runtime. So a tenant declares the marker in its own schema, absence means `Unknown`, and there is no cascade to add (AC-5). `context-schema-definition.ts:61` and `:177` show how a marker is added: `SINGLETON_KIND_ROLES`, the allowed-keys list at `:125-131`, and bindings at `:1166-1168`. The seed has a parallel copy at `07g-arcaai-two-schemas.ts:493`. A code comment says definition diffs treat adding a marker as ADDITIVE, because it names fields a client already sends (`context-schema-definition.ts:72-73`). Not a hardcoded value and not an env var: both field names are tenant content.

**PHI boundary.**
- Item at rest: PHI class, Vault-Transit ciphertext (`client-clinical-context.ts:24-28`).
- Local model: `apps/text/src/text/services/egress.py:19-20`: the payload is untouched and detection is counted. That is the current only-loaded-model case.
- Cloud model: `egress.py:16-19` pseudonymises the caller's `known_phi` plus detected spans. `llm_egress.py:58-59` lists identity keys such as `mrn`. Age and sex are not in that list. Unverified: whether GLiNER2 spans tag "58 years" or "male", and so tokenise them on cloud. Test before any cloud model (TASK-1122 OD-1).
- Guardrail: commit `20355d490` found that it redacts nothing in screened text and that its outbound screen stays on the local nlp peer. It pinned that with tests. So age and sex reach no new outside party through guardrail. The inferential judge is the direct-call exception: `guards/phi/egress.py:85-125` redacts for a cloud judge and is identity on local.
- Guardrail policy has a quasi-identifier allowance (`screening.py:1893-1896`). Unverified: whether age and sex in a governed or data block raise a new `warn` notice on a note. Check in the test below; a new notice would hold notes for review.

**What existing tickets did.** No ticket covers demographics; RELATED.md lists only commit `5c595fd1c`. TASK-1104 added the marker pattern for the display name, and states the value never reaches a title, sys-event or stream frame. That is a notification rule; it does not cover prompts.

## Best Practice
| Source | What it says | What it changes here |
|---|---|---|
| arXiv 2403.04858 (https://arxiv.org/abs/2403.04858) | With and without demographic context, group alignment differs; "young adult female users are favored" in context-dependent health questions. Preprint on the page. Not a claim that models default to a majority | Supports passing real values rather than leaving the model without them, and testing AC-8 |

Research is weak here. Engineering judgement, not published practice: structured fields from the record, never inferred from the transcript; omit when unknown; counterfactual check (AC-8); demographics must not license undiscussed content. The source the digest had for a counterfactual audit was not opened in verification and is not cited.

## Implementation Plan
**Test list.** RED first.
| AC | Test file |
|---|---|
| AC-1, AC-3 | `packages/applications/src/services/consultation/context/__tests__/client-clinical-context.demographics.task1120.test.ts`; `prompt/__tests__/prompt-assembly.demographics.task1120.test.ts` |
| AC-2 | `note-composition/__tests__/note-input-composer.demographics-phi.task1120.test.ts`, sentinel name, MRN and DOB, asserted on the full plan JSON |
| AC-4 | same composer test file; harness `apps/harness/src/harness/tests/unit/note_plan/test_demographics_task1120.py` for the plan block round trip |
| AC-5 | reader test with a SYSTEM item present and no tenant marker |
| AC-6, AC-7 | `consultation-context-schema/__tests__/context-schema-definition.patient-demographics.task1120.test.ts` |
| AC-6a | the `client-clinical-context.demographics` test above: a name, an MRN, a future date, and age 200 all give `Unknown` |
| AC-8, AC-9 | TASK-1122 eval, counterfactual pairs of 2 departments per sex (live model) |

**Test-impact map** (grep of `buildPreSummaryVariables`, `safe_gender`, `patientDisplay`, `SINGLETON_KIND_ROLES`).
- Should still pass unchanged, since values default to `Unknown`: `prompt/__tests__/pre-summary-variables.test.ts`, `pre-summary-variables.client-context.task951.test.ts`, `prompt-assembly.pre-summary-variables.test.ts`, `prompt-assembly.client-context.task982.test.ts`, `prompt-assembly.template-grammar.task890.test.ts`, `prompt-assembly.dna-redaction-rules.task1034.test.ts`, `live-documentation/__tests__/live-documentation.handoff-clinical-context.task946.test.ts`, `packages/database/src/__tests__/pre-summary-placeholder-guard.test.ts`, `system-dept-free-pre-summary-default-checksum.test.ts`.
- May change: `context-schema-definition.patient-display.task1104.test.ts`, `context-schema-definition.user-identity-name.task1115.test.ts` (key lists), `packages/vox-node/src/types/__tests__/patient-display.task1104.test.ts` and the `vox-node` `consultation-context-schema.ts` type, `seed/__tests__/task-951-arcaai-two-schemas.test.ts` if OD-5 is yes.

**File order.**
1. Domain: no change. Database: seed only, per OD-5; no migration.
2. `consultation-context-schema/context-schema-definition.ts`: the marker, role list, binding, doc table. Seed parallel in `07g-arcaai-two-schemas.ts` if OD-5.
3. `context/client-clinical-context.ts`: `readDemographics(consultationId)`, resolved through the binding, validates value shape, derives age from DOB when age is absent, returns only `{ age, sex }`, never throws.
4. `prompt/prompt-assembly.service.ts`, `live-documentation.service.ts` (`:6326`, `:11094`), `chain-summary.service.ts`, `harness-internal.service.ts` params (`:2131` reader): pass age and gender to the builder. Correct the two out-of-date comments.
5. `note-composition/note-input-composer.service.ts` and `harness/note-inputs.ts`: extend `NoteIdentity`, add a line in `encounterMetadataLines`. The plan digest already includes identity (`:1390`).
6. `packages/vox-node` type for the marker. Then the five generated-artifact checks if any changes (`05-nestjs-api.md`).
7. UAT: publish `alaasv3_consultation` v2 with the marker (`scripts/build-schema.mjs`, `04-publish-schema.mjs`), and pin ALaaS codegen if needed (no drift expected, since no payload changes).

**Stage ③ gates.** `pnpm turbo run build lint typecheck test --filter=...[base]`; `pnpm harness:test` for the plan round trip. No `workflows.py` change, so no replay gate. Schema publish is covered by the existing definition tests.

**Rollback.** Publish the previous schema version: values fall back to `Unknown`. Code is inert with no marker.

**Parallel lanes.** Owns: `context-schema-definition.ts`, `client-clinical-context.ts` (new method), `prompt-assembly.service.ts` (the builder call), `encounterMetadataLines`. Conflict: TASK-1119 edits `note-input-composer.service.ts` in other functions. Merge order does not matter, but rebase. TASK-1129 may touch reference schemas: coordinate OD-5.

**Model tier.** Inventory: `haiku`. Code: `sonnet`. PHI review of the final diff: `opus`, security lens.

**Re-verify on the cluster.** `E2E/scripts/07-consultation-path.mjs` for GEN and ORTH, then `13-alaas-ui-e2e.mjs`: check notes with a patient details heading, and grep stored prompts in the Prompt Inspector for the sentinel-free condition. Uses the loaded model; no model load.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
