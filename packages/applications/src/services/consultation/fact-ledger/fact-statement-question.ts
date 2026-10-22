/**
 * TASK-1092 w5b / w6c (X8) — a ledger statement that is a QUESTION states nothing: the clinician asking
 * "How long does the tightness last?" or "Did you take the aspirin?" is not a reason, a finding or a note
 * on a drug. One predicate for every consumer of a ledger statement (the recap, Recorded Facts).
 */

/** Words that open a sentence the speaker joined onto the previous turn: "And does it go anywhere?". */
const LEADING_CONNECTIVE = /^\s*(?:and|so|but|then|now|okay|ok|alright|right|well)\b[\s,]*/i;
const QUESTION_WORD = /^\s*(?:what|when|where|why|how|which|who|whose|whom)\b/i;
/** An auxiliary opening a sentence, followed by its subject: "Did you …", "Have you …", "Is the …". "Did not …" is a statement. */
const QUESTION_AUXILIARY =
  /^\s*(?:did|do|does|are|is|was|were|have|has|had|can|could|will|would|should|shall|may|might)\s+(?:you|we|i|he|she|they|it|the|your|any|there|this|that|these|those)\b/i;

/** A sentence ending in "?" or opening as one (an interrogative word, or an auxiliary and its subject). */
export function isQuestionStatement(statement: string): boolean {
  const text = statement.trim();
  if (text.endsWith('?')) return true;
  const bare = text.replace(LEADING_CONNECTIVE, '');
  return QUESTION_WORD.test(bare) || QUESTION_AUXILIARY.test(bare);
}
