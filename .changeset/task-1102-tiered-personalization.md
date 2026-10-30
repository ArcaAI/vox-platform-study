---
'@arcaai/vox-node': minor
'@arcaai/vox': minor
'@arcaai/types': minor
---

Tiered personalization (TASK-1102): the document template and the writing style of a note are chosen per consultation by one tier chain (doctor, department, tenant, default), and a department has its own workflow set.

`@arcaai/vox-node`: `consultations.open` takes `documentTemplateSlug`; `handle.generateSummary({ documentTemplateSlug })` sets (string), clears (`null`) or keeps (absent) the sticky choice; `handle.documentTemplate()`, `.selectableDocumentTemplates()` and `.writingStyle()` read the resolution; `consultations.listWorkflows({ departmentId })` returns each workflow with `tier` and `isDefault`; the new `hope.documentTemplates` resource has `listSelectable()` and `preferences.list/get/set/clear` (a service account must name `clinicianUserId`: `ClinicianRequiredError`). `isPersonalizationError(e, code?)` narrows the new 400/403/409 codes. `GenerateSummaryRequest.template` and `dnaStyleId` are deprecated and ignored.

`@arcaai/vox`: `session.open` and `generateSummaryAsync` take `documentTemplateSlug`; new hooks `useDocumentTemplateResolution`, `useWritingStyleProvenance` and `useDocumentTemplatePreferences`; `useSelectableConsultationWorkflows({ departmentId })` exposes `tier`, `isDefault` and `defaultWorkflow`.

`@arcaai/types`: `TierResolvedFrom`, `TierResolvedVia`, `PersonalizationErrorCode` (+ `PERSONALIZATION_ERROR_CODES`), `ResolvedConsultationTemplateView`, `WritingStyleProvenance` and the selectable-template and binding shapes.
