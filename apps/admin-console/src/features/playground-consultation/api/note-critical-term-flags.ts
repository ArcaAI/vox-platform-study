'use client';

/**
 * TASK-1124 — the flags of the note on screen (business plane): which lines cite a flagged transcript
 * segment or state a side their citations contradict. Flags describe the text and never change it.
 * The lines and spans are patient data; the gateway audits the read with counts only.
 */

import { useQuery } from '@tanstack/react-query';
import { GatewayError, getJson } from '@/shared/api';
import { playgroundConsultationKeys } from './keys';

export interface NoteCriticalTermFlag {
  source: 'transcript' | 'laterality';
  kind: string;
  reason: string;
  text: string;
  label: string;
}

export interface NoteFlaggedLine {
  lineIndex: number;
  line: string;
  flags: NoteCriticalTermFlag[];
}

export interface NoteCriticalTermFlags {
  noteId: string;
  consultationId: string;
  available: boolean;
  counts: { flaggedLines: number; flags: number; transcriptFlags: number };
  lines: NoteFlaggedLine[];
}

/** The note's flags — null when the gateway has no such note (404). */
export async function getNoteCriticalTermFlags(consultationId: string, noteId: string): Promise<NoteCriticalTermFlags | null> {
  try {
    return await getJson<NoteCriticalTermFlags>(
      `consultations/${encodeURIComponent(consultationId)}/notes/${encodeURIComponent(noteId)}/critical-term-flags`,
    );
  } catch (error) {
    if (error instanceof GatewayError && error.isNotFound) return null;
    throw error;
  }
}

/** Keyed on the note's version: a regenerate writes new lines. The transcript count moves with new finals, so a live screen invalidates it. */
export function useNoteCriticalTermFlags(consultationId: string | null, noteId: string | null, version: number | undefined) {
  return useQuery({
    queryKey: playgroundConsultationKeys.noteCriticalTermFlags(consultationId ?? 'none', noteId ?? 'none', version ?? 0),
    queryFn: () => getNoteCriticalTermFlags(consultationId as string, noteId as string),
    enabled: !!consultationId && !!noteId,
  });
}
