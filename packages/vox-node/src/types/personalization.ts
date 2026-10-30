/**
 * TASK-1102 — tiered personalization: the tier vocabulary, error codes and read models.
 *
 * Re-exported from `@arcaai/types` (a `devDependency` the build inlines, see `tsup.config.ts`), so
 * the gateway, the console and both SDKs share one definition.
 */

export { PERSONALIZATION_ERROR_CODES, isPersonalizationErrorCode } from '@arcaai/types';
export type {
  MyDocumentTemplateAssignment,
  PersonalizationErrorCode,
  ResolvedConsultationTemplateView,
  SelectableConsultationWorkflow,
  SelectableDocumentTemplate,
  SelectableDocumentTemplateList,
  SelectableDocumentTemplateTier,
  TierResolvedFrom,
  TierResolvedVia,
  WritingStyleProvenance,
} from '@arcaai/types';

import type { SelectableConsultationWorkflow } from '@arcaai/types';

/** `GET /api/v1/consultations/workflows`. An empty `data` is a real answer: the tenant authored none. */
export interface SelectableConsultationWorkflowList {
  data: SelectableConsultationWorkflow[];
}

/**
 * The visit type of a binding. The server accepts `new-visit` and `revisit` (aliases too) and
 * `any` for the binding that applies to every visit type; `''` (how the response spells "any") is
 * accepted here and sent as `any`.
 */
export type DocumentTemplateVisitTypeKey = 'new-visit' | 'revisit' | 'any' | '' | (string & Record<never, never>);
