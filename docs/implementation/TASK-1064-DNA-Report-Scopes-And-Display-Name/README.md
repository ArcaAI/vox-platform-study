# TASK-1064 — DNA writing-style report scopes (user / department / tenant) + display name

| | |
|---|---|
| Status | Pending — plan awaiting owner go on the OD round below |
| Type | feature (full stack: database → domain → services → API → admin console) |
| Branch | `dev-2.2` |
| Opened | 2026-10-11 |

## 1. Requirement Analysis

Owner request, 2026-10-11:

1. Every DNA writing-style report shows a computed name
   `<TENANT>_<DEPARTMENT>_<USER if any>_<yy.MM.dd>`:
   a department-wide report is `TENANT_MED_26.10.01`, and a personal report is `TENANT_MED_USER_26.10.01`.
2. **New: department-wide reports** (one style for every user in a department) and a
   **tenant-wide default report** (for every user in the tenant).
3. **Runtime priority:** the user's personal report, then the department-wide report, then the tenant-wide default report.

Owner decisions already taken on the display name (2026-10-11, "go with your suggestions"):

| # | Decision |
|---|---|
| D1 | The department-wide report is IN scope for this ticket (owner extended D1) |
| D2 | A personal report's department is the doctor's PRIMARY department (`UserDepartment.isPrimary`), else the first, else `NODEPT` |
| D3 | Tenant = `Tenant.key`, department = `Department.code` (fallback `name`), user = `username`. All upper case; any character outside `[A-Z0-9]` becomes `-` |
| D4 | Date = report `createdAt` in UTC, `yy.MM.dd` |
| D5 | The name is computed and read-only. It is never stored and never editable |

## 2. Current State Evaluation (scouted 2026-10-11)

- **The schema is per-doctor only.** `DnaWritingStyleReport.doctorId` is NOT NULL with a `User` FK
  (`packages/database/src/prisma/db_main/dna-writing-style.prisma:16-17`). It has no department or scope column.
  "Default" means `isLatest` per doctor (`setDefaultReport`, `dna-writing-style.service.ts:1033-1066`).
- **Runtime reads fall into two families:**
  - Doctor-keyed, via `findLatestForDoctor`: `getEffectiveStyleText` (`dna-writing-style.service.ts:775`), live documentation
    (`live-documentation.service.ts:8986`), the consultation read model (`consultation-read-model.assembler.ts:101`), the event
    handler (`consultation-event.handler.ts:777`), refinalize (`refinalize-start-context.ts:27`), and harness redaction rules
    (`harness-internal.service.ts:3128`).
  - Explicit `dnaStyleId`, carried by the caller: prompt assembly (`prompt-assembly.service.ts:957`), harness
    (`harness-internal.service.ts:3107`), pre-summary (`pre-summary.processor.ts:511`), summary (`summary.service.ts:567`),
    and the text proxy (`text-proxy.controller.ts:1519`).
- **Generation** (`dna-writing-style.processor.ts`) builds a corpus from one doctor's final summaries plus memory samples (`:282-290`),
  then demotes that doctor's previous latest (`:522`). The weekly scheduler iterates the doctor-latest rows (`dna-regeneration.scheduler.ts:223`).
- **Identifiers:** `Tenant.key` is unique (`tenant.prisma:9`). `Department.code` is optional but unique per tenant (`department.prisma:14,49`).
  `UserDepartment.isPrimary` exists (`user.prisma:335`).
- **Content vs configuration:** these reports are tenant-owned data. All three tiers live INSIDE the request tenant, so this is
  not the tenant → SYSTEM configuration cascade, and nothing is read from SYSTEM or Global (`00-project-context.md`).
- **Seen in passing, out of scope:** the console text at `dna-writing-styles-screen.tsx:167` names `POST /generate/:doctorId`, a route that does not exist.

## 3. Open Decisions (OD round — need owner answers before code)

| # | Question | Recommendation |
|---|---|---|
| OD-1 | "Default tenant report for all tenant": one tenant's own default for all of ITS users, or ONE platform report shared by EVERY tenant? | **Per tenant.** A platform-wide report would carry one customer's clinicians' writing into other tenants: PHI-adjacent content leaking across tenants, and a SYSTEM content read that the content rule forbids |
| OD-2 | When a doctor has opted out of DNA (or the tenant has), do the department and tenant reports still apply to them? | **No.** The existing tenant/department/doctor gate vetoes ALL tiers, so opting out means no style at all |
| OD-3 | Which department chooses the department tier at runtime? | The **consultation's** `departmentId`. If it has none, the doctor's primary department. If neither exists, skip to the tenant tier |
| OD-4 | Corpus for a department or tenant report | The pooled final summaries and memory samples of member doctors who have NOT opted out, capped per doctor (default 20, so one prolific doctor cannot dominate), reusing the existing `maxSamples` knob |
| OD-5 | Who may generate, edit or set default on department and tenant reports? | TENANT_ADMIN of that tenant or SUPER_ADMIN, through a new admin route. Clinicians keep only their personal report |
| OD-6 | Redaction rules on department and tenant reports | **Not supported.** Rules stay personal. At runtime the user's own rules apply whichever tier the style text came from |
| OD-7 | Explicit `dnaStyleId` (prompt assembly / harness / summary / text proxy) | Keep honouring an explicit id, but validate it belongs to the caller's cascade: own, own department, or own tenant (404 otherwise). When the id is absent, resolve through the cascade |
| OD-8 | Does weekly regeneration include department and tenant reports? | Yes. The scheduler adds one job per enabled department/tenant latest row, with job ids `dna-regen:<tenant>:dept:<id>:<week>` / `…:tenant:<week>` |
| OD-9 | Name of a tenant-wide report | `TENANT_26.10.01` (no department part, no user part) |

## 4. Implementation Plan

### 4.1 Database (`packages/database`)
- New enum `DnaReportScope { USER DEPARTMENT TENANT }` in `enums.prisma`.
- `DnaWritingStyleReport` changes:
  - add `scope DnaReportScope @default(USER)` and `departmentId String?` (plain id, indexed);
  - make `doctorId String?` (the relation becomes optional);
  - add `@@index([tenantId, scope, departmentId, isLatest])`.
- Migration `task_1064_dna_report_scopes`, authored on a shadow DB per `02-database-prisma.md`:
  - add the columns;
  - add a CHECK constraint: USER ⇒ `doctorId` NOT NULL; DEPARTMENT ⇒ `departmentId` NOT NULL and `doctorId` NULL; TENANT ⇒ both NULL;
  - backfill USER rows' `departmentId` from the doctor's primary department (it is a snapshot; it feeds the report name only);
  - add partial unique indexes so there is at most one `isLatest` row per (tenant, scope target).

### 4.2 Domain (`packages/domains`)
- Hand-edit the entity, factory and mapper for `scope` / `departmentId` and the nullable `doctorId`, keeping the `_version` strip.
  Run `gen:model`, `gen:entity` and `gen:factory` until both checks pass.
- Repository: add `findLatestForDepartment(departmentId)` and `findLatestForTenant()`.
  Change `findLatestForDoctor` to filter `scope: USER` explicitly.

### 4.3 Services (`packages/applications`)
- `DnaReportResolver.resolveEffective({ doctorId, departmentId? })` → `{ report, tier } | null`. It applies the gate (OD-2),
  then tries USER, then DEPARTMENT (OD-3), then TENANT.
- Replace every doctor-keyed `findLatestForDoctor` consumer from §2 with the resolver.
  Validate explicit ids on the explicit-id paths (OD-7).
- `DnaReportNameBuilder.build(report, { tenantKey, departmentCode, username })` is pure and unit-tested (D2–D4, OD-9).
  The DTO mapper adds `displayName`, `scope`, `departmentId` and `departmentName` to `DnaReportResponse`.
  `tier` is added to the summary's DNA provenance.
- Processor: a scope-aware corpus (OD-4); "demote previous latest" is scoped to the same target; usage records are tagged with the scope.
- Scheduler: department and tenant regeneration jobs (OD-8).

### 4.4 API (`apps/api`)
- `POST admin/dna-writing-styles/generate` takes `{ scope: 'DEPARTMENT' | 'TENANT', departmentId? }`.
  Also add `GET admin/dna-writing-styles/scoped` and `PATCH admin/dna-writing-styles/:reportId[/default]` for scoped rows (OD-5).
  Each route gets `@ForbidApiKey()`, a service-account scope, `@CanManage('DnaWritingStyleReport')`,
  an `AUTH-NOTE` for the TENANT_ADMIN check, and 404 for another tenant's report.
- Regenerate all five artifacts: route manifest, openapi, portal and `vox-node gen:admin`.

### 4.5 Admin console (`apps/admin-console`)
- Show `displayName` as the report title wherever a report appears: the admin list, doctor detail, and the playground "My reports" card.
  The id and date stay as secondary text, in `font-mono`.
- A new "Department & tenant reports" tab on `/dna-writing-styles`. It lists scoped reports (name, scope badge, date, current version),
  has a generate dialog with a scope picker and a department picker, and offers view/edit through `DetailDrawer`.
- The playground shows which tier the user's notes use ("Using: TENANT_MED_26.10.01 (department)").

### 4.6 TDD test list (red first)
1. Name builder: personal, department, tenant, no department (`NODEPT`), sanitised characters, UTC date across a day boundary.
2. Resolver: user wins; department when there is no user report; tenant when there is no department report; null when none; gate off ⇒ null even when department/tenant rows exist; consultation department beats primary department.
3. Explicit-id validation: another department's report ⇒ 404; another tenant's report ⇒ 404.
4. Processor: department corpus pools members, excludes opted-out doctors, applies the per-doctor cap; scoped demotion leaves other scopes' latest rows alone.
5. Scheduler: emits department and tenant jobs with the new ids.
6. Controller: TENANT_ADMIN allowed; clinician 403; another tenant 404; API key 403.
7. Repository/migration: the CHECK constraint rejects invalid scope/target combinations.
8. Console: titles render `displayName`; the scoped tab's generate dialog sends the right body; axe scan clean.
9. E2E: `dna-scoped-reports-cross-tenant.spec.ts`.

### 4.7 Execution
Three lanes, each in its own worktree from `dev-2.2`, after the orchestrator lands the DB + domain layer:
(A) services + processor/scheduler, (B) API + artifacts (after A), (C) console (against the frozen DTO).
Lanes run only their own tests. The orchestrator runs the full gates once, after the merge.

## 5. Implementation Summary
_Not started._

## 6. Change History
| Date | Change |
|---|---|
| 2026-10-11 | Ticket opened. Scouting done, plan and OD round written |
