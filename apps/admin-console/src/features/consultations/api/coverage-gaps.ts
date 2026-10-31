'use client';

/**
 * A generated note's coverage gaps (admin plane): what the coverage check left unresolved, ranked
 * safety-critical first. The content is patient data and the read is audited by the gateway.
 */

import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { consultationKeys } from './keys';

export type CoverageGapCategory = 'allergy' | 'medication' | 'vital' | 'other';

export interface NoteCoverageGap {
  kind: string;
  category: CoverageGapCategory;
  safetyCritical: boolean;
  sectionKey: string | null;
  sectionTitle: string | null;
  detail: string;
  source: string | null;
}

export interface NoteCoverageGaps {
  noteId: string;
  consultationId: string;
  encounterSeq: number | null;
  available: boolean;
  /** TASK-1111 — the stored report's status; `null` when none was stored. */
  status: 'complete' | 'gaps' | 'unchecked' | null;
  reviewRequired: boolean;
  counts: { total: number; safetyCritical: number };
  gaps: NoteCoverageGap[];
}

export function getNoteCoverageGaps(consultationId: string, noteId: string): Promise<NoteCoverageGaps> {
  return getJson(`admin/consultations/${encodeURIComponent(consultationId)}/notes/${encodeURIComponent(noteId)}/coverage-gaps`);
}

export function useNoteCoverageGaps(consultationId: string, noteId: string) {
  return useQuery({
    queryKey: consultationKeys.noteCoverageGaps(consultationId, noteId),
    queryFn: () => getNoteCoverageGaps(consultationId, noteId),
    enabled: !!consultationId && !!noteId,
  });
}
