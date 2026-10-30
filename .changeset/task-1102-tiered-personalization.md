---
'@arcaai/vox-node': minor
'@arcaai/vox': minor
'@arcaai/types': minor
---

Tiered personalization (TASK-1102): the document template and the writing style of a note are chosen per consultation by one tier chain (doctor, department, tenant, default), and a department has its own workflow set.

`@arcaai/vox-node`: `consultations.open` takes `documentTemplateSlug`; `handle.generateSummary({ documentTemplateSlug })` sets (string), clears (`null`) or keeps (absent) the sticky choice; `handle.documentTemplate()`, `.selectableDocumentTemplates()` and `.writingStyle()` read the resolution; `consultations.listWorkflows({ departmentId })` returns each workflow with `tier` and `isDefault`; the new `hope.documentTemplates` resource has `listSelectable()` and `preferences.list/get/set/clear` (a service account must name `clinicianUserId`: `ClinicianRequiredError`). `isPersonalizationError(e, code?)` narrows the new 400/403/409 codes. `GenerateSummaryRequest.template` and `dnaStyleId` are deprecated and ignored.

`@arcaai/vox`: `session.open` and `generateSummaryAsync` take `documentTemplateSlug`; new hooks `useDocumentTemplateResolution`, `useWritingStyleProvenance` and `useDocumentTemplatePreferences`; `useSelectableConsultationWorkflows({ departmentId })` exposes `tier`, `isDefault` and `defaultWorkflow`.

`@arcaai/types`: `TierResolvedFrom`, `TierResolvedVia`, `PersonalizationErrorCode` (+ `PERSONALIZATION_ERROR_CODES`), `ResolvedConsultationTemplateView`, `WritingStyleProvenance` and the selectable-template and binding shapes.

`@arcaai/vox`: `isPersonalizationError(e, code?)` reads the gateway code from `error.context.code` (`error.code` is the status bucket). `@arcaai/vox-node`: `isPersonalizationError` also recognises the local `ClinicianRequiredError`. `SelectableConsultationWorkflow.isTenantDefault` is `@deprecated` (use `isDefault`). DNA report and ingest types gain an optional `departmentId`.

Gateway behaviour changes:

- `POST consultations/open` has new 400s: `DEPARTMENT_NOT_ASSIGNED`, `DEPARTMENT_REQUIRED`, `WORKFLOW_NOT_IN_DEPARTMENT`, `TEMPLATE_NOT_SELECTABLE`.
- `PATCH consultations/:id` answers 409 `DEPARTMENT_FIXED_AT_OPEN` (and the department-change 400s): the department is fixed at open.
- Synchronous text generation now applies the tier writing style without a style id.
- Deprecated and ignored: `dnaStyleId` / `dna_writing_style_id` (summary, pre-summary, sync text), the legacy `template`, `isTenantDefault` on the workflow picker, and `Department.dnaWritingStylePromptId` (also on `DepartmentResponse`). See `docs/operations/deprecation-register.md` section TASK-1102.
- `GET consultations/workflows` now admits service accounts holding `svc:consultation:session:write`.
- New response fields: `scopeOverrides`, `departmentId` on DNA reports, `matchedDepartmentId`.
