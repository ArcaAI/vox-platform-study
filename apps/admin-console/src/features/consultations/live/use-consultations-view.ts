'use client';

import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { LIST_SHOW } from '../components/consultations-list-model';

const showParser = parseAsStringLiteral(LIST_SHOW).withDefault('all');

/** The chip, `?show=`. Absent or unknown is All; an old `?view=live` link means nothing and lands there. */
export function useConsultationsShow() {
  return useQueryState('show', showParser);
}
