# TASK-1102 — Tiered personalization: visit-typed document templates and DNA writing style (doctor → department → tenant → default), department workflow sets

**Status:** Completed · **Type:** feature · **Branch:** dev-2.3 · **Source:** ALaaS coverage gap G-03 (2026-10-26) · **Stories:** US-31 (AC1–AC8), US-32-AC5 · **Implements:** [BUG-032](../BUG-032-Doctor-Dept-Hospital-Template-Fallback/README.md) Option A

## Summary
**Goal.** One tier resolver chooses both a note's document template and its writing-style profile per consultation. **Template order:** explicit choice (sticky) → doctor (this department, then general) → department row → department workflow's template → tenant row → tenant workflow's template → tenant `isDefault` → built-in SOAP. **Writing-style order:** doctor → department house style → hospital style → skip. A `resolvedFrom` value is stamped on the note.
**Also:** departments get workflow sets with one default per visit type. The client sends the department at open, falling back to the doctor's default department. A new `DEPARTMENT_ADMIN` role. Personal templates and the cross-tenant style copy come in later waves.
**Status.** Wave 1 has shipped on `dev-2.3`: W0–W3 plus the W4 review and fix wave, merged 2026-10-31, with a security re-review and one finding fixed. Status: Completed (owner confirmed 2026-10-31).
**Next step.** The open follow-ups (§Change History 2026-10-31), wave 2 (doctor-authored templates, AC-19) and wave 3 (cross-tenant style copy, AC-20).

## Requirement Analysis

### Problem (ALaaS PRD, `ALaaSDocs/docs/technical/08-personalization.md` §Template resolution, `rtm.csv` rows US-31/US-32)
| AC | PRD (paraphrased) | Consumer |
|---|---|---|
| US-31-AC1 | Resolve in strict descending specificity: Doctor → Department → Hospital → Universal SOAP | ALaaS server (vox-node, service account), browser SDK |
| US-31-AC2 | The template matches the active visit type (New Visit / Revisit) at the resolved tier | same |
| US-31-AC3 | A doctor's personal template for the visit type overrides department and hospital | same + clinician self-service |
| US-31-AC4/5 | Fall back to the department template, then the hospital template, for that visit type | tenant admin (admin console) |
| US-31-AC6 | Universal SOAP is the fail-safe, independent of visit type | — |
| US-31-AC7 | The modal header shows the source and tier, e.g. "Template: Doctor Level (Dr. Thomas – Revisit)" | ALaaS UI ← HOPE `resolvedFrom` |
| US-31-AC8 | The clinician can override the resolved template from a dropdown | ALaaS UI → `summary/async` |
| US-32-AC5 | Generation binds the New Visit / Revisit template through the hierarchical chain | — |

The visit-type *detection* rule (US-32-AC1/AC2; conflict C-05 / PRD D-12) is **not** in this ticket (gap G-08). This ticket uses the effective visit type HOPE already computes: `DEFAULT_VISIT_TYPE_SERVICE.forConsultation` over the recorded `visitType` open marker and the parent link (`expected-note-template.service.ts:137-140`, `open-markers.ts:102`). ALaaS can send `visitType` at open today.

### Acceptance criteria (HOPE terms; re-cut 2026-10-30 to the ruled design OD-1 to OD-13)

Wave 1 delivers AC-1 to AC-18. Wave 2 delivers doctor-authored templates (AC-19), and wave 3 delivers the cross-tenant style copy (AC-20).

**Templates**
1. **AC-1 Assignment table (OD-4 a, OD-6).** `DocumentTemplateAssignment` is tenant-scoped, soft-deletable and OCC-versioned.
   - Columns: `scope ∈ {TENANT, DEPARTMENT, DOCTOR}`, `scopeId`, `departmentId` (DOCTOR rows only; null = the doctor's general row), `visitTypeKey ∈ {'', new-visit, revisit}`, `documentTemplateSlug`.
   - Uniqueness: one live row per `(tenantId, scope, scopeId, departmentId, visitTypeKey)`, as a partial unique expression index.
   - The slug must name a SERVABLE template of the same tenant at write time, else 400 `DOCUMENT_TEMPLATE_NOT_SERVABLE`.
2. **AC-2 Resolution order (OD-1 D, OD-6, OD-11).** Within each step, the exact `visitTypeKey` is tried before `''`:
   1. explicit choice (AC-7)
   2. DOCTOR + effective department
   3. DOCTOR general
   4. DEPARTMENT row
   5. the workflow's visit-branch template, **if the governing workflow came from the department tier**
   6. TENANT row
   7. the workflow's visit-branch template, **if the workflow came from the tenant tier**
   8. tenant `isDefault`
   9. built-in SOAP (`PLATFORM_FALLBACK`)

   A matched row whose template is no longer servable is skipped with a warn log. The resolver never throws.
3. **AC-3 Zero-row invariance.** With no assignment rows, no explicit choice and the same effective department, every caller resolves byte-identically to today. A regression test pins this. The one deliberate change is the effective department itself (AC-10), and it is tested separately.
4. **AC-4 Provenance.**
   - `resolvedFrom ∈ explicit | doctor | department | tenant | default | none` (OD-10).
   - `resolvedVia ∈ choice | binding | workflow | tenant-default | builtin | profile`.
   - Plus `matchedVisitTypeKey`.
   - These are stamped on `SummaryMeta` for the template **and** for the writing style.
5. **AC-5 One resolver everywhere.** These sites call `DocumentTemplateResolutionService.resolveForConsultation`:
   - the live lane (`live-documentation.service.ts` `ensureTemplateResolved`)
   - `ExpectedNoteTemplateService`, which feeds the composer and conformance
   - edit-capture (`summary.service.ts` `resolveDiffTemplate`)

   The agent invocation plane is unchanged.
6. **AC-6 Conformance.** Conformance is enforced for `resolvedVia ∈ {choice, binding, workflow}`. It stays unenforced for `tenant-default | builtin`, as today.
7. **AC-7 Explicit choice, sticky (OD-5).** `documentTemplateSlug` is accepted on `POST consultations/open` and `POST consultations/:id/summary/async`:
   - string: sets the choice;
   - `null`: clears it;
   - absent: no change.

   Rules:
   - It is stored as the consultation marker `documentTemplateOverride` and used by every later write and conformance.
   - Allowed set: the effective department's bindings, the tenant's bindings, servable catalog templates, the built-in default, and (wave 2) the doctor's own templates. Anything else gets 400 `TEMPLATE_NOT_SELECTABLE`.
   - It is locked while the consultation is approved (409) and unlocked on reopen.
   - `sectionKeys` with a template different from the stamped one gives 409 `TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE`.
   - The legacy `template` field stays accepted and ignored (deprecated).

**Writing style (DNA)**

8. **AC-8 Profiles by owner (OD-8, OD-10).** A profile holds style text plus redaction rules, encrypted as today, and its owner is its tier:
   - **Doctor profiles:** `DnaWritingStyleReport` gains `departmentId?`, where null means the doctor's general profile. Learned reports keep today's pipeline; generate and ingest accept an optional `departmentId`.
   - **House styles:** a new `DnaHouseStyle (scope DEPARTMENT | TENANT, departmentId?)`, authored by admins.
   - **Activity:** each owner has exactly one active profile. For doctor profiles that is `isLatest`; for house styles it is `isActive` with a partial unique index.
   - Wave 1 house styles are authored. Learning them from exemplar notes is out of scope.
9. **AC-9 Style resolution (OD-13).**
   - The gates run first. Style and redaction are separate gates: the tenant gate is a DNA node in the governing workflow, and the doctor gate is the global `dna:styleEnabled`.
   - Then the chain: doctor + effective department → doctor general → department house style → tenant hospital style → none (skip).
   - When redaction is forced (`requireDoctorOptIn: false`) and the doctor has opted out, the same chain supplies **rules only**.
   - It applies to summary and pre-summary, on the async harness path (`harness-internal.service.ts` `resolveEffectiveDnaStyleId` / `resolveDnaRedactionRulesText`) and the sync text-proxy path.
   - A caller-supplied `dnaStyleId` / `dna_writing_style_id` no longer selects the profile (deprecation-register entry).
   - No Python change: the harness keeps reading `trigger.dna_redaction_rules`.

**Department and workflows**

10. **AC-10 Effective department at open (OD-11).**
    - The department comes from the request (`departmentId` or the context-schema department marker). It must be one of the doctor's departments, else 400 `DEPARTMENT_NOT_ASSIGNED`.
    - Absent: the doctor's default department (`UserDepartment.isPrimary`).
    - Memberships but no default: 400 `DEPARTMENT_REQUIRED`.
    - No memberships: none, so the tenant tier applies.
    - The result is written into `Consultation.departmentId`, and the marker `departmentSource` (`request` / `default` / `none`) records its origin (D-W0-2 a′). Every existing reader therefore sees the effective department.
    - `PATCH consultations/:id` may change the department only while the status is `OPEN`: membership is re-checked, the workflow re-chosen and the source re-stamped. Otherwise it gets 409 `DEPARTMENT_FIXED_AT_OPEN`.
    - Removing a default membership while exactly one other remains promotes that one to default.
11. **AC-11 Workflow sets (OD-12, OD-6).**
    - A `WorkflowAssignment` key `(scope, scopeId, paletteKey, selectorKey)` may hold several rows (one per workflow slug), with exactly one `isDefault` per key, enforced by a partial unique index. `''` is a slot of its own.
    - Picker: `GET consultations/workflows?departmentId=` returns the department set plus the tenant set, each with `isDefault` and `tier`. `isTenantDefault` is kept and deprecated.
    - Open with a slug outside both sets: 400 `WORKFLOW_NOT_IN_DEPARTMENT`.
    - No slug: department default (exact, then `''`) → tenant default → platform default.
    - The tier the governing workflow came from is recorded for AC-2.
12. **AC-12 `DEPARTMENT_ADMIN` (OD-3).** A tenant-scoped role whose abilities are limited to the departments the user administers:
    - The ability context gains `departmentIds`, read from `UserRoleAssignment.scopeOverrides.departmentIds` and validated on write against the tenant's live departments (D-W0-1 c). CASL today interpolates `tenantId` only.
    - `invalidateUser` runs on every role-assignment and department-membership change.
    - It may manage that department's template rows, house style, workflow set, and the bindings of doctors in that department.
    - It may read the catalogs.
    - It has no tenant-tier writes.
    - Acting on another department of the same tenant gets 403, decided after the row lookup.

**Surfaces**

13. **AC-13 Routes and permissions (OD-3 table).**
    - `admin/document-template-assignments`: CRUD, plus `resolve` dry-run with `doctorId`, `departmentId`, `visitTypeKey`.
    - `users/me/document-template-assignments`: optional `departmentId`; machine callers name `clinicianUserId`.
    - `admin/dna-writing-styles/house-styles`: CRUD and activate.
    - `admin/workflow-assignments`: several rows per key, plus `PATCH :id/default`.
    - The `admin/users/:id/departments` admin marker.

    Every write uses If-Match (428 / 412). Error posture: 404 cross-tenant, 403 privilege, 400 for a machine caller without `clinicianUserId`. Each imperative check carries an `// AUTH-NOTE:` marker.
14. **AC-14 Read routes.**
    - `GET consultations/:id/document-template`
    - `GET consultations/:id/document-templates/selectable` (the AC-7 allowed set)
    - `GET consultations/:id/writing-style`: `resolvedFrom`, `profileId`, `styleApplied`, `rulesApplied`, and **never text**
    - `GET tenants/me/document-templates`

    All are reachable by JWT, API key and service account, with 404-over-403.
15. **AC-15 Audit.** `ResourceType` gains `DocumentTemplateAssignment` and `DnaHouseStyle` in BOTH `audit.prisma` (plus `ADD VALUE`) and the domain enum. Every mutation broadcasts a sys-event.
16. **AC-16 Reference set and migrations (OD-2, OD-7).**
    - SYSTEM gets TENANT-tier template rows and the `DEPARTMENT_ADMIN` role. Both are copied at provision and reach existing tenants only through sync.
    - Five data migrations, none of which changes behaviour:
      1. workflow rows become `isDefault`;
      2. latest reports become doctor general profiles;
      3. `Department.dnaWritingStylePromptId` is retired (no values to move);
      4. `DEPARTMENT_ADMIN` reaches existing tenants as a definition only;
      5. the default-department guard runs.
    - Nothing reads SYSTEM at runtime.
17. **AC-17 Console.** Skeleton, empty and error states; axe 0 violations; both themes.
    - `/document-templates`: an Assignments tab (tiers × visit types matrix, DetailDrawer, Resolve preview).
    - `/departments`: house style and workflow set with default.
    - `/workflow-studio` assignments: multi-row sets.
    - `/users`: department admin marker.
    - `/account`: my bindings per department.
    - Playground consultation: department selector, template picker, provenance chips.
18. **AC-18 SDKs.**
    - vox-node: `open({ departmentId, documentTemplateSlug })`, `handle.generateSummary({ documentTemplateSlug })`, `handle.documentTemplate()`, `handle.writingStyle()`, `hope.documentTemplates.{listSelectable, preferences.*}`, `hope.consultations.listWorkflows({ departmentId })`, and regenerated `hope.admin.*`.
    - `@arcaai/vox`: matching hooks.
    - Changeset: minor.
19. **AC-19 (wave 2) Doctor-authored templates (OD-4 b).**
    - `DocumentTemplate` gains `ownerUserId?` and `departmentId?`; slugs are owner-scoped (`user:<id>/…`).
    - A doctor starts from a catalog copy; saving publishes, with version history kept.
    - The same section and conformance checks as catalog templates apply.
    - Visible to the owner, read-only to admins, and archived when the doctor leaves the tenant (bindings then fall through).
20. **AC-20 (wave 3) Cross-tenant style copy (OD-9 b′).**
    - Run by a tenant admin of both tenants, or by a platform admin. The doctor must be a member of both tenants.
    - It creates an independent target copy with provenance and is audited in both tenants.
    - Role checks read the tenant-scoped role assignments. A non-administered target, or a doctor outside either tenant, gets 404.

### Out of scope
- Learning department or hospital house styles from exemplar notes (wave 1 house styles are authored).
- Visit-type detection rules (G-08, C-05, D-12), and same-day collation (G-11).
- Visit types beyond the two-key catalogue.
- Pre-summary **document** templates. DNA tiers do apply to pre-summary (AC-9).
- The agent invocation plane's `instruction.documentTemplate`.
- Prompt-template tiers (`PromptResolutionService` keeps its own chain).
- Retiring `DocumentTemplate.isDefault`.
- The trigger mode (TASK-1101). It shares `summary/async`; merge order is in Rollout.

### Owner decisions required
| OD | Question | Options | Recommendation |
|---|---|---|---|
| **OD-1** (BUG-032 Q2, Q5) | Where do assignments sit relative to the workflow node's visit-branch template slug? | **A** Additive: the chain applies only when the graph names no template. Doctor and tenant tiers never beat a seeded graph, so AC3 is unachievable on seeded tenants. **B** Assignments above the graph slug; the graph slug becomes the "workflow default" tier. **C** Doctor above the graph, department and tenant below it. **W** No table: un-reject `PipelinePolicyScope.DOCTOR` in WorkflowAssignment (`workflow-assignment.service.ts:44`) and select a whole workflow per doctor. | **B.** Assignment rows are explicit per-scope admin or clinician intent, and the graph slug is authored once per workflow. AC-3 guarantees no change until a row exists. W forces a cloned graph per note-shape choice. |
| **OD-2** (BUG-032 Q1) | Content or configuration? | **a** Content-family: tenant-owned like `AgentAssignment` / `WorkflowAssignment` (rule 00 lists both under Content); no runtime SYSTEM read; the "system default" tier = the compiled `PLATFORM_FALLBACK` (`document-template.service.ts:49`); SYSTEM rows are a reference set copied at provisioning. **b** Configuration: tenant → SYSTEM cascade at runtime. | **a.** `DocumentTemplate` is content (TASK-891, `tenant-reference-set.service.ts:495-503`). A SYSTEM assignment would name a slug that exists only in SYSTEM, which `resolveForGeneration` cannot see (it reads the request tenant only). A runtime SYSTEM read of content is a bug under OD-M. **RULED 2026-10-30: a.** Bindings, writing-style profiles and department/tenant workflow sets are tenant-owned content. They are copied from SYSTEM at tenant creation and re-synced on request (`POST admin/tenants/:id/reference-set/sync`). The template order's "platform default" is the compiled `PLATFORM_FALLBACK` SOAP shape, and the writing-style order ends in "skip". Nothing reads SYSTEM at runtime; the OD-9 copy-style action writes a copy and creates no live link. Checked 2026-10-30: SYSTEM holds 2 templates and 1 tenant workflow assignment, and Global holds identical copies. |
| **OD-3** (BUG-032 Q3) | Who may set the doctor tier? | **a** Tenant admin only. **b** Admin + the clinician (self) + a machine on behalf of a named clinician (`clinicianUserId`, TASK-933/974 posture). **c** Clinician only. | **b.** ALaaS drives this through its service account. |
| **OD-4** | What does "doctor's personal template" mean? | **a** The doctor binds a template from the tenant catalog. **b** Doctor-authored `USER_PERSONAL` templates, like prompt templates. | **a** now. **b** is a follow-up ticket: it is PHI-adjacent (DNA precedent) and needs authoring UI and ownership rules. |
| **OD-5** | How long does a per-note override persist? | **a** Sticky consultation marker until replaced or cleared (one consultation = one note, many versions). **b** Per request only. | **a.** With **b**, a clinician save after an override re-conforms the note to the chain's template (`conformNoteForConsultation`), which silently rewrites the headings. **RULED 2026-10-30: a.**
- **Lifetime:** the choice is stored on the consultation until it is changed or cleared. It can be set at open, or at generate (`documentTemplateSlug` on `summary/async`; setting it there replaces the stored choice).
- **Allowed set:** the doctor's own templates, the effective department's bindings, the tenant's bindings, catalog templates and the platform default. Anything else gets 400 `TEMPLATE_NOT_SELECTABLE`.
- **Locking:** the choice is locked on approve and unlocked on reopen.
- **Provenance:** the note records `resolvedFrom: explicit`, with the template and version stamped on `SummaryMeta`. Conformance on save (`consultation-feedback.service.ts:492`, `harness-internal.service.ts:2295`) uses the chosen template.
- **Scope:** templates only. Writing style stays tier-driven. |
| **OD-6** | Allow "any visit type" rows (`visitTypeKey ''`)? | yes (exact before any, within a tier) / no | **Yes.** It is the selector `''` precedent (`workflow-assignment.prisma:60-70`). The tier order stays strict, so a doctor `''` row beats a department exact row (PRD AC3: the doctor tier dominates). **RULED 2026-10-30: a.** "Any visit type" rows are allowed and the tier order is strict; within a tier, an exact visit-type row beats an "any" row. The same applies to the OD-12 workflow-set defaults, where "any" is a slot of its own, so the 12 existing ArcaAI rows become "any" defaults. Writing-style profiles have no visit-type axis. |
| **OD-7** (BUG-032 Q8) | Seeding and backfill of TENANT-tier rows | **a** SYSTEM reference rows, copied for new tenants, sync-only for existing tenants. **b** Backfill every tenant. **c** None. | **a.** Under OD-1 B, a backfilled TENANT row would override a tenant's own graph slug. Seeded graphs name the same two templates, so for those tenants the effect is identical. **RULED 2026-10-30: a, plus five migrations that do not change behaviour.**
- **Tenant-tier template rows:** SYSTEM holds them (`consultation_note_new_visit` / `…_revisit`). They are copied to new tenants; existing tenants get them only on sync. Why not backfill (b): under OD-1 D a tenant row sits above the tenant workflow's template, so a backfill would move ArcaAI doctors who run at tenant tier off the General Medicine pair.
- **The five migrations:**
  1. Workflow assignment rows become the "any visit type" default of their department or tenant set (OD-12, OD-6).
  2. Each latest DNA report becomes that doctor's general active profile, with no department (OD-8, OD-10).
  3. `Department.dnaWritingStylePromptId` is retired. No values are set, so there is nothing to move; it is removed after one release.
  4. `DEPARTMENT_ADMIN` joins the SYSTEM reference set: new tenants get it, existing tenants get it on sync or through a definition-only migration, and one example assignment is seeded in ArcaAI.
  5. A default-department guard reports users who have memberships but no default, and auto-promotes the membership when only one exists (OD-11 ii).
- **Rollout note:** seed data does not refresh on deploy, so dev and test environments need `hope-reset` or a reference-set sync to see the new SYSTEM rows. |

Recorded (not ODs): the doctor tier keys on `Consultation.doctorId`, fixed at open. A chained or same-day consultation has its own row (BUG-032 Q7). The visit-type vocabulary is the catalogue keys `new-visit` / `revisit` with hyphens (BUG-032 Q4). A tier with no exact or `''` match falls through; it never borrows the other visit type's template.

### Owner decisions — revision 2026-10-30 (new requirement, issue #32 follow-up)

**Requirement as stated by the owner (paraphrased):**
- A user may own a personalized template, stored as a user setting. It can be set per department the user belongs to, or as one general template for every tenant the user belongs to.
- A department default applies to every user in that department. A tenant default applies to every user in that tenant.
- **DNA writing-style redaction.** When summary or pre-summary generation runs with it enabled, the template is chosen in this order:
  1. the user's template for this tenant or department, else the user's general template;
  2. the department default;
  3. the tenant default;
  4. none, in which case redaction is skipped.
- **Template selection.** The order is user (tenant/department, else general) → department default → tenant default → platform default. A user may also pick explicitly from their own, the department's or the tenant's templates, or the default.
- **Workflows.** A department has several consultation workflows. The client triggers one through the workflow endpoint with a slug. With no slug, the default endpoint triggers the department's single active workflow.

**Current state relevant to the new parts (verified on `dev-2.3`, 2026-10-30):**

| Area | Evidence | Gap |
|---|---|---|
| DNA writing style | A learned per-doctor profile: `DnaWritingStyleReport (tenantId, doctorId)`, style text and redaction rules encrypted (`dna-writing-style.prisma:7,25-35`). The async lane reads the doctor's latest report (`harness-internal.service.ts:2045-2047`, `:3475`, `:3510`), injects it (`prompt-assembly.service.ts:981,1014`), then runs a deterministic redaction pass (`apps/harness/.../nodes/core.py:1583`). Gates are in `config-resolver.service.ts:240,~262`: tenant = the graph declares a DNA node; doctor = the `UserSettings` key `dna:styleEnabled`. | No template is chosen by tier. "Latest report" is the only selection. |
| DNA tiers | `Department.dnaWritingStylePromptId` (`department.prisma:24`) is written by the prompt-config PATCH (`department.service.ts:382`). It is never read at runtime; the only reader is `template-usage.service.ts:48`. There is no tenant-default DNA slot. | Dead department storage. No tenant tier. |
| Per-request choice | `summary/async` accepts `dnaStyleId` and `template` and does not forward them (`consultation.controller.ts:2386-2398`). | No override reaches the harness. |
| User-owned templates | `PromptTemplate.scope` already has `USER_PERSONAL`, `DEPARTMENT_DEFAULT` and `TENANT_DEFAULT`, plus `ownerUserId` and `departmentId` (`prompt-template.prisma:34,111`). `DocumentTemplate` has none of them; it is unique on `(tenantId, slug)`. The console never uses `USER_PERSONAL`. | Document templates have no owner or department axis. |
| User settings | `UserSettings` (`user.prisma:117`) has no `tenantId` and is deliberately unscoped (`tenant-scope.ts:38`), so a row applies to all of the user's tenants. It stores a single value string; there is no relational reference. | A cross-tenant setting cannot point at tenant-owned content (rule 00, content is cloned). |
| Workflows per department | `WorkflowAssignment` is unique on `(tenantId, scope, scopeId, paletteKey, selectorKey)` (`workflow-assignment.prisma:94`). So a department holds one workflow per visit-type selector. `WorkflowDefinition.isActive` (`workflow-definition.prisma:143`) marks the live **version** of one slug, not a department default. | "The one active workflow" has no per-department meaning. |
| Triggers | By slug: `POST /workflows/:slug/runs` (`workflows.controller.ts:128`), `POST /consultations/:id/workflows/:slug/runs` (`consultation-workflow-runs.controller.ts:102`), and `open` with `workflowDefinitionSlug` (`open-consultation.request.ts:105`). With no slug, `open` resolves through the assignment cascade (`consultation-workflow-dispatch.service.ts:193-198`). `summary/async` and `pre-summary/async` take no slug. | — |
| Console + SDKs | Template authoring is admin-only (`nav-config.ts:697,723`). The clinician has only `/account` (`users/me/settings`, `users/me/preferences`) and `/playground/dna-writing-style`, with no template picker. The browser SDK has `useUserSettings` but no template list or select hook; `SummaryGenerationOptions.template` is a free-text prompt name. vox-node has no business-plane template read. The console's "redaction" (`dna-redaction-card.tsx`) means PHI-removal rules. | No clinician selection UI, no SDK surface, terminology clash. |

**Re-opened decisions:**

| OD | Change | Revised options | Recommendation |
|---|---|---|---|
| **OD-1** | The owner's order (user → department → tenant → platform default) omits the graph visit-branch slug and the tenant `isDefault`. | **B** (unchanged): graph slug as the "workflow default" tier below the tenant row. **B′** Drop the graph slug from selection once an assignment chain exists. **C** Graph slug between the department and tenant tiers. | **RULED 2026-10-30: D** (an option added during discussion). The workflow's template counts at the tier of the assignment that chose the workflow. Order: explicit choice → doctor (this department, then general) → department row → department workflow's template → tenant row → tenant workflow's template → tenant `isDefault` → platform SOAP. Each step tries the exact visit type first, then "any". Why: under A the tiers are ignored on seeded tenants, and under B a single tenant row overrides every department's workflow template. All 11 ArcaAI department workflows name their own templates (checked 2026-10-30). Supersedes the earlier B recommendation. |
| **OD-3** | User self-service is now required. | **b** (unchanged) | **RULED 2026-10-30: the permission table below, plus a new `DEPARTMENT_ADMIN` role in this ticket.** |

**OD-3 permission table (ruled 2026-10-30).** ✅ = may do it, 👁 = read-only, ❌ = no. Roles in ArcaAI, checked 2026-10-30: 7 DOCTOR, 1 NURSE, 1 TENANT_ADMIN.

| Action | Doctor (self) | Department admin (own departments) | Tenant admin | Super admin | Service account (named `clinicianUserId`) | API key bound to a doctor | Nurse |
|---|---|---|---|---|---|---|---|
| Doctor binding (template per visit type) | ✅ | ✅ for doctors in their departments | ✅ | ✅ | ✅ | ✅ (bound doctor only) | ❌ |
| Personal template authoring (wave 2) | ✅ | 👁 + archive | 👁 + archive | 👁 | ✅ | ✅ (own only) | ❌ |
| Personal writing-style profile | ✅ | 👁 | ✅ | ✅ | ✅ | ✅ (own only) | ❌ |
| Department rows, department house style, department workflow set | ❌ | ✅ (own departments only) | ✅ | ✅ | ✅ (admin scope) | ❌ | ❌ |
| Tenant rows, hospital style, tenant workflow set | ❌ | ❌ | ✅ | ✅ | ✅ (admin scope) | ❌ | ❌ |
| Choice for this consultation | ✅ (the consultation's doctor) | ❌ | ❌ | ❌ | ✅ (as that doctor) | ✅ (as that doctor) | ❌ |
| Copy a doctor's style to another tenant (later wave) | ❌ (requests it) | ❌ | ✅ only if the same admin holds TENANT_ADMIN in both tenants and the doctor is a member of both | ✅ (the doctor must be a member of both tenants) | ❌ | ❌ | ❌ |

Error posture: another tenant's doctor or department gets 404; a department admin acting on a department they don't administer gets 403 (rows of the same tenant, existence not hidden), resolved after the row lookup per the split-gate ordering rule; a machine caller missing `clinicianUserId` on a doctor-tier action gets 400. The service account is recorded as the actor and the doctor as the owner, as in the TASK-974 posture. The copy-style action is the one deliberate cross-tenant operation:
- It checks the admin's TENANT_ADMIN role in both tenants from the tenant-scoped role assignments (the DNA-ingest read, never the JWT's role list). A platform (super) admin passes this check without holding those roles.
- A target tenant the admin doesn't administer, or a doctor who isn't a member of both tenants, gets 404, failing closed.
- It is audited in both tenants: the source records a read, the target records the create.
- The copied profile carries provenance (source tenant, source profile id) and then evolves on its own.

**`DEPARTMENT_ADMIN` role (new, in scope).**
- A tenant-scoped role whose rules are limited to the departments the user administers.
- CASL today interpolates only `${context.tenantId}` (`seed/01-policy.ts:137-165`), so the ability context needs a new `departmentIds` value. The likely source is `UserDepartment` rows with a new admin marker (or a role-assignment `departmentId`); the wave W0 scout decides which.
- Abilities, each limited to the user's departments:
  - `manage` on `DocumentTemplateAssignment`, `WorkflowAssignment` and department-owned writing-style profiles;
  - `read` on `DocumentTemplate`, `WorkflowDefinition` and `Department`.
- No tenant-tier writes, and no authoring of catalog templates or workflows.
- Seed one example in ArcaAI.
- Add the role to the route-manifest authz matrix and add depth e2e specs, including one where a department admin targets another department and gets 403.
| **OD-4** | "User-owned template" is now in scope. Previously **a**, with **b** deferred. | **a** Bind a template from the tenant catalog. **b** User-authored templates: add `ownerUserId` and `departmentId` to `DocumentTemplate` (mirroring `PromptTemplate`), with uniqueness widened past `(tenantId, slug)`. **a+b** Both: the binding row may name a catalog or user-owned template. | **RULED 2026-10-30: a+b.** Wave 1: binding from the tenant catalog (the assignment row may name a catalog template). Wave 2: doctor-authored personal templates, started from a catalog copy, with owner-scoped slugs (`user:<id>/…`), save-as-publish over kept version history, the same section and conformance checks as catalog templates, and archiving when the doctor leaves the tenant (bindings then fall through). Personal templates are visible to their owner, and read-only to admins. A document template is structure, not learned PHI, so it carries a lower risk than a DNA profile. |

**New decisions:**

| OD | Question | Options | Recommendation |
|---|---|---|---|
| **OD-8** | What is the DNA "writing-style template"? | **a** A `DNA_ANALYSIS` `PromptTemplate` (instructions for building the style). **b** A chosen `DnaWritingStyleReport` profile instead of the latest. **c** A redaction-rule set. | **RULED 2026-10-30: b.** A writing-style template is a profile holding the style text and its redaction rules, chosen per tier. A doctor's learned report counts as their own template. Department and tenant profiles are new (authored or learned from exemplar notes). Option c (a rules-only tier chain) stays a possible later layer. |
| **OD-9** | "One general template for all tenants the user belongs to." | **a** A new global user-owned table holding template content, added to the deliberately unscoped `User*` set. Needs an owner exception to rule 00 (content is cloned, never shared). **b** Narrow it to "all my departments in this tenant": a `DOCTOR` row with no department, stored per tenant. **c** A `UserSettings` value holding content, with no referential integrity. | **RULED 2026-10-30: b′.** Templates are per tenant. A doctor's "general" template is their profile with no department set, used in every department of that tenant where they have no department-specific one. An explicit, audited "copy style to another tenant" action creates an independent copy owned by the target tenant; it can ship in a later wave. Nothing links tenants at runtime. **Amended by the owner, 2026-10-30:** the copy is **handled by an admin**, at the doctor's request: either a tenant admin who holds TENANT_ADMIN in both the source and the target tenant, or a platform (super) admin (sub-point ruled 2026-10-30). The doctor must be a member of both tenants, and cannot run the copy themselves. |
| **OD-10** | One mechanism for document templates and DNA style, or two? | **a** Extend `DocumentTemplateAssignment` with `kind` (`DOCUMENT_TEMPLATE` \| `DNA_STYLE`), giving one resolver, one `resolvedFrom` and one route set. **b** Revive `Department.dnaWritingStylePromptId`, add a tenant column, and add a user setting. | **RULED 2026-10-30: c** (an option added during discussion): one shared tier resolver and one `resolvedFrom` vocabulary (`doctor` / `department` / `tenant` / `default` / `none`). Document templates are chosen through `DocumentTemplateAssignment`, because a template is a catalog item that many scopes reuse. A writing-style profile carries its own owner (doctor ± department, department, or tenant), so ownership is the tier and needs no binding row. Each owner scope has exactly one active profile. `Department.dnaWritingStylePromptId` is retired after one release (deprecation-register entry). |
| **OD-11** | A department tier keyed on the user. Does a user in several departments use the consultation's `departmentId`? | **a** The consultation's department, fixed at open. **b** The user's primary department. | **RULED 2026-10-30: c, as amended by the owner the same day.** A doctor may belong to and work across several departments (clinical, academic or administrative settings), so **the client controls the department at consultation start**. The department indicator is `departmentId` on `POST consultations/open`, or the context schema's marked department field (both exist today: `open-consultation.request.ts:59`, `:230`). If the client sends none, the doctor's **default department** (`UserDepartment.isPrimary`; at most one per user is already enforced by `user-department.service.ts:141-143`) is used. The resulting effective department is fixed at open, stored on the consultation, and drives workflow dispatch (OD-12), template and writing style alike. A doctor with no department membership runs at tenant tier. Behaviour change for rollout: an open without a department, by a doctor who has a default department, now runs that department's workflow instead of the tenant workflow. Checked 2026-10-30: 2 of the 5 ArcaAI consultations had no department; all 9 ArcaAI memberships are primary (one department per user). **Sub-points ruled 2026-10-30:**
- **(i) Membership.** A sent department must be one of the doctor's departments, otherwise **400 `DEPARTMENT_NOT_ASSIGNED`**. It is 400, not 404, because the department exists in the same tenant. This applies to `departmentId` and to the context-schema department marker alike, and to every credential class. Today's open checks only tenant scope (`consultation.service.ts:335-336`).
- **(ii) No default.** An open with no department, by a doctor who has memberships but no default, gets **400 `DEPARTMENT_REQUIRED`** and never falls back silently. In addition, when a default membership is removed and exactly one membership remains, that one is promoted to default automatically (`user-department.service.ts`). |
| **OD-12** | "The only active workflow" per department. | **a** Keep today's assignment cascade as the default (`open` without a slug). Several workflows per department are selectable by slug through the existing `GET /consultations/workflows`. **b** Add a department default flag over several assigned workflows, with exactly-one enforced. That changes the `WorkflowAssignment` uniqueness. | **RULED 2026-10-30: b.** Departments and the tenant each hold a workflow set, with exactly one default per (scope, visit type). The picker (`GET /consultations/workflows`, tenant-wide today) shows the effective department's set (OD-11) plus the tenant set, and marks the default. With no slug: department default → tenant default → platform default. A slug outside both sets gets **400 `WORKFLOW_NOT_IN_DEPARTMENT`**. Existing assignment rows migrate to defaults, so nothing changes until a second workflow is added. A workflow chosen from a department set counts at department tier for OD-1 D. This changes the `WorkflowAssignment` uniqueness rule (`workflow-assignment.prisma:94`). It touches TASK-891's surface, so it may land as its own wave. Note: `WorkflowDefinition.isActive` means "live version of one slug" (all 13 ArcaAI workflows are active), not a department default. |
| **OD-13** | Do the existing DNA gates still beat every tier? (Tenant = the graph declares a DNA node; doctor = `dna:styleEnabled`.) | yes / no | **RULED 2026-10-30: yes.** The switches decide whether style or redaction runs; the tiers decide which profile supplies the text. Style and redaction stay separate gates. When the workflow forces redaction (`requireDoctorOptIn: false`) and the doctor has opted out, only the resolved profile's redaction rules apply, not its style text. A workflow with no DNA step gets no DNA, even when a house style exists. The doctor opt-out (`UserSettings` `dna:styleEnabled`, which has no tenant column) stays global across tenants. (12 of the 13 active ArcaAI workflows declare a DNA step, and no doctor had opted out, checked 2026-10-30.) |

Scope note: OD-8, OD-10 and OD-13 extend this ticket past document templates. If the owner prefers, the DNA half can split into its own ticket that reuses the W1 table. Then only OD-10 **a** (`kind` column) lands here.

## Current State Evaluation (verified on `dev-2.3`, 2026-10-26)
| Area | Evidence | Gap |
|---|---|---|
| Template model | `DocumentTemplate` tenant-only. Unique `(tenantId, slug)` (`document-template.prisma:82`). One `isDefault` per tenant (`:58`), enforced in the service (`document-template.service.ts:491`). | No doctor, department or visit-type axis |
| Resolver | `resolveForGeneration(tenantId, slug?)` (`document-template.service.ts:384`) → `resolveServableVersion` (`:462`): slug → that template, else tenant default. Unservable → `PLATFORM_FALLBACK` SOAP (`:49`). Never throws. Interface `IDocumentTemplateService.ts:102`. `ResolvedDocumentTemplate` (`:15-27`) has no provenance. | No context argument, no `resolvedFrom` |
| Callers (5, not 3 as in BUG-032) | live lane `live-documentation.service.ts:2876-2896`; composer `note-input-composer.service.ts:2311-2314` (+ default at `:1913-1915`); conformance `expected-note-template.service.ts:69-104`; edit-capture `summary.service.ts:868-871` (tenant default only); agent plane `agent-resolver.service.ts:378-385` | Each computes "which slug" differently |
| Visit-typed selection today | (1) graph visit-branch slug: `realtimeDocumentTemplateSlug(lane, resolveBranchHandles(...))` (`expected-note-template.service.ts:79-82`, `live-documentation.service.ts:2894-2895`). (2) **TASK-891 WorkflowAssignment `selectorKey`** `visit-type:<key>` at DEPARTMENT and TENANT tiers (`workflow-assignment.prisma:60-70`, resolve `workflow-assignment.service.ts:80-123`, used at `expected-note-template.service.ts:145`, dispatch `consultation-workflow-dispatch.service.ts:197,755`). DOCTOR scope rejected (`workflow-assignment.service.ts:44,179`). | Department plus visit type is reachable only indirectly, by assigning a different *workflow* per visit type. No doctor or hospital tier. |
| Prompt chain (separate) | Doctor-preferred → workflow node → department visit column → CATCHALL_SOAP (`prompt-resolution.service.ts:14-29`). `Department.newPatientPromptId/revisitPromptId` (`department.prisma:22-23`). `UserProfile.preferredPromptTemplateId` (`user.prisma:168`). | Prompt ≠ document shape; unchanged here |
| Provenance | `SummaryMeta.promptResolvedFrom` only (`consultation.prisma:520`). `SummaryResponse.structuredData.promptResolvedFrom` (`summary.response.ts:84`). The per-section stamp `DocumentSection.documentTemplateVersionId` (`consultation.prisma:979`) is not on `SummaryMeta`. | No template provenance on the note |
| Per-note override | `GenerateSummaryRequest.template` is accepted (`generate-summary.request.ts:15-18`) and **dropped** (`consultation.controller.ts:2386-2398`). The composer already takes `documentTemplateSlug` (`note-input-composer.service.ts:1709,1743`; `harness-internal.service.ts:1771,1837`). | The seam exists; it is just not wired from the route |
| Discovery route | `GET tenants/me/document-template` (`document-template.controller.ts:236-262`) has API-key scope `tenant:document-template:read` and **no `svcScopes`** in `apps/api/route-manifest.json`. A service account (ALaaS) is denied by default. No list of servable templates for non-admins. | Fixed by AC-8 |
| Scope enum | `PipelinePolicyScope { TENANT, DEPARTMENT, DOCTOR }` (`enums.prisma:470-476`) | Reused |
| Content posture | `DocumentTemplate` is in the reference set and absent from `SYSTEM_SHARED_READ_MODELS` (`tenant-reference-set.service.ts:495-503`, `ITenantReferenceSetService.ts:10-16`). Assignments are already copied for agents and workflows (`tenant-reference-set.service.ts:263-270`). | New kind needed |
| Seeds | `NEW_VISIT_NOTE_SLUG` / `REVISIT_NOTE_SLUG` (`seed/27-document-template-library.ts:262,374`), `isDefault: false` (`:709,1086`) | — |
| Console | `features/document-templates/*` (list, detail drawer, banner `effective-template-banner.tsx`) has no scope or visit-type notion. The matrix exemplar is `features/workflow-studio/components/assignments/assignment-matrix-screen.tsx`. Route `(console)/(tenant)/document-templates/page.tsx`. | Tab needed |

**Where the backlog / BUG-032 differ from the code:**
- G-03's "tenant default → SOAP only" omits the graph-branch slug and the TASK-891 visit-type selector on WorkflowAssignment.
- BUG-032's line numbers are from dev-2.2. `resolveForGeneration` is at :384, not :354. Callers moved, and there are now 5 of them.
- BUG-032 cites `workflow-assignment.service.ts:75-92` as having no visit-type axis. TASK-891 has since added the selector.

**Related:** BUG-032 (spec source), TASK-891 (reference set, assignment selector), TASK-946 D2 (visit branch), TASK-1092 lane DT (conformance), TASK-1036 (agent-bound templates), TASK-1081/1082 (template usage/preview), TASK-882 (visit types), TASK-933/974 (machine-on-behalf posture), TASK-1101 (trigger mode, same route).

**BUG-032 disposition (do not edit it in this ticket):** when TASK-1102 merges, append a Change History line to BUG-032: "Implemented by TASK-1102 (Option A); owner answers to Q1–Q8 recorded there as OD-1..7". Set BUG-032's status to Completed in the same docs commit, and move both to `docs/archive/` at the next archive sweep.

## Implementation Plan (re-cut 2026-10-30 for the ruled design)

### Waves at a glance
| Wave | What lands | Gate to the next wave |
|---|---|---|
| **W0** Scout | Re-verify every `file:line` in this README, and answer the five scout questions below | Owner sees the scout table; contracts can be frozen |
| **W1** DB + domain | All schema changes, two migrations (schema + data), domain trios | `migrate diff` empty; drift gates; domains green |
| **C** Contracts (orchestrator) | Frozen TS contracts for the two resolvers, the effective-department marker, the department guard and the workflow-tier result | Contracts committed on `dev-2.3` before W2 branches |
| **W2** Services + API (6 parallel lanes) | Resolvers, workflow sets, effective department, role, admin and self-service routes | Per-lane own-test gates. After merge: applications + API green, 5 artifacts regenerated |
| **W3** SDKs + console (4 parallel lanes) | vox-node and vox, four console areas | Per-lane gates, then the e2e suite |
| **W4** Review (4 lenses) | Findings with `file:line` | All CONFIRMED findings fixed |
| **W5** = wave 2 (AC-19) | Doctor-authored templates | Its own plan section, re-cut once W4 is green |
| **W6** = wave 3 (AC-20) | Cross-tenant style copy | Same |

**W0 scout questions** (the answers feed the frozen contracts):
1. Every reader of `DnaWritingStyleReport.isLatest` / `doctorId`: about 10 files under `services/dna-writing-style/**`, `consultation/feedback/**` and `consultation/history/**`. Confirm that adding a nullable `departmentId` changes none of their results.
2. Every reader of the `WorkflowAssignment` unique key (`workflow-assignment.prisma:85`): service, reference-set copy, console cascade (`lib/assignment-cascade.ts`), the TASK-891 selector.
3. Where the CASL ability context is built, and how to add `departmentIds`. Options: a `UserDepartment.isDepartmentAdmin` marker, or a `departmentId` on `UserRoleAssignment`; recommend one.
4. Every site that reads `Consultation.departmentId` for selection. It must switch to the `effectiveDepartment` marker with a fallback.
5. The AC-3 fixture inventory: existing template-resolution tests whose outputs must stay byte-identical.

**W0 findings (2026-10-30; scout report spot-checked by the orchestrator).**
- **Q1 DNA readers.**
  - All "latest report" reads go through `DnaWritingStyleReportRepository.findLatestForDoctor(doctorId)` (`DnaWritingStyleReportRepository.ts:23`, 10 non-test callers). L-DB adds an optional `departmentId` that defaults to `null` (general). Because every existing report migrates to general, no caller changes meaning.
  - L-DNA owns the department-aware paths:
    - demote-then-create (`dna-writing-style.processor.ts:522-537`), per `(doctor, departmentId)`;
    - set-default (`dna-writing-style.service.ts:1036-1060`);
    - list, reset and erase across all departments (`:1099`, `:1133`, `:1185`, `:1258-1298`);
    - the regeneration scheduler (`dna-regeneration.scheduler.ts:223`);
    - memory-admin (`dna-memory-admin.service.ts:80`);
    - count/average (`DnaWritingStyleReportRepository.ts:88-110`).
  - **New:** "one latest per owner" has no database constraint today, and the demotion step runs outside the transaction (processor `:529`). W1 adds a partial unique index on `(tenantId, doctorId, COALESCE(departmentId,'')) WHERE isLatest AND live`. L-DNA wraps the demote and create in one transaction.
- **Q2 workflow-assignment key.** The single-row assumption appears in:
  - `findForScopeSelector` (`WorkflowAssignmentRepository.ts:67`);
  - `upsert` (`workflow-assignment.service.ts:174-201`);
  - the reference-set copy (`tenant-reference-set.service.ts:666-716`);
  - seed `26-tenant-reference-set.ts:678`;
  - the console cascade (`assignment-cascade.ts:28-35`), which **already ignores `selectorKey`**, an existing defect.

  With `isDefault`, these read the default row. `resolve`, `implicit-live-path.ts` and `findAllForScope` already read many rows per key. L-WF owns the server sites, L-ADM the reference-set copy and seed, and L-UI-ORG fixes the cascade.
- **Q3 ability builder.**
  - `policy.engine.ts`: `PolicyContext` `:201-205`, `buildAbility` `:288`, a Redis cache (300 s, key `userId:tenantId`), `loadUserPolicies` `:505` (already loads the user's `UserRoleAssignment` rows), `resolveVariable` `:682-690`.
  - **New:** `invalidateUser` (`:717`) has **no caller** outside the engine, so a role-assignment change reaches abilities only after the 5-minute TTL.
  - `UserRoleAssignment` is unique on `[userId, roleId, tenantId]` (`user.prisma:46`), so a `departmentId` column would force a uniqueness change. The row already carries `scopeOverrides Json?`.
  - See D-W0-1.
- **Q4 department readers.** About 30 selection reads of `Consultation.departmentId` exist (context schema, dispatch, config resolver, prompt resolution and assembly, live agent, live documentation, harness, summary, refinalize, timeline). Moving all of them to a marker is out of proportion. **New:** `update-consultation.request.ts` accepts `departmentId`, so the department can change after open today. See D-W0-2.
- **Q5 AC-3 baseline.** About 30 test files pin resolution:
  - `document-template.service.test.ts`;
  - `live-documentation.{document-template, template-from-lane.task891, template-visit-branch.task946, document-headings.task1022}`;
  - `realtime-template-branch.task946`, `realtime-core.task864`;
  - `expected-note-template.task1092-dt`, `note-addons.task1092-w6d`;
  - 13 `note-input-composer.*`;
  - `summary.service.{template-conformance.task1092-dt, edit-capture-shape, recorded-facts-addon.task1092-w6d}`;
  - `agent-document-template.task1036`, `tenant-reference-set.service`;
  - the two seed tests;
  - the console's `effective-template.test.ts`.

  All must stay green unchanged. L-RES adds the AC-3 table test on top.
- **Pointer drift.**
  - `ensureTemplateResolved` is defined at `live-documentation.service.ts:2876`; its call is at `:2896`.
  - The DNA read in `harness-internal.service.ts` is at `:3502`, not `:3510`.
  - The workflow `resolve` in `config-resolver.service.ts` is at `:406`.
  - The open DTO path is `services/consultation/consultation/dto/open-consultation.request.ts`.
  - Everything else is OK.

**Decisions raised by W0 (owner):**

| Id | Question | Options | Recommendation |
|---|---|---|---|
| D-W0-1 | Where does a `DEPARTMENT_ADMIN` assignment record its departments? | **a** A marker column on `UserDepartment` (a second query in the builder; mixes membership with authority). **b** A `departmentId` column on `UserRoleAssignment` (one row per department, so the `[userId, roleId, tenantId]` unique key must change). **c** `UserRoleAssignment.scopeOverrides.departmentIds` (existing JSON column, no schema change, already loaded by `loadUserPolicies`). | **RULED 2026-10-30: c.** The departments are stored as `UserRoleAssignment.scopeOverrides.departmentIds`. On write, every id is validated against the tenant's live departments (400 otherwise). The ability context gains `departmentIds`, read in `loadUserPolicies` from the rows it already loads. `invalidateUser` is called on every role-assignment and department-membership change, which also closes the 5-minute stale-grant gap for every role. Owner: L-ROLE (`policy.engine.ts`, the role-assignment and user-department services' invalidation calls). Checked 2026-10-30: 32 role assignments locally, none using `scopeOverrides`. |
| D-W0-2 | Can the department change after open? Needed for "fixed at open" (OD-11). | **a** At open, write the effective department **into `Consultation.departmentId`** (the marker records only `source`), and reject a later department change with 409 `DEPARTMENT_FIXED_AT_OPEN`. All ~30 readers stay unchanged and agree. **b** Keep a separate marker read only by the new resolvers; a later PATCH moves prompts and schema but not template, style or workflow (they can diverge). | **RULED 2026-10-30: a′** (an option added during discussion).
- **At open:** the effective department is written into `Consultation.departmentId`, and the marker `departmentSource` (`request` / `default` / `none`) records where it came from.
- **Changing it later:** `PATCH consultations/:id` may change `departmentId` **only while the status is `OPEN`** (no capture, nothing generated). The change re-runs the AC-10 membership check, re-chooses the governing workflow (OD-12) and re-stamps the source.
- **Otherwise:** 409 `DEPARTMENT_FIXED_AT_OPEN`.
- **Effect:** all ~30 `departmentId` readers stay unchanged and agree. Owner: L-WF. |

### Design
**Prisma** (field template per rule 02; every new index is named explicitly):
```prisma
model DocumentTemplateAssignment {            // new — document-template-assignment.prisma
  metaData Json? @map("_metadata") @db.JsonB
  version  Int   @default(1) @map("_version")
  id       String @id @default(uuid(7))
  tenantId String
  scope    PipelinePolicyScope                // TENANT (scopeId null) | DEPARTMENT | DOCTOR
  scopeId  String?
  departmentId String?                        // DOCTOR rows only; null = the doctor's general row (OD-9 b′)
  visitTypeKey String @default("")            // '' = any (OD-6)
  documentTemplateSlug String
  // resource status + audit fields per template
  @@index([tenantId], name: "DocumentTemplateAssignment_tenantId_idx")
  @@index([tenantId, scope, scopeId], name: "DocumentTemplateAssignment_tenant_scope_idx")
  @@schema("core")
}
model DnaHouseStyle {                         // new — dna-writing-style.prisma
  // meta, id, tenantId
  scope        PipelinePolicyScope            // DEPARTMENT | TENANT only
  departmentId String?
  name         String
  encryptedStyleText      String?             // same encryption as DnaWritingStyleReport
  encryptedRedactionRules String?
  isActive     Boolean @default(false)        // one active per owner (partial unique)
  // resource status + audit
  @@schema("core")
}
// DnaWritingStyleReport  + departmentId String?   (null = the doctor's general profile)
//                          + partial unique (tenantId, doctorId, COALESCE(departmentId,'')) WHERE isLatest AND live   (W0 Q1: none today)
// WorkflowAssignment     + isDefault Boolean @default(true); the @@unique on (scope, scopeId, paletteKey, selectorKey) is replaced by:
//                          partial unique (…, workflowDefinitionSlug) on live rows, and partial unique (…) WHERE isDefault on live rows
// UserDepartment, UserRoleAssignment: no schema change (D-W0-1 c: departmentIds live in scopeOverrides JSON)
// SummaryMeta            + documentTemplateSlug, documentTemplateVersionId, documentTemplateResolvedFrom, documentTemplateResolvedVia,
//                          documentTemplateVisitTypeKey, writingStyleProfileId, writingStyleResolvedFrom, writingStyleRulesOnly
```
Partial unique expression indexes are hand-written in the migration, with `COALESCE` over nullable keys and `WHERE "resourceStatus" <> 'DELETED'`. The precedent is `20261009124500_task_1050_guardrail_violation_partial_index`; `migrate diff` stays empty.

**Migrations** (authored by the orchestrator on `hope_shadow`):
- `task_1102_tiered_personalization`: tables, columns, indexes, and two `ALTER TYPE "ResourceType" ADD VALUE`s.
- `task_1102_personalization_backfill`: OD-7 migrations 1, 2 and 5, in plain SQL:
  - `isDefault = true` on existing workflow rows;
  - reports keep `departmentId = NULL`, which makes them doctor general profiles;
  - promote a lone non-default membership.

**Frozen contracts** (stage C, under `packages/applications/src/services/personalization/contracts/`):
```ts
export type TierResolvedFrom = 'explicit'|'doctor'|'department'|'tenant'|'default'|'none';
export type TierResolvedVia  = 'choice'|'binding'|'workflow'|'tenant-default'|'builtin'|'profile';
export interface PersonalizationSubject { consultationId: string; tenantId: string; doctorId: string|null;
  effectiveDepartmentId: string|null; visitTypeKey: string; workflowTier: 'department'|'tenant'|'platform'|null; metadata?: unknown }
// templates
resolveForConsultation(s: PersonalizationSubject, o?: { laneSlug?: string|null }): Promise<ResolvedConsultationTemplate>; // never throws
// writing style
resolveWritingStyle(s: PersonalizationSubject, gates: { styleOn: boolean; redactionOn: boolean }): Promise<ResolvedWritingStyle>;
//   → { resolvedFrom, profileKind: 'doctor'|'house'|null, profileId, styleText: string|null, rulesText: string|null, rulesOnly }
// effective department (D-W0-2 a′): the value lives in Consultation.departmentId; the marker records only its origin
readDepartmentSource(metadata): 'request'|'default'|'none'|null;  // marker 'departmentSource'
resolveEffectiveDepartment(tenantId, doctorId, requested: string|null): Promise<{ id: string|null; source }>; // 400 DEPARTMENT_NOT_ASSIGNED | DEPARTMENT_REQUIRED
// department admin guard (row-dependent: call AFTER the row lookup)
assertMayManageDepartment(user, tenantId, departmentId): Promise<void>;  // 403 DEPARTMENT_ADMIN_SCOPE
```
A shared helper, `walkTiers(steps)`, gives both resolvers the same order, the same skip-and-warn and the same provenance, as OD-10 c requires.

**API examples**
```http
POST /api/v1/consultations/open {"patientId":"…","departmentId":"<surgery>","documentTemplateSlug":null}
→ 400 DEPARTMENT_NOT_ASSIGNED | 400 DEPARTMENT_REQUIRED | 400 WORKFLOW_NOT_IN_DEPARTMENT
GET  /api/v1/consultations/workflows?departmentId=<surgery>
→ 200 {"data":[{"slug":"arcaai-surg-consultation","tier":"department","isDefault":true},
               {"slug":"arcaai-surg-preop-assessment","tier":"department","isDefault":false},
               {"slug":"arcaai-gen-consultation","tier":"tenant","isDefault":true}]}
GET  /api/v1/consultations/0192…/document-template
→ 200 {"slug":"arcaai-surg-soap-new-visit","resolvedFrom":"department","resolvedVia":"workflow","matchedVisitTypeKey":"new-visit"}
GET  /api/v1/consultations/0192…/writing-style
→ 200 {"resolvedFrom":"doctor","profileId":"…","styleApplied":true,"rulesApplied":true}      (never text)
POST /api/v1/admin/dna-writing-styles/house-styles {"scope":"DEPARTMENT","departmentId":"<surgery>","name":"Surgery house style","styleText":"…","redactionRules":"…"}
PATCH /api/v1/admin/workflow-assignments/:id/default   If-Match: "3"
```

**Scopes.** Service-account scopes `svc:tenant:document-template:read` and `svc:document-template:preference:{read,write}`. API-key scopes `document-template:preference:{read,write}`. Admin routes reuse `svc:admin:document-template:manage`, `svc:admin:dna-writing-style:manage` and `svc:admin:workflow-definition:manage`, with entries in `task-773-admin-scope-map.ts`.

**Settings.** None. Both chain orders are code contracts. AC-3 makes a kill switch unnecessary. No env var.

### Layer order and lane ownership (one writer per file)
| # | Layer | Owner | Files |
|---|---|---|---|
| 1 | Database | **L-DB** (W1) | `document-template-assignment.prisma` (new), `dna-writing-style.prisma` (+`DnaHouseStyle`, report `departmentId`), `workflow-assignment.prisma`, `consultation.prisma` (SummaryMeta), `audit.prisma`, `extensions/tenant-scope.ts`. No `user.prisma` change (D-W0-1 c) |
| 1b | Migrations | **Orchestrator** | the two migrations above; `db:generate`; `gen:*:check` |
| 2 | Domain | **L-DB** (W1) | `gen:model`, then hand-authored trios for `DocumentTemplateAssignment` and `DnaHouseStyle` (mapper with the `version` strip); field additions to the `DnaWritingStyleReport`, `WorkflowAssignment` and `SummaryMeta` trios; `DnaWritingStyleReportRepository.findLatestForDoctor(doctorId, departmentId = null)` (default keeps every caller's meaning, W0 Q1); `WorkflowAssignmentRepository` default-row reads (`findDefaultForScopeSelector`, plus `findForScopeSelector` returning the default); `ResourceType.ts`; `CoreDatabaseModule`; barrels |
| C | Contracts | **Orchestrator** | `services/personalization/contracts/**`, `walkTiers` helper and its tests |
| 3a | Template resolver | **L-RES** (W2) | `document-template/resolution/**`, `expected-note-template.service.ts`, `live-documentation.service.ts` (`ensureTemplateResolved` only), `summary.service.ts` (`resolveDiffTemplate`), **`harness-internal.service.ts`** (SummaryMeta stamps **and** the two DNA call sites, calling L-DNA's contract) |
| 3b | Writing-style resolver | **L-DNA** (W2) | `dna-writing-style/resolution/**` (new), `dna-house-style/**` service and admin controller, the `departmentId` option on generate and ingest, `text-proxy.controller.ts` sync DNA path, the `Department.dnaWritingStylePromptId` deprecation |
| 3c | Department + workflow sets | **L-WF** (W2) | `consultation.service.ts` (open and PATCH: effective department, `departmentSource`, the OPEN-only change rule, re-dispatch), `open-consultation.request.ts` (`documentTemplateSlug`), `workflow-assignment.service.ts` + controller + DTOs, `consultation-workflow-dispatch.service.ts`, `consultation-selection-policy.ts` |
| 3d | Role | **L-ROLE** (W2) | `seed/01-policy.ts` (`DEPARTMENT_ADMIN`), `authorization/policy.engine.ts` (`departmentIds` from `scopeOverrides`, `resolveVariable`), the `assertMayManageDepartment` implementation, the role-assignment services (`scopeOverrides.departmentIds` validation + `invalidateUser`), `user-department.service.ts` (auto-promote + `invalidateUser`) |
| 3e | Admin assignments + reference set | **L-ADM** (W2) | `document-template-assignment/document-template-assignment.service.ts`, admin controller, `tenant-reference-set/**` (new kinds), seeds `27-document-template-library.ts` |
| 3f | Self-service + consultation routes | **L-AUTHZ** (W2) | `document-template-assignment-self.service.ts` + `me` controller, `document-template-override.service.ts` (sticky choice), `consultation.controller.ts` (override on `summary/async`, the 3 GETs), `generate-summary.request.ts`, `document-template.controller.ts` (`tenants/me/…`), scope registries, admin-scope map |
| 4 | Artifacts | **Orchestrator** | `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin` |
| 5 | SDKs | **L-SDK** (W3) | vox-node hand-authored resources + types, `@arcaai/vox` hooks + endpoints, `@arcaai/types`, changeset |
| 6a | Console: templates | **L-UI-TPL** (W3) | `features/document-templates/**` |
| 6b | Console: organisation | **L-UI-ORG** (W3) | `features/departments/**`, `features/workflow-studio/components/assignments/**`, `features/dna-writing-styles/**` (house styles), `features/users/**` (department admin marker) |
| 6c | Console: clinician | **L-UI-ME** (W3) | `features/account/**`, `features/playground-consultation/**` (department selector, template picker, provenance chips), `features/playground-dna-style/**` (resolved source) |
| 7 | Docs | **Orchestrator** | this README, `docs/architecture/data-and-domain-model.md`, `docs/traceability/index.md`, `docs/operations/deprecation-register.md`, BUG-032 Change History |

Cross-lane seams are fixed by stage C. L-RES calls L-DNA's `resolveWritingStyle` through the contract and owns every edit to `harness-internal.service.ts`. L-ADM, L-WF and L-DNA call `assertMayManageDepartment` through the contract, and L-ROLE implements it. Until L-ROLE merges, the stub `TenantWideDepartmentAdminGuard` passes every caller. That is correct, not a hole: no department-limited principal exists before `DEPARTMENT_ADMIN` lands, so every caller is tenant-wide and has already passed the route decorator.

**Stage C as committed (2026-10-30)** in `packages/applications/src/services/personalization/contracts/`:
- **`tier-walk.ts`:** `walkTiers`, `TierResolvedFrom`, `TierResolvedVia`.
- **`consultation-markers.ts`:** `departmentSource` and `documentTemplateOverride` readers and writers.
- **`personalization.contract.ts`:**
  - the frozen error codes (`PersonalizationErrorCode`);
  - `PersonalizationSubject`, where `departmentId` is the effective department and `workflowTier` takes `explicit-department | explicit-tenant | department | tenant | platform`, so a picked workflow keeps its set's tier;
  - the four abstract-class tokens: `IDocumentTemplateResolutionService`, `IWritingStyleResolutionService`, `IEffectiveDepartmentService`, `IDepartmentAdminGuard`.
- **`department-admin-guard.stub.ts`** and **`personalization-contracts.module.ts`:** the stub binding. L-ROLE swaps the `useClass`.
- **Tests:** T0 (`walk-tiers`, 7) and the markers (5), all green.

### TDD test list (RED first)
| # | Lane | File | Cases |
|---|---|---|---|
| T0 | Orch | `personalization/contracts/__tests__/walk-tiers.test.ts` | exact before `''` inside a step; strict step order; skip-and-warn; never throws; provenance |
| T1 | L-DB | `domains/**/__tests__/{document-template-assignment,dna-house-style}.mapper.test.ts` | `_version` never written; round-trip; `resourceType.enum-parity.test.ts` green with both new values |
| T2 | L-RES | `document-template/resolution/__tests__/resolution.test.ts` | full AC-2 order incl. doctor+dept > doctor general > dept row > **dept-tier workflow slug** > tenant row > **tenant-tier workflow slug** > isDefault > SOAP; the OD-1 S2 case (tenant row does not beat a dept workflow's template); explicit wins; stale explicit → chain + warn; **AC-3 zero-row invariance** table over the W0 fixtures |
| T3 | L-RES | `expected-note-template.task1102.test.ts`, composer, live-lane freeze, `harness-internal` delivery, `summary.service` diff | conformance uses the explicit choice; `tenant-default` not enforced; SummaryMeta stamps (template + style) on create and adopted re-stamp |
| T4 | L-DNA | `dna-writing-style/resolution/__tests__/*.test.ts` | gates first (S2: no DNA node → none even with a house style; S3: opted out → none); chain doctor+dept > doctor general > dept house > tenant > none; **S4 rules-only**; one active house style per owner; caller `dnaStyleId` ignored; sync text-proxy path parity |
| T5 | L-DNA | `dna-house-style/__tests__/*.service.test.ts` | factory, sys-event, encryption on write, If-Match, cross-tenant 404, department admin 403 (via the contract stub) |
| T6 | L-WF | `consultation.service` open + update tests | `DEPARTMENT_NOT_ASSIGNED`; `DEPARTMENT_REQUIRED`; default used when absent; none → tenant tier; effective department written into `departmentId` with `departmentSource`; the context-marker path validated the same way; PATCH while `OPEN` re-checks membership, re-chooses the workflow and re-stamps; PATCH after `OPEN` → 409 `DEPARTMENT_FIXED_AT_OPEN` |
| T7 | L-WF | `workflow-assignment.service` + dispatch + selection tests | several rows per key; exactly one default (second default → 409 or swap via `PATCH :id/default`); picker = dept set ∪ tenant set; `WORKFLOW_NOT_IN_DEPARTMENT`; no slug → dept default → tenant default; `workflowTier` reported; migrated rows behave identically |
| T8 | L-ROLE | `user-department.service` test | removing the default with exactly one left auto-promotes it; with two left, nothing is promoted |
| T9 | L-ROLE | ability + guard tests | department admin manages own department only; 403 for a sibling department after the row lookup; no tenant-tier write; `scopeOverrides.departmentIds` validated on write (foreign or unknown id → 400); `invalidateUser` called on every role-assignment and membership change (the next `buildAbility` reflects it without waiting the 300 s TTL) |
| T10 | L-ADM | `document-template-assignment.service.test.ts`, reference-set test | AC-1 validation; DOCTOR row `departmentId` must be one of the doctor's departments; 409 duplicate; reference-set kinds create-only, sync never overwrites |
| T11 | L-AUTHZ | self-service + override + controller tests | `TEMPLATE_NOT_SELECTABLE`; sticky set/clear/absent; locked when approved; 409 with `sectionKeys`; machine posture (SA without `clinicianUserId` → 400; API key for another user → 403); decorators via `Reflector` |
| T12 | e2e | `task-1102-personalization.spec.ts` | four credential classes over the new routes; ETag/428/412; the AC-10 errors end to end |
| T13 | e2e | `task-1102-personalization-cross-tenant.spec.ts` | foreign ids, departments and doctors → 404 on every new route |
| T14 | e2e | `task-776-route-authz-matrix.spec.ts` | new routes covered automatically once in the manifest |
| T15 | L-SDK | vox-node resource tests; `@arcaai/vox` hook tests | request bodies, `clinicianUserId` query, no `X-Tenant-Id` with an SA token |
| T16 | L-UI-* | `features/**/__tests__/*.test.tsx` | skeleton, empty, error; If-Match round-trip; axe 0 violations |

### Agent execution plan
| Wave | Lane | Agent | Tier | Effort | Worktree / branch | Gate |
|---|---|---|---|---|---|---|
| W0 | Scout | hope-scout | sonnet | low | none (read-only) | scout table answering Q1 to Q5 |
| W1 | L-DB | hope-lane | sonnet | medium | `../hope-v2-task-1102-db` / `task-1102-db` | `pnpm --filter @arcaai/domains build test` |
| — | Orchestrator | — | — | — | primary | migrations on shadow; `migrate diff` empty; `gen:*:check`; stage-C contracts + T0 |
| W2 | L-RES | hope-lane-deep | opus | high | `…-res` / `task-1102-res` | own tests (T2, T3) |
| W2 | L-DNA | hope-lane-deep | opus | high | `…-dna` / `task-1102-dna` | own tests (T4, T5) |
| W2 | L-WF | hope-lane-deep | opus | medium | `…-wf` / `task-1102-wf` | own tests (T6, T7) |
| W2 | L-ROLE | hope-lane-deep | opus | high | `…-role` / `task-1102-role` | own tests (T8, T9) |
| W2 | L-ADM | hope-lane | sonnet | medium | `…-adm` / `task-1102-adm` | own tests (T10) + `pnpm api:build` |
| W2 | L-AUTHZ | hope-lane-deep | opus | high | `…-authz` / `task-1102-authz` | own tests (T11) + `pnpm api:build` |
| — | Orchestrator | — | — | — | primary | merge W2 in order ROLE → WF → DNA → RES → ADM → AUTHZ; full applications + API gates; regenerate the 5 artifacts |
| W3 | L-SDK | hope-lane | sonnet | medium | `…-sdk` | `pnpm sdk-node:test && pnpm --filter @arcaai/vox build test lint typecheck` |
| W3 | L-UI-TPL / L-UI-ORG / L-UI-ME | hope-lane | sonnet | medium | `…-ui-tpl` / `…-ui-org` / `…-ui-me` | `pnpm --filter @arcaai/admin-console build lint test` |
| — | Orchestrator | — | — | — | primary | merge W3; e2e (T12 to T14); `next-dev-loop` pass, both themes |
| W4 | R-1 correctness | hope-reviewer | opus | high | none | AC-2/3/9/10/11 against the code; zero-row invariance |
| W4 | R-2 security/tenancy | hope-reviewer | opus | xhigh | none | 404-over-403, existence ordering, department-admin scope, machine posture, no SYSTEM read, DNA text never leaves a read route |
| W4 | R-3 contract/SDK | hope-reviewer | opus | medium | none | OpenAPI ↔ SDKs ↔ DTOs, deprecations, idempotency body |
| W4 | R-4 UX/a11y | hope-reviewer | sonnet | medium | none | the four console areas against rules 10, 11, 13 |

Tier notes (rule 14 §1):
- **Scout on sonnet low**, not haiku: Q1 to Q4 need reading code, not just listing it.
- **Opus high on the deciding lanes:** the two resolvers (every note's shape and voice), the role (privilege boundary) and the self-service/override surface (the machine-on-behalf posture).
- **Opus medium on L-WF:** it mirrors existing assignment code but changes a uniqueness invariant.
- **Sonnet on the mechanical mirrors:** L-DB, L-ADM, SDK, console.
- **xhigh on security review:** its verdict gates the merge.

### Instructions for implementers
1. Read rules 00, 01, 02, 03, 04, 05, 13 and 14 (plus 07/10/11 for UI lanes, 08 for L-SDK). Branch from `dev-2.3` **after** stage C is committed. Copy `.env.dev` / `.env.test` into the worktree, then run `pnpm install` there.
2. **Never run `pnpm gen:mapper`.** Hand-author both new mappers with the `version` strip. Add the mapper and repository barrel lines by hand.
3. Add each `ResourceType` value in BOTH places, or every audited mutation 500s.
4. Migrations belong to the orchestrator, authored on `hope_shadow`. No lane stages SQL under `migrations/`.
5. Both resolvers **never throw**. Templates end at `PLATFORM_FALLBACK`; style ends at `none`. Log only slugs, ids and tiers, **never style text or rules**.
6. Existence before privilege. `assertMayManageDepartment` is row-dependent, so call it after the lookup. The SA-missing-`clinicianUserId` check is row-independent and may run first.
7. Service accounts never send `X-Tenant-Id`. No Python service changes.
8. Markers (`documentTemplateOverride`, `effectiveDepartment`) are written through helpers that preserve the other metadata keys, and re-verified on read.
9. Do not change `resolveForGeneration`'s signature: the agent plane keeps its behaviour.
10. Regenerate all five API artifacts together. Never hand-edit `packages/vox-node/src/resources/admin/**`.
11. Console: `ScreenTemplate` + `TabsList variant="line"`, `DetailDrawer`, `<Skeleton/>`, toasts, the If-Match round-trip, semantic tokens. The playground picker shows provenance chips ("Department · workflow").

### Best practices / references (house exemplars)
- Assignment shape, rot-skip, OCC: `workflow-assignment.service.ts`, `workflow-assignment.prisma`, `AgentAssignment`.
- Markers: `consultation/consultation/workflow-selection.ts`, `open-markers.ts`.
- Machine-on-behalf: `DnaWritingStyleIngestController`, and `open` with `clinicianUserId`.
- Encrypted DNA columns: `dna-writing-style.service.ts` `encryptPhiFields`.
- Tenant-scoped role read (never the JWT role list): the DNA-ingest and prompt-inspector access helpers.
- Reference-set copy: `tenant-reference-set.service.ts` `copyWorkflowAssignments`.
- Console matrix: `workflow-studio/components/assignments/assignment-matrix-screen.tsx`.
- Partial index precedent: `20261009124500_task_1050_guardrail_violation_partial_index`.

### Verification criteria
| Gate | Command | Green means |
|---|---|---|
| DB | `npx prisma migrate diff --from-config-datasource --to-schema src/prisma/db_main --script` (on shadow) | empty migration |
| Drift | `pnpm gen:model:check && pnpm gen:entity:check && pnpm gen:factory:check` | no drift, coverage OK |
| Domain | `pnpm --filter @arcaai/domains build && pnpm --filter @arcaai/domains test` | 0 failures |
| Services | `pnpm --filter @arcaai/applications build && pnpm --filter @arcaai/applications test` | 0 failures, no new `databaseService.client` warnings |
| API | `pnpm api:build && pnpm test:unit && pnpm lint` | 0 errors |
| Artifacts | `pnpm api:openapi:check && pnpm api:portal:check && pnpm --filter @arcaai/vox-node gen:admin:check` | clean |
| E2E | `RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1102 task-776-route-authz-matrix` | all pass |
| SDK | `pnpm sdk-node:test && pnpm sdk-node:typecheck && pnpm --filter @arcaai/vox build test lint typecheck` | green |
| Console | `pnpm --filter @arcaai/admin-console build lint test` + `next-dev-loop` on the four areas, both themes | green, axe 0 |
| Behaviour (ArcaAI) | (a) zero rows: a Surgery new visit → `arcaai-surg-soap-new-visit`, `resolvedVia: workflow`. (b) add a TENANT row → Surgery unchanged (OD-1 S2). (c) Dr …042 binds a personal template → `resolvedFrom: doctor`. (d) add a Surgery house style + opt Dr …042 out → no style; force redaction → rules only (S4). (e) open without department → Surgery workflow via the default department. (f) Dermatology slug from Surgery → 400 | observed, `GET …/document-template` and `…/writing-style` match |

### Rollout & compatibility
- **Unchanged by construction:** no rows, no explicit choice, same effective department → today's behaviour (AC-3). Reference-set kinds reach existing tenants only through sync.
- **Deliberate behaviour changes**, announced in the release notes and the deprecation register:
  - An open without a department now uses the doctor's default department (OD-11).
  - New 400s at open: `DEPARTMENT_NOT_ASSIGNED`, `DEPARTMENT_REQUIRED`, `WORKFLOW_NOT_IN_DEPARTMENT`. **Pre-flight:** query each environment for consultations whose department is not one of the doctor's, and for doctors with memberships but no default. ArcaAI had 0 of each on 2026-10-30.
  - A caller-supplied `dnaStyleId` / `dna_writing_style_id` no longer selects the profile.
  - `isTenantDefault` on the picker is deprecated.
- **Additive API:** new optional fields; `template` deprecated-ignored.
- **SDKs:** minor bump of the fixed group, published locally per `docs/operations/vox-sdk-release/`.
- **Merge order with TASK-1101:** both edit `consultation.controller.ts` near `summary/async`. Merge TASK-1101 first, or serialise in one orchestrator.
- **ALaaS:**
  1. Open with `departmentId` (+ `visitType`).
  2. Picker = `listWorkflows({ departmentId })`.
  3. Template dropdown = `listSelectable()`.
  4. Selection → `documentTemplateSlug`.
  5. Doctor binding → `preferences.set({ clinicianUserId, departmentId?, visitTypeKey, documentTemplateSlug })`.
  6. Header from `documentTemplate()` / `writingStyle()`.
- **Seed data does not refresh on deploy:** the dev cluster needs `reference-set/sync`, or `out-of-band/hope-reset.yaml`.

### Risks
| Risk | Mitigation |
|---|---|
| An integration sends a department the doctor doesn't belong to, and opens start failing with 400 | Pre-flight query per environment, a release note, and the error names the department and the doctor's memberships (ids only) |
| `WorkflowAssignment` uniqueness change breaks a reader that assumes one row per key | Scout Q2 inventories every reader; T7 covers each; migrated rows are all `isDefault` |
| Department-admin scope leaks to sibling departments | Row-dependent guard after lookup (T9); R-2 at xhigh; an e2e case for a sibling department |
| DNA text leaks through a new read route or log | `GET …/writing-style` returns ids and flags only; logging rule 5; R-2 checks it |
| Two resolvers drift apart | One `walkTiers` helper (stage C, T0); R-1 compares the provenance |
| Stale explicit choice (template unpublished later) | Re-verified on read; falls to the chain with a warn (T2) |
| Live snapshot shape ≠ final note when the choice is made after the live lane froze | Expected and documented: the final note and conformance follow the choice |
| Partial indexes invisible to Prisma | Service pre-checks plus catching `P2002` → 409 |
| Scope creep (house-style learning, G-08) | Explicitly out of scope |

Unrelated observation (not fixed here, flagged for verification): vox-node `generateSummary({ outputLanguage })` sends `outputLanguage` (`consultation-handle.ts:741`), but `GenerateSummaryRequest` declares no such field (`generate-summary.request.ts`). Under `forbidNonWhitelisted`, that would be a 400.

## Implementation Summary
**Wave 1: backend, SDKs and console merged (2026-10-30). Remaining: e2e T12 to T14, a live-browser pass (both themes) and the W4 review.**

| Stage | Commit(s) on `dev-2.3` | What landed |
|---|---|---|
| W1 L-DB | `10fdfe309` (lane `78f79aeda`, migrations `8c6e6f500`) | Schema, domain trios and the two migrations |
| Stage C | `451402d2f` | Frozen contracts (`services/personalization/contracts/`) |
| W2 L-ROLE | `607546f1e` (lane `9c2682569`) | `DEPARTMENT_ADMIN` policy, `departmentIds` in the ability context, `DepartmentAdminGuard`, `invalidateUser` on role and membership writes, auto-promote of a lone membership |
| W2 L-WF | `7c9bbfb88` (lane `537aa0d6c`) | Effective department at open and PATCH, workflow sets with one default, set-aware picker and dispatch, the `workflowTier` marker |
| W2 L-DNA | `8ecaed0bd` (lane `dc63cbfdd`) | Writing-style resolver, encrypted house styles plus admin routes, department-aware DNA paths |
| W2 L-RES | `d669f0874` (lane `fd8db6815`) | Template resolver; live lane, conformance, edit-capture and harness wired; `SummaryMeta` provenance stamps |
| W2 L-ADM | `8974e8f6c` (lane `2589cba6b`) | `admin/document-template-assignments`, reference-set kind, set-aware workflow copy, SYSTEM seed rows |
| W2 L-AUTHZ | `424bf909c` (lane `0a2fe113c`) | Self-service bindings, sticky template choice, consultation personalization reads, scope registries |
| Integration | `afd6805b5` | See "Integration fixes" below |
| W3 L-SDK | merge (lane `2f0a1d27c`) | vox-node: `open({ departmentId, documentTemplateSlug })`, `generateSummary({ documentTemplateSlug })`, `documentTemplate()`, `selectableDocumentTemplates()`, `writingStyle()`, `listWorkflows({ departmentId })`, `hope.documentTemplates.{listSelectable, preferences.*}`. vox hooks: `useDocumentTemplateResolution`, `useWritingStyleProvenance`, `useDocumentTemplatePreferences`, plus the department-aware `useSelectableConsultationWorkflows`. Shared types in `@arcaai/types`. Minor changeset |
| W3 L-UI-TPL | merge (lane `3b1653856`) | `/document-templates`: Assignments tab (matrix), drawer editor, resolve preview, tier-chain banner |
| W3 L-UI-ORG | merge (lane `07b78a3ad`) | Workflow sets panel; the assignment cascade fix (it ignored the selector and the default); the "House styles" tab (the one editor); the read-only department summary; the `DEPARTMENT_ADMIN` department picker |
| W3 L-UI-ME | merge (lane `8372684ce`) | `/account` "My note templates"; playground department-at-open, set-aware workflow picker, template picker and provenance chips; DNA profiles by department |
| W3 gaps | this commit | See "W3 backend gaps closed" below |

**W3 backend gaps closed (orchestrator, 2026-10-30):**
1. **The picker admits service accounts.** `GET consultations/workflows` now declares `svc:consultation:session:write`, the scope `open` itself demands. This is an owner decision that reverses the TASK-933 machine exclusion.
2. **Administered departments can be read back.** `UserRoleAssignmentResponse.scopeOverrides` is exposed; the entity field is read-only, with no setter, so change tracking never writes it.
3. **Reports carry their department.** `DnaReportResponse.departmentId` (null = the doctor's general profile).
4. **The resolve preview names the matched department.** `matchedDepartmentId` is on `ResolvedConsultationTemplate` and the resolve response. `walkTiers` also returns the winning step's `label`.

Also: the resolve preview's "Chosen here" label used `text-primary`, which the console's emphasis canon forbids, and it now uses weight instead. The L-UI-ME workflow picker deliberately shows the department default but does not SEND it: an explicit slug would change `workflowTier`, and with it the template tier. The owner accepted this.

**Integration fixes, applied by the orchestrator after the merges:**
1. **Writing-style resolver now reaches the harness.** `WritingStyleResolutionModule` and `EffectiveDepartmentServiceModule` are `@Global`. Before this, the harness's optional injection resolved to nothing and silently kept the pre-1102 DNA path.
2. **Real guard bound.** `PersonalizationContractsModule` now provides L-ROLE's `DepartmentAdminGuard` instead of the stub.
3. **`workflowTier` is read.** `personalizationSubjectOf` reads the `workflowTier` marker. The override service uses the shared builder, with explicit fields (a spread of the entity drops its getters).
4. **Picker typed.** The consultation picker calls `listSelectableWorkflows(departmentId)` directly; L-AUTHZ's temporary cast is removed.
5. **House-style text reaches the prompt.** `PromptAssemblyParams.dnaStyleText` carries the resolved text; before, the id lookup could only reach a doctor's report.
6. **Tenant-tier gate.** New `IDepartmentAdminGuard.assertMayManageTenantTier`, called for TENANT rows and doctor general rows in the template-assignment, house-style and workflow-assignment services.
7. **Route subjects.** The three binding routes gate on their own subjects (`DocumentTemplateAssignment`, `WorkflowAssignment`, `DnaHouseStyle`) rather than the catalog subjects `DEPARTMENT_ADMIN` lacks. `tenant-full-access` and the three admin API-key scopes now `imply` the new subjects (caught by `svc-scope-route-ability-coverage`).
8. **Seeds.** The `DEPARTMENT_ADMIN` role row is seeded (`SEED_ROLE_IDS.DEPARTMENT_ADMIN`, `DEPARTMENT_SCOPED_ROLES`). The ArcaAI service account holds the three template scopes.
9. **Checkpoint registry.** It covers `DocumentTemplateAssignment` and `DnaHouseStyle`.

**Lane interpretations accepted by the owner:**
- A tenant with no workflow sets keeps "any published workflow" (L-WF).
- Reference-set sync never adds SYSTEM siblings to a key the tenant already owns (L-ADM).
- Sync text generation applies the writing style whenever the gates are on (L-DNA).
- Only the consultation's doctor makes the template choice, nurses are refused, and `dnaStyleId` is deprecated (L-AUTHZ).

**Open:**
- **The ArcaAI example `DEPARTMENT_ADMIN` assignment** is deferred to W3, because it changes a seeded user's roles.
- **The local dev DB** needs a reseed for the new role and policy rows.
- **E2E specs T12 to T14** have not been written.
- **The e2e specs that open with an unassigned workflow slug** must be checked, because they now get 400 `WORKFLOW_NOT_IN_DEPARTMENT`.
- **The domains stat `averageCurrentVersion`** now counts per profile, not per doctor.
- **Two pre-existing failures remain, unrelated:** `turn-contract.e2e-r20.task1092-w6b` and the `@arcaai/database` TS2532 in the TASK-1107 seed test.

## Change History
- 2026-10-26 — Drafted from ALaaS coverage assessment G-03. It reconciles BUG-032 (Option A), re-verifies its evidence on dev-2.3, and records the TASK-891 selector and the 5-caller drift.
- 2026-10-30 — New owner requirement (issue #32 follow-up) added. It covers user-owned templates (per department, or general across tenants), department-default and tenant-default tiers, the same chain applied to DNA writing-style redaction (skipped when nothing resolves), and several workflows per department. Read-only exploration covered backend DNA, backend workflows and templates, and frontend console and SDKs, with key claims spot-checked. OD-1, OD-3 and OD-4 are re-opened; OD-8 to OD-13 are added. See §Owner decisions — revision 2026-10-30. Status stays Pending.
- 2026-10-30 — Owner ruled OD-1 (D), OD-3 (table + `DEPARTMENT_ADMIN`), OD-4 (a+b), OD-8 (b), OD-9 (b′), OD-10 (c), OD-11 (c), OD-12 (b) and OD-13 (yes) after going through them one at a time with ArcaAI seed examples. OD-2, OD-5, OD-6 and OD-7 are still open.
- 2026-10-30 — Owner amendments:
  - **OD-11:** doctors may work across several departments, so the client provides the department at consultation start; if it sends none, the doctor's default department (`isPrimary`) decides the workflow. Sub-points for the plan: membership validation, and the no-default case.
  - **OD-9 / OD-3:** copying a doctor's style to another tenant is handled only by a tenant admin who administers both tenants, never by the doctor.
- 2026-10-30 — Sub-points ruled:
  - **OD-11 (i):** a sent department must be one of the doctor's, otherwise 400 `DEPARTMENT_NOT_ASSIGNED`.
  - **OD-11 (ii):** no department and no default gives 400 `DEPARTMENT_REQUIRED`, and a lone remaining membership is promoted to default automatically.
  - **Copy style:** platform admins may also run it, alongside a tenant admin of both tenants.
- 2026-10-30 — Owner ruled the last four decisions:
  - **OD-2 (a):** bindings, profiles and workflow sets are tenant-owned content; nothing reads SYSTEM at runtime.
  - **OD-5 (a):** an explicit choice is sticky per consultation.
  - **OD-6 (a):** "any visit type" rows are allowed and the tier order is strict.
  - **OD-7 (a):** SYSTEM reference rows plus five migrations that keep behaviour unchanged.
  
  All 13 decisions are now ruled. The summary is rewritten to the ruled design, and the Implementation Plan is next to be re-cut.
- 2026-10-30 — Acceptance criteria (AC-1 to AC-20) and the Implementation Plan re-cut to the ruled design:
  - Waves: W0 to W4 for wave 1, then W5 and W6 for waves 2 and 3.
  - New models: `DnaHouseStyle` (department and tenant house styles, so `DnaWritingStyleReport.doctorId` stays non-null) and `DnaWritingStyleReport.departmentId`.
  - `WorkflowAssignment` gains `isDefault` and partial unique indexes.
  - A stage-C frozen contract with a shared `walkTiers` helper.
  - Lane ownership is one writer per file; `harness-internal.service.ts` is owned by L-RES.
  - New TDD list T0 to T16, verification gates including six ArcaAI behaviour checks, and a rollout pre-flight for the new open-time 400s.
  - The title is renamed to cover the wider scope.
  
  Awaiting owner approval.
- 2026-10-30 — Plan approved, and W0 scout run (findings in §Implementation Plan). Owner ruled two decisions the scout raised:
  - **D-W0-1 (c):** department admin departments live in `scopeOverrides.departmentIds`, with `invalidateUser` on every change.
  - **D-W0-2 (a′):** the effective department is written into `departmentId`, and may change only while `OPEN`, otherwise 409 `DEPARTMENT_FIXED_AT_OPEN`.

  ACs, design, lane ownership and TDD updated: `user-department.service.ts` moves to L-ROLE; L-DB gains a DNA partial unique index and the repository default-parameter changes. Next: W1 L-DB.
- 2026-10-30 — **W1 L-DB merged into `dev-2.3`** (`10fdfe309`; lane commit `78f79aeda`, migrations `8c6e6f500`).
  - **Migrations:** `20261030111414_task_1102_tiered_personalization` (schema plus four partial unique indexes) and `20261030111500_task_1102_personalization_backfill` (DNA duplicate demotion, then the one-latest index; lone-membership promotion).
  - **Shadow DB proof:** both applied cleanly, `migrate diff` was empty, and a rolled-back transaction confirmed the one-default and set-member indexes reject duplicates.
  - **Post-merge gates:** no drift and coverage OK. Domains: 2162 tests passed, after rebuilding `@arcaai/database` so its dist carries the new `ResourceType` values. The `@arcaai/database` build still reports one TS error, the TASK-1107 seed test `arcaai-empty-section-marker.task1107.test.ts:73`, which fails identically on `dev-2.3` without this branch.
  - **Stage C contracts** committed: `services/personalization/contracts/`; applications build clean, contract tests 12/12.
  - **Local dev DB** not yet `db:push`ed.
  - **Next:** W2.
- 2026-10-30 — **W2 merged into `dev-2.3`** in the order ROLE, WF, DNA, RES, ADM, AUTHZ. The only conflicts were the shared services barrel, which kept every export. Integration fixes 1 to 9 applied (§Implementation Summary). The five API artifacts were regenerated: route manifest 851 routes; openapi 632 paths; portal 794 admin and 230 business operations; vox-node admin 49 areas. `api:openapi:check`, `api:portal:check` and `gen:admin:check` are green. Unit suites and lint: see the evidence entry below. Status: In Progress (W3 next).
- 2026-10-30 — **Integration evidence:**
  - **API unit:** `Test Files 475 passed | 2 skipped`, `Tests 5559 passed | 5 skipped`.
  - **Applications unit:** `Test Files 1 failed | 1651 passed | 1 skipped`, `Tests 10 failed | 21808 passed`. The single failing file is `turn-contract.e2e-r20.task1092-w6b`, which fails identically on `dev-2.3` without this ticket.
  - **Seed tests touched:** 4 files, 387 passed.
  - **Builds:** `@arcaai/applications` and `@arcaai/api` clean. `pnpm api:build` (turbo) still stops on the pre-existing `@arcaai/database` TS2532 (TASK-1107 seed test), so the artifacts were generated with the per-package scripts.
  - **ESLint over all 106 TASK-1102 source files:** 0 errors. Warning counts are identical to base on every edited file checked (harness 5/5, live-documentation 9/9, prompt-assembly 2/2, dispatch 2/2); the API files' warnings are older directive-comment ones.
- 2026-10-30 — **W3 merged into `dev-2.3`** (SDK, UI-TPL, UI-ORG, UI-ME, no conflicts). The four backend gaps the lanes found are closed (§Implementation Summary, "W3 backend gaps closed"), and the five API artifacts are regenerated; the three drift checks are green. **Evidence:**
  - **Console:** `lint` (max-warnings 0) clean; `typecheck` clean; `vitest` 658 files / 5717 tests passed; `build` exit 0, "Compiled successfully". Three failures in the first run: one was this ticket's `text-primary` emphasis-canon violation (fixed); the other two (`ai-providers-screen`, `settings-registry-screen`) passed on rerun and only failed under parallel load.
  - **vox-node:** `sdk-node:test` 66 files / 915 passed (one timing failure under parallel load did not reproduce); typecheck green; `check:exports` "All good!"; lint 0 errors, 1 older warning.
  - **vox:** build ok; 246 files / 3537 tests passed; lint 0 errors, 6 older warnings; typecheck clean.
  - **types:** 15 files / 251 passed.
  - **API unit:** 475 files / 5559 passed.
  - **Applications unit:** 1652 passed, with the single failing file being the `turn-contract.e2e-r20.task1092-w6b` failure that also fails on `dev-2.3` without this ticket.
  - **Lint:** 0 errors, and warning counts identical to HEAD on every backend file changed in this pass.
  - **Drift:** `gen:entity:check`: no drift, coverage OK.
  - **Next:** e2e T12 to T14, a `next-dev-loop` browser pass in both themes, and the W4 review.
- 2026-10-30 — **E2E + live-browser pass.**
  - **E2E:** T12 (`task-1102-personalization.spec.ts`, 30 tests) and T13 (`task-1102-personalization-cross-tenant.spec.ts`, 15) were written (merged `d4a84cc21`), then run against the isolated test stack together with T14 (`task-776-route-authz-matrix.spec.ts`): **52 passed, 0 skipped** (`RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1102 task-776-route-authz-matrix`).
  - **Browser pass:** `next-dev-loop` could not run as written, because the `agent-browser` CLI is not installed. With the owner's approval it was done with the in-app browser plus `/_next/mcp`. `get_compilation_issues` reported 0 errors (5 pre-existing Edge-runtime warnings in `instrumentation.ts`). Screens exercised as the ArcaAI tenant admin and a Surgery doctor, in light and dark themes: Assignments matrix + resolve preview, House styles, workflow sets (add, the refused default delete, swap both ways, remove — state restored), account "My note templates" (set + clear), playground open + note panel.
  - **Three real bugs found and fixed** (`1db0f55bb`):
    1. `documentTemplateSlug` was validated with the template-CREATION regex `[a-z0-9_]{2,48}`, so every seeded hyphenated slug (`arcaai-surg-soap-new-visit`) was refused with 400. It is a reference now (`@MaxLength(128)`); selectability is the service's check.
    2. `GET consultations/:id/document-template` (and the `sectionKeys` check) resolved WITHOUT the governing workflow's tier and visit-branch slug, so a tenant row beat the department workflow's template in the provenance chip while generation used the workflow's (OD-1 S2). It now resolves through `ExpectedNoteTemplateService.resolutionForConsultation`, the generation path.
    3. The resolve preview marked "tenant default" when the built-in floor won (it keyed on tier, not `via`); its unit test encoded the wrong pairs.

    Each fix has a RED-then-GREEN test.
  - **Pre-existing, not this ticket:** `ArcaAI` seed templates use hyphenated slugs that violate `DOCUMENT_TEMPLATE_SLUG_PATTERN` (the entity invariant and the create DTO); the seed bypasses both.
  - **Cosmetic:** the open-form workflow label truncates in the narrow column.
- 2026-10-30 — **W4 review complete** (R-1 correctness, R-2 security and tenancy, R-3 contract and SDK, R-4 UX and accessibility). No Critical findings. The fix wave awaits owner go-ahead.
  - **High:**
    - (R-1) Three DNA call sites still read the doctor's general report directly, bypassing the AC-9 chain: the event-handler redaction rules (`consultation-event.handler.ts:793`), refinalize (`refinalize-start-context.ts:36`) and the live lane's `dna_style_text` (`live-documentation.service.ts:10361`).
    - (R-1 + R-3) `pre-summary/async` still selects the profile from the caller's `dnaStyleId`.
  - **Medium:**
    - (R-2) The department-admin guard keys on the role NAME, so a cloned or child role carrying `department-admin-manage` is treated as tenant-wide.
    - (R-2) Availability: the new route subjects' grants live only in the seed, so EXISTING environments' tenant admins lose `admin/workflow-assignments` (and the two new admin routes) until a policy migration or reseed.
    - (R-1) The DNA one-latest index counts DISABLED rows while lookups see only ENABLED ones (23505 after disabling).
    - (R-1) The picker with no `departmentId` ignores the default department.
    - (R-1) PATCH `departmentId: null` leaves the markers stale.
    - (R-1) The reserved metadata keys (`documentTemplateOverride`, `workflowTier`, `departmentSource`) are writable through the PATCH and open `metadata`.
    - (R-1, plausible) A missing `workflowTier` marker on older consultations.
    - (R-1) A first membership is not auto-promoted to default, so a single-department doctor gets `DEPARTMENT_REQUIRED`.
    - (R-3) Undocumented 400s and 409; no deprecation-register entries; the sync DNA behaviour change is not announced.
    - (R-4) The `DEPARTMENT_ADMIN` department checklist uses the working tenant, not the target tenant.
  - **Low:**
    - SDK error-helper and type alignment.
    - Department-admin reads are not scoped to their departments.
    - The sync text-proxy department source.
    - Race wrappers.
    - The edit-capture diff lacks `laneSlug`.
    - The a11y live regions, Label-in-Name, the drawer footer, `required`.
- 2026-10-31 — **W4 fix wave merged** into `dev-2.3` in the order F-C → F-B → F-A → F-D → F-E (merge commits on top of `871b69c0b`, no conflicts).
  - **Lanes:**
    - F-C `06da62a75` — C1–C4: the department-admin limit is decided by policy reach, not the role name; `departmentIds` are accepted only on department-admin assignments; template-assignment reads are scoped; privilege is checked before membership.
    - F-B `04fa7d128` — B1–B8.
    - F-A `e27b95b7e` — A1–A8: every DNA path goes through the AC-9 chain, and activating a house style is a transaction that answers 409 `HOUSE_STYLE_ACTIVATION_CONFLICT`.
    - F-D `4a397acfc` — D1–D9: the OpenAPI 400s and 409, deprecations (removal in R5), the changeset, SDK error helpers.
    - F-E `6f300bd41` — E1–E10. E1 is partial: the console asks the user to switch the working tenant first.
  - **Follow-ups** (`95fe179ee`):
    - The `PATCH consultations/:id` DTO documents `departmentId: null` (nullable) and drops the service's cast.
    - `EncounterRefinalizeService` is wired with the writing-style resolver and the house-style repository, so refinalize redaction follows the tier chain.
    - The zero-row table's edit-capture row now records the deliberate W4 B6 change: with no rows, the diff keys on the generation-path template (the workflow's visit-branch template), not the tenant default.
    - Each has a RED-then-GREEN test.
  - **Artifacts** regenerated (`22e85b8e9`). The route manifest is unchanged. `api:openapi:check`, `api:portal:check` and `gen:admin:check` all report no drift. A prettier fix on the F-D controller edit is `68302ec35`.
  - **Security re-review** (R-2 lens):
    - No cross-tenant leak. C1–C4 are closed (cloned or child roles, mixed policies, `excludedPolicies`, empty `departmentIds`, a foreign department).
    - Department-admin reads and writes are scoped on every route. The existence-before-privilege ordering is correct. PATCH `departmentId` keeps the membership check and the OPEN-only rule. The migration grants match the seed.
    - **One finding, fixed** (`7e05f7d82`, RED → GREEN): `workflowSelection` was writable through PATCH or open `metadata`, which let a clinician steer the note template, the realtime lane and ASR to a workflow outside the department's set, bypassing `WORKFLOW_NOT_IN_DEPARTMENT`. `workflowSelection` and `governingEngine` are now server-owned markers, stripped from caller metadata. The server writes them directly on the entity, so dispatch is unaffected.
    - **Low residuals, recorded:**
      - with the department resolver unwired, PATCH `null` while OPEN clears the department;
      - a tenant-owned role already named `DEPARTMENT_ADMIN` would receive the policy link (role names are globally unique);
      - `visitType` is still client-writable through metadata (pre-existing).
  - **Gates after the merge:**
    - API 5561 passed (5 skipped). Domains 2162 passed. vox 3539 passed. vox-node 916 passed.
    - Console: 5727 passed, 1 failed, an axe test in `ai-providers` that passes alone (load flake; the wave did not touch that feature).
    - Applications: 21938 passed, 11 failed:
      - 10 in `turn-contract.e2e-r20.task1092-w6b.test.ts`. Pre-existing: TASK-1106 (`804246cc9`, already in the base) reworked the seed section keys, and the test still reads `treatment_history_response`. None of that test's inputs changed in this wave.
      - 1 in `realtime-executor.test.ts`, which passes alone.
    - The consultation suites rerun after the marker fix: green except that same TASK-1106 file.
    - Lint: no errors and no new warnings in the touched packages.
  - **E2e** (`RESET_DB=false`, test stack): task-1102 T12 + T13, the task-776 authz matrix and task-933 gave 62 passed, 1 skipped (`apps/stt` not running), 1 failed. The failure is task-933's governing-run check: every `WorkflowRun` ends `RUN_START_FAILED` because no harness or worker runs in the test stack, so no `governingEngine` marker is stamped. The right department workflow (`arcaai-gen-consultation`) was chosen. This is an environment limit, not a regression.
  - The test DB is built with `db push`, so it carries no hand-written partial indexes. The R-1 DNA index fix is covered by the shadow-DB migration test only.
  - **Open follow-ups:**
    - E1 full fix: a per-request tenant in `src/server/hope-proxy.ts` plus a tenant-keyed department catalog.
    - Resolve with an in-scope department and an out-of-scope doctor shows that doctor's general binding.
    - The live-lane cascade has no visit-type selector.
    - Fix the TASK-1106 / TASK-1092 section-key test.
    - Wave 2 (AC-19) and wave 3 (AC-20).
    - The ArcaAI example DEPARTMENT_ADMIN seed.
- 2026-10-31 — Landing verification after the W4 merge:
  - **Full API e2e** against the test gateway: 1520 passed, 4 failed. Two were older specs written before the OD-11 department rules. `task-635-live-agent-lineage` sent the tenant's first department (now 400 `DEPARTMENT_NOT_ASSIGNED`), so it now uses the caller's primary membership from `GET users/me/departments`. `task-658-context-schema-plane` asserted a department-less probe, which AC-10 makes unreachable for a seeded clinician, so it now asserts that the probe's department carries no department-default schema. Both specs re-run green (17 passed). The other two failures are the test stack: `agentic-policy` C (`PROMPT_SCREENING_UNAVAILABLE`, no guardrail) and `task-933` (no harness).
  - **Console pass** (super admin on Global, seeded doctor), both themes, axe WCAG 2.2 AA: Document Templates (catalog, assignments, binding drawer, resolve preview), Departments, DNA writing styles (house styles), Workflow Assignments (set panel), Account, My DNA Writing Style, and Consultation Scribe (note personalization). A department binding was created, resolved ("Department binding — chosen here") and removed through the UI.
  - **Fixed:** the house-style drawer's empty, optional redaction-rules editor showed "Invalid JSON — line 1, column 1" before any input; it now passes an empty-is-valid validator (test pinned). Two in-text links in the department prompt-config panel (House styles, Workflow Studio) were colour-only (axe `link-in-text-block`, 1.82:1); they are now underlined.
  - **Consultation Scribe layout (fixed, owner go-ahead):** the note-personalization panel was a fixed 201px strip that left the case-note body 73px at 1280×800. The provenance chips are now a one-line, truncated summary (full text on hover), and the department and template controls sit behind a "Change" disclosure (`aria-expanded`/`aria-controls`), collapsed by default; an unsent template pick shows as a summary badge. Measured at 1280×800: panel 71px, note body 203px; axe 0 in both states.
- 2026-10-31 — Owner confirmed completion; status → Completed. BUG-032 closed in the same commit. Re-ran `agentic-policy` and `task-933` with guardrail, harness and text up: still 503, because prompt screening and note generation need an LLM (LM Studio not running locally) and `task-933` also needs STT (:8961) and a harness worker — environment, not code. Archive move waits for the next archive sweep (`docs/archive/**` is off-limits this sprint).
