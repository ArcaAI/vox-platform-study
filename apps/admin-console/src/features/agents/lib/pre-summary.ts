/**
 * TASK-1091 — the console's view of a PRE-SUMMARY agent (the ALaaS "Before this visit" panel).
 *
 * The gateway guards a pre-summary agent's output against the allergies its input records state, and
 * streams it line by line. Two facts the test panel needs, mirrored from the applications layer
 * (`services/agent/pre-summary-agents.ts`, `consultation/summary/pre-summary-allergy-guard.ts`):
 *
 *  - WHICH agents are guarded: the platform warm-start slug, or any agent tagged `capability:pre-summary`;
 *  - whether the request's records STATE an allergy — the records are the string values of `variables`
 *    and `context` (never the instruction turn). This is client-derived, and only labels the result: the
 *    guard itself runs on the gateway whatever the console decides.
 */

const PRE_SUMMARY_AGENT_SLUGS: readonly string[] = ['case-notes-pre-summary'];
const PRE_SUMMARY_CAPABILITY_TAG = 'capability:pre-summary';

export function isPreSummaryAgent(agent: { slug: string; tags?: readonly string[] | null }): boolean {
  return PRE_SUMMARY_AGENT_SLUGS.includes(agent.slug) || (agent.tags ?? []).includes(PRE_SUMMARY_CAPABILITY_TAG);
}

/** "Allergy: penicillin (rash)" / "Allergies - sulfa". */
const ALLERGY_HEADED = /\ballerg(?:y|ies)\s*[:\-–]\s*(\S.*)$/i;
/** "allergic to sulfa drugs". */
const ALLERGIC_TO = /\ballergic\s+to\s+\S/i;
/** A value that says there is none. */
const NONE_VALUE = /^(?:nil|none|no\b|not\s+known|unknown|nkda|nka|n\/?a\b|not\s+(?:documented|recorded|stated))/i;
/** A sentence that negates an allergy. */
const NEGATED = /\b(?:no|denies|denied|without|nil)\b[^.;]*\ballerg|\bnkda\b|\bnka\b/i;

function statesAllergy(text: string): boolean {
  return text
    .split(/\n+|(?<=[.;])\s+/)
    .map((sentence) => sentence.trim())
    .some((sentence) => {
      if (!sentence || NEGATED.test(sentence)) return false;
      const headed = ALLERGY_HEADED.exec(sentence);
      if (headed) return !NONE_VALUE.test(headed[1]!.trim());
      return ALLERGIC_TO.test(sentence);
    });
}

/** Whether any record of an invocation body (`variables` / `context` string values) states an allergy. */
export function recordsStateAllergy(body: Record<string, unknown>): boolean {
  for (const root of [body.variables, body.context]) {
    if (root === null || typeof root !== 'object' || Array.isArray(root)) continue;
    for (const value of Object.values(root as Record<string, unknown>)) {
      if (typeof value === 'string' && statesAllergy(value)) return true;
    }
  }
  return false;
}
