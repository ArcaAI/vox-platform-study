/**
 * TASK-1075 item 4 — the allergy section OWNS the allergies the transcript states.
 *
 * e2e r4 L2 encounter 1: the live draft carried the clinic's "Allergies include allopurinol …" in the
 * allergy section and never the spoken "I am allergic to penicillin. It gives me a rash" — the model
 * treated the section as already answered. An allergy is a safety fact, so the rule is deterministic:
 * when the transcript states an allergy the template's allergy section (the first section whose key or
 * title names allergies) does not name, the turn writes `Allergy stated today: <agent> (<reaction>).`
 * there. Nothing is written once the section names the agent, so the rule converges in one turn.
 *
 * Narrow by construction: `allergic to <agent>` / `allergy to <agent>`, one-word agents, never a
 * question word ("any", "anything", "medicines") and never a denial ("not allergic to …").
 */

const ALLERGY_SECTION = /allerg/;
const STATED_ALLERGY = /(?<![a-z])(?:allergic|allergy) to (?<agent>[a-z][a-z0-9-]{2,})/gi;
const DENIAL = /(?:\bnot|n't|\bnever|\bno)\s+(?:\w+\s+){0,2}$/i;
const NOT_AN_AGENT: ReadonlySet<string> = new Set(
  'any anything something medicine medicines medication medications drug drugs food foods it them that this these those which what'.split(' '),
);
const REACTION =
  /^[^.?!]{0,40}?\b(?:gives?|gave|causes?|caused|gets?|got|develops?|developed)\s+(?:me|him|her|them)?\s*(?:a |an )?(?<reaction>[a-z]{3,})/i;
const NOT_A_REACTION: ReadonlySet<string> = new Set('the reaction problem problems trouble'.split(' '));

export interface StatedAllergy {
  readonly agent: string;
  readonly reaction?: string;
}

/** Every allergy `transcript` states, first statement of each agent, in order. */
export function allergiesStatedIn(transcript: string): StatedAllergy[] {
  const out: StatedAllergy[] = [];
  STATED_ALLERGY.lastIndex = 0;
  for (let match = STATED_ALLERGY.exec(transcript); match; match = STATED_ALLERGY.exec(transcript)) {
    const agent = match.groups!.agent!.toLowerCase();
    if (NOT_AN_AGENT.has(agent) || out.some((stated) => stated.agent === agent)) continue;
    if (DENIAL.test(transcript.slice(Math.max(0, match.index - 24), match.index))) continue;
    const after = transcript.slice(match.index + match[0].length, match.index + match[0].length + 80).replace(/^\s*[.,;]\s*/, ' ');
    const reaction = REACTION.exec(after)?.groups?.reaction?.toLowerCase();
    out.push({ agent, ...(reaction && !NOT_A_REACTION.has(reaction) ? { reaction } : {}) });
  }
  return out;
}

/** The key of the template's allergy section, or `undefined` when no section names allergies. */
export function allergySectionKey(sectionKeys: readonly string[], titles: ReadonlyMap<string, string>): string | undefined {
  return sectionKeys.find((key) => ALLERGY_SECTION.test(`${key} ${titles.get(key) ?? ''}`.toLowerCase()));
}

/** The line to add to a section holding `body`, or `null` when it names every stated allergy. */
export function missingAllergyLine(body: string, transcript: string): string | null {
  const held = body.toLowerCase();
  const missing = allergiesStatedIn(transcript).filter((stated) => !held.includes(stated.agent));
  if (missing.length === 0) return null;
  return `Allergy stated today: ${missing.map((stated) => (stated.reaction ? `${stated.agent} (${stated.reaction})` : stated.agent)).join('; ')}.`;
}
