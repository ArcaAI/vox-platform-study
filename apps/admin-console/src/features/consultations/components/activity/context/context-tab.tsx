'use client';

import { parseAsStringLiteral } from 'nuqs';
import type { ConsultationProcessing, ConsultationStatus, EncounterBlock } from '@arcaai/types';
import type { ItemDetailTab } from '../../../api';

export const contextSectionParser = parseAsStringLiteral(['summary', 'pre', 'case', 'fields', 'attachments'] as const).withDefault('summary');
export type ContextSectionId = 'summary' | 'pre' | 'case' | 'fields' | 'attachments';

export function ContextTab(_props: {
  consultationId: string;
  encounters: EncounterBlock[];
  status: ConsultationStatus | undefined;
  processing: ConsultationProcessing | undefined;
  section: ContextSectionId;
  onSectionChange: (section: ContextSectionId) => void;
  onOpenItem: (itemId: string, options?: { detailTab?: ItemDetailTab; tab?: 'notes' }) => void;
  onOpenRuns: () => void;
  onOpenTimeline: () => void;
}) {
  return null;
}
