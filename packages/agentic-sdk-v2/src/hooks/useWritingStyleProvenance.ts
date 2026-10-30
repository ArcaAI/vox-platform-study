/**
 * @arcaai/vox - useWritingStyleProvenance Hook (TASK-1102)
 *
 * "Which DNA writing-style profile applies to this consultation?" — `GET /consultations/:id/writing-style`.
 *
 * The answer is PROVENANCE ONLY: the tier that supplied the profile (`resolvedFrom`: doctor /
 * department / tenant / none), its kind (`doctor` report or `house` style) and id, and whether its
 * style text and its redaction rules would be applied. The text and the rules themselves are PHI-derived and
 * never leave the gateway, so there is nothing here to render beyond a label.
 *
 * Fail-open: reads never throw; `null` means "unknown", which is not the same as
 * `{ resolvedFrom: 'none' }` ("asked, and nothing applies").
 */

import { useCallback, useEffect, useState } from 'react';
import type { WritingStyleProvenance } from '@arcaai/types';
import { useAgenticStore, selectConsultation } from '../store';
import { useApiOperation } from './useApiOperation';
import { CONSULTATION_ENDPOINTS } from '../core/constants';

export interface UseWritingStyleProvenanceReturn {
  /** The provenance, or `null` before the read resolves, after one fails, or with no consultation. */
  provenance: WritingStyleProvenance | null;
  isLoading: boolean;
  error: Error | null;
  /** Re-read. Resolves to `null` rather than rejecting when the read fails. */
  refresh: () => Promise<WritingStyleProvenance | null>;
}

/** @param consultationId Defaults to the session's current consultation. */
export function useWritingStyleProvenance(consultationId?: string): UseWritingStyleProvenanceReturn {
  const { execute, isLoading, error } = useApiOperation('useWritingStyleProvenance');
  const sessionConsultation = useAgenticStore(selectConsultation);
  const targetId = consultationId ?? sessionConsultation?.id;

  const [provenance, setProvenance] = useState<WritingStyleProvenance | null>(null);

  const refresh = useCallback(async (): Promise<WritingStyleProvenance | null> => {
    if (!targetId) {
      setProvenance(null);
      return null;
    }
    try {
      return await execute<WritingStyleProvenance>('getWritingStyleProvenance', async (client) => {
        const data = await client.get<WritingStyleProvenance>(CONSULTATION_ENDPOINTS.WRITING_STYLE(targetId));
        setProvenance(data);
        return data;
      });
    } catch {
      setProvenance(null);
      return null;
    }
  }, [execute, targetId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { provenance, isLoading, error, refresh };
}
