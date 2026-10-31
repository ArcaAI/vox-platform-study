'use client';

/**
 * TASK-1111 — the coverage of the note on screen (business plane): what the harness's coverage
 * check left unresolved, or that it did not run (`unchecked`). The gap text is patient data; the
 * gateway audits the read with counts only.
 */

import { useQuery } from '@tanstack/react-query';
import { GatewayError, getJson } from '@/shared/api';
import { playgroundConsultationKeys } from './keys';

export type NoteCoverageStatus = 'complete' | 'gaps' | 'unchecked';

export interface NoteCoverageGap {
  kind: string;
  category: 'allergy' | 'medication' | 'vital' | 'other';
  safetyCritical: boolean;
  sectionKey: string | null;
  sectionTitle: string | null;
  detail: string;
  source: string | null;
}

export interface NoteCoverage {
  noteId: string;
  consultationId: string;
  encounterSeq: number | null;
  available: boolean;
  /** `null` when no coverage report was stored for the note. */
  status: NoteCoverageStatus | null;
  reviewRequired: boolean;
  counts: { total: number; safetyCritical: number };
  /** Safety-critical first, then in the note's section order (the gateway's order). */
  gaps: NoteCoverageGap[];
}

/** The note's coverage — null when the gateway has none for it (404). */
export async function getNoteCoverage(consultationId: string, noteId: string): Promise<NoteCoverage | null> {
  try {
    return await getJson<NoteCoverage>(`consultations/${encodeURIComponent(consultationId)}/notes/${encodeURIComponent(noteId)}/coverage-gaps`);
  } catch (error) {
    if (error instanceof GatewayError && error.isNotFound) return null;
    throw error;
  }
}

/** Keyed on the note's version: a regenerate or a re-finalisation rewrites the coverage. */
export function useNoteCoverage(consultationId: string | null, noteId: string | null, version: number | undefined) {
  return useQuery({
    queryKey: playgroundConsultationKeys.noteCoverage(consultationId ?? 'none', noteId ?? 'none', version ?? 0),
    queryFn: () => getNoteCoverage(consultationId as string, noteId as string),
    enabled: !!consultationId && !!noteId,
  });
}
