/**
 * @arcaai/vox - useDocumentTemplateResolution Hook (TASK-1102)
 *
 * "Which document template will this note use, and what may the doctor choose instead?"
 *
 *   * `resolved` — `GET /consultations/:id/document-template`: the template a write would use now,
 *     with its provenance (`resolvedFrom` tier, `resolvedVia` how, the visit type that matched).
 *   * `selectable` — `GET /consultations/:id/document-templates/selectable`: the allowed set for
 *     `generateSummaryAsync({ documentTemplateSlug })`, each entry with its `tier`. Before a
 *     consultation exists (a picker on the open screen) it falls back to the tenant set,
 *     `GET /tenants/me/document-templates`, which is what `session.open({ documentTemplateSlug })`
 *     accepts.
 *
 * ## Fail-open, never fail-inventive
 *
 * A template picker must not break a consultation screen, so reads never throw. But a failed read
 * must not manufacture an answer: `null` means "could not ask", and stays distinct from `[]`
 * ("asked, and nothing is selectable").
 */

import { useCallback, useEffect, useState } from 'react';
import type { ResolvedConsultationTemplateView, SelectableDocumentTemplate, SelectableDocumentTemplateList } from '@arcaai/types';
import { useAgenticStore, selectConsultation } from '../store';
import { useApiOperation } from './useApiOperation';
import { CONSULTATION_ENDPOINTS, DOCUMENT_TEMPLATE_ENDPOINTS } from '../core/constants';

export interface UseDocumentTemplateResolutionReturn {
  /** The resolved template with provenance, or `null` before the read resolves, after one fails, or with no consultation. */
  resolved: ResolvedConsultationTemplateView | null;
  /** The templates that may be chosen explicitly, or `null` when unknown. */
  selectable: SelectableDocumentTemplate[] | null;
  /** The current sticky choice (`null` when none, or unknown). */
  overrideSlug: string | null;
  isLoading: boolean;
  /** Why the last read failed, if it did. Never thrown at the caller. */
  error: Error | null;
  /** Re-read both. Never rejects. */
  refresh: () => Promise<void>;
}

/** @param consultationId Defaults to the session's current consultation. */
export function useDocumentTemplateResolution(consultationId?: string): UseDocumentTemplateResolutionReturn {
  const { execute, isLoading, error } = useApiOperation('useDocumentTemplateResolution');
  const sessionConsultation = useAgenticStore(selectConsultation);
  const targetId = consultationId ?? sessionConsultation?.id;

  const [resolved, setResolved] = useState<ResolvedConsultationTemplateView | null>(null);
  const [list, setList] = useState<SelectableDocumentTemplateList | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      await execute<void>('getDocumentTemplateResolution', async (client) => {
        if (!targetId) {
          setResolved(null);
          setList(await client.get<SelectableDocumentTemplateList>(DOCUMENT_TEMPLATE_ENDPOINTS.SELECTABLE));
          return;
        }
        const [template, selectable] = await Promise.all([
          client.get<ResolvedConsultationTemplateView>(CONSULTATION_ENDPOINTS.DOCUMENT_TEMPLATE(targetId)),
          client.get<SelectableDocumentTemplateList>(CONSULTATION_ENDPOINTS.SELECTABLE_DOCUMENT_TEMPLATES(targetId)),
        ]);
        setResolved(template);
        setList(selectable);
      });
    } catch {
      // Fail-open: `execute` has recorded the reason on `error`. Unknown stays `null`.
      setResolved(null);
      setList(null);
    }
  }, [execute, targetId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    resolved,
    selectable: Array.isArray(list?.data) ? list.data : null,
    overrideSlug: list?.overrideSlug ?? null,
    isLoading,
    error,
    refresh,
  };
}
