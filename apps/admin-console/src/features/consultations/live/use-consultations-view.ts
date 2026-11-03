'use client';

import { parseAsStringLiteral, useQueryState } from 'nuqs';

const viewParser = parseAsStringLiteral(['live'] as const);

/** The Consultations tab, `?view=live`. Absent is All consultations. */
export function useConsultationsView() {
  return useQueryState('view', viewParser);
}
