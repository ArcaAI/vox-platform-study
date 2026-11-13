/**
 * TASK-1181 F1 — the English-only wording the seed and the clone-migration script share.
 *
 * ONE place, so the seeded text and `scripts/task-1181-english-only-prompt-migration.ts` cannot
 * drift: the seed builds the NEW bodies from these pieces, and the script derives the OLD bodies
 * (what a tenant clone holds today) by removing exactly these pieces. No imports on purpose.
 */

/** General Medicine running-note body: the old and new carry-forward clause (§5.6, rig arm `gm_fix`). */
export const GM_CARRY_FORWARD_OLD = 'carry that note forward VERBATIM';
export const GM_CARRY_FORWARD_NEW =
  'carry that note forward VERBATIM except for language: any word in it that is not English (Malayalam script, romanised Malayalam, or a bracketed gloss) is replaced by its English meaning';

/** System output-language policy: the paragraph appended to the old body (§5.6). */
export const POLICY_ADDITION =
  'The speech recogniser sometimes writes English words it heard in Malayalam letters (a drug, a dose, a test, a unit). Write those in normal English spelling and numerals, never in Malayalam letters. Never put the original-language word in brackets beside its translation. The finished note contains no Malayalam script at all.';
export const POLICY_ADDITION_SEPARATOR = '\n\n';

/** The OLD General Medicine body, rebuilt from the NEW one. Throws when the new clause is absent. */
export const toOldGeneralMedicineContent = (newContent: string): string => {
  if (!newContent.includes(GM_CARRY_FORWARD_NEW)) throw new Error('General Medicine body does not carry the TASK-1181 clause');
  return newContent.replace(GM_CARRY_FORWARD_NEW, GM_CARRY_FORWARD_OLD);
};

/** The OLD output-language policy body, rebuilt from the NEW one. Throws when the addition is absent. */
export const toOldPolicyContent = (newContent: string): string => {
  const suffix = `${POLICY_ADDITION_SEPARATOR}${POLICY_ADDITION}`;
  if (!newContent.endsWith(suffix)) throw new Error('Output-language policy does not end with the TASK-1181 addition');
  return newContent.slice(0, -suffix.length);
};
