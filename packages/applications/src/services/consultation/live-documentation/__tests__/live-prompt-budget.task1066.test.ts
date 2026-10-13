/**
 * The live prompt fits a declared per-call budget.
 *
 * Measured on the cluster (3 concurrent consultations, 2026-10-13 08:10Z, gemma-4-e2b, LM Studio
 * context 65,536 shared by 8 parallel slots): one live flush was 67.8–70.9 KB ≈ 18.1–18.9k tokens —
 * a 54 KB system message carrying the department body TWICE (once as the agent's instruction, once
 * again inside the turn's stable lead-in: 19.1 KB of repeat) and the client's 12.4 KB prior-visit
 * history raw on every flush. Three of those at once, beside three pre-summaries, overflowed the
 * engine ("Context size has been exceeded").
 *
 *  - the history blocks say they are history, carry a repeated passage once, and drop a line that
 *    only restates the clinic vitals the `Recent Vitals` block already dates;
 *  - the stable lead-in no longer repeats what the agent's instruction already says;
 *  - over `agentic.context.realtimePrompt.maxTokens`, history is trimmed — whole records, oldest
 *    first — and nothing else: never the transcript, the note so far or the clinician's notes.
 */
import { composeMessages, platformRules } from '@arcaai/workflow-contract';
import { describe, expect, it, vi } from 'vitest';

import { estimateTokens } from '../../note-composition/text-token-count.client';
import { HISTORY_LABEL_PREFIX, REPEATED_HISTORY_MARKER } from '../../note-composition/prompt-hygiene';
import { composeLivePromptParts, LiveDocumentationService, type LivePromptParts } from '../live-documentation.service';
import { liveUserOf } from './live-compose-expectations';

type BuildLivePromptParts = (
  priorNote: string,
  delta: string,
  notes: string,
  elided?: boolean,
  stablePrefix?: string,
  documentTitle?: string,
  operatingFrame?: string,
  turnContract?: string,
  clientVitals?: string,
  clientPreviousVisits?: string,
  carry?: { sameDayPrequel?: string; testResults?: string },
  promptTokenBudget?: number,
) => LivePromptParts;

function promptBuilder(): BuildLivePromptParts {
  const args: unknown[] = new Array(29).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = { get: vi.fn(), set: vi.fn(), setex: vi.fn(), publish: vi.fn(), del: vi.fn() };
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  return (service as unknown as { buildLivePromptParts: BuildLivePromptParts }).buildLivePromptParts.bind(service);
}

const body = (text: string, times = 12) => `${text} `.repeat(times).trim();
const VISIT_NEW = `2026-03-03 · NEPHROLOGY · Dr. A · PATIENT CASE SHEET\nChief Complaints\n\n${body('Routine check for chronic kidney disease Stage 2. Creatinine levels are stable.', 30)}`;
const VISIT_MID = `2025-07-17 · UROLOGY · Dr. B · PATIENT CASE SHEET\nChief Complaints\n\n${body('He had medical check up and was found to have a renal stone.', 30)}`;
const VISIT_OLD = `2024-01-02 · CARDIOLOGY · Dr. C · PATIENT CASE SHEET\nChief Complaints\n\n${body('Follow-up for hypertension; ECG normal sinus rhythm.', 30)}`;
const PREVIOUS = [VISIT_NEW, VISIT_MID, VISIT_OLD].join('\n\n');
const TRANSCRIPT = body('Doctor: Any chest pain today? Patient: No, but my BP was 152/94 this morning.', 8);
const PRIOR_NOTE = body('Presenting Complaints: follow-up for hypertension.', 6);

const build = (
  overrides: { previous?: string; prequel?: string; vitals?: string; budget?: number; priorNote?: string; stablePrefix?: string } = {},
) =>
  promptBuilder()(
    overrides.priorNote ?? '',
    TRANSCRIPT,
    'Clinician note: patient fasting.',
    false,
    overrides.stablePrefix ?? 'SYSTEM PREFIX',
    'Consultation Note',
    '\n\nFRAME',
    '\n\nCONTRACT',
    overrides.vitals,
    overrides.previous,
    { sameDayPrequel: overrides.prequel },
    overrides.budget,
  );

const blockOf = (parts: LivePromptParts, key: string) => parts.blocks.find((block) => block.key === key);

describe('history hygiene on the live prompt', () => {
  it('labels the previous visits and the same-day earlier visits as history', () => {
    const parts = build({ previous: VISIT_NEW, prequel: '### Earlier visit today (09:10 IST, status CLOSED_COMPLETE)\nPlan: amlodipine.' });

    expect(blockOf(parts, 'previous_case_notes_summary')?.label).toBe(`${HISTORY_LABEL_PREFIX}PREVIOUS CASE NOTES SUMMARY`);
    expect(blockOf(parts, 'same_day_prequel_summary')?.label).toBe(`${HISTORY_LABEL_PREFIX}SAME-DAY EARLIER VISIT(S)`);
  });

  it('carries a passage repeated across the history blocks once', () => {
    const passage = [
      'Allergies: Allopurinol (rash, 2025) — documented by the anaesthesia team before surgery.',
      'Past history: type 2 diabetes mellitus on metformin since 2019, well controlled.',
      'Surgical history: laparoscopic cholecystectomy in 2021, uneventful recovery.',
    ].join('\n');
    const parts = build({
      previous: `${VISIT_NEW}\n${passage}`,
      prequel: `### Earlier visit today (09:10 IST, status CLOSED_COMPLETE)\n${passage}`,
    });

    const user = liveUserOf(parts);
    expect(user.split('documented by the anaesthesia team')).toHaveLength(2);
    expect(blockOf(parts, 'same_day_prequel_summary')?.content).toContain(REPEATED_HISTORY_MARKER);
  });

  it('drops a history line that only restates the clinic vitals the Recent Vitals block dates', () => {
    const parts = build({
      vitals: 'BP 110/60 mmHg · HR 74 bpm · recorded 2025-06-20',
      previous: `${VISIT_NEW}\nRecent vital signs: BP 110/60 mmHg, HR 74 bpm`,
    });

    expect(blockOf(parts, 'previous_case_notes_summary')?.content).not.toContain('Recent vital signs');
    expect(blockOf(parts, 'recent_vitals')?.content).toContain('BP 110/60 mmHg');
  });

  it('carries the declared budget with the turn', () => {
    expect(build({ budget: 24000 }).promptTokenBudget).toBe(24000);
    expect(build().promptTokenBudget).toBeUndefined();
  });
});

/** A department body like the seeded ones: many paragraphs, several long. */
const DEPARTMENT_BODY = Array.from({ length: 12 }, (_, index) =>
  index % 3 === 0
    ? `**Heading ${index}**`
    : `   - SOURCE: today's transcript only. Rule ${index}: ${body('record only what was said today, never what the prior record says', 4)}`,
).join('\n\n');
const SCHEMA_INSTRUCTION = 'Output a single JSON object with EXACTLY these keys, in this order, and nothing else: "presenting_complaints".';

describe('the stable lead-in does not repeat the agent instruction', () => {
  it('sends the department body once when the frozen lead-in carries it too', () => {
    const parts = build({ stablePrefix: `${DEPARTMENT_BODY}\n\n${SCHEMA_INSTRUCTION}` });

    const composed = composeLivePromptParts({ source: 'inline', content: DEPARTMENT_BODY }, {}, 'agent:test', parts);

    expect(composed.system.split('Rule 1:')).toHaveLength(2);
    expect(composed.system.split('**Heading 3**')).toHaveLength(2);
    expect(composed.system).toContain(SCHEMA_INSTRUCTION);
    expect(composed.system.startsWith(`${platformRules()}\n\n${DEPARTMENT_BODY}\n\n`)).toBe(true);
    // The composed turn reports the instruction it actually sent, so its governance digests match.
    const sentPrefix = composed.parts.instructionParts.find((part) => part.key === 'live-stable-prefix');
    expect(sentPrefix?.text).toBe(SCHEMA_INSTRUCTION);
  });

  it('keeps a lead-in that says something the instruction does not', () => {
    const parts = build({ stablePrefix: 'You are assisting a clinician during a live consultation.' });

    const composed = composeLivePromptParts({ source: 'inline', content: DEPARTMENT_BODY }, {}, 'agent:test', parts);

    expect(composed.system).toContain('You are assisting a clinician during a live consultation.');
    expect(composed.parts).toEqual(parts);
  });
});

describe('the per-call budget trims history, oldest record first, and nothing else', () => {
  const sizeOf = (composed: { system: string; user: string }) => estimateTokens(composed.system) + estimateTokens(composed.user);
  const unbounded = () =>
    composeLivePromptParts({ source: 'inline', content: DEPARTMENT_BODY }, {}, 'agent:test', build({ previous: PREVIOUS, priorNote: PRIOR_NOTE }));

  it('leaves the prompt alone when it fits, or when no budget is declared', () => {
    const whole = unbounded();
    expect(whole.user).toContain('CARDIOLOGY');

    const fitting = composeLivePromptParts(
      { source: 'inline', content: DEPARTMENT_BODY },
      {},
      'agent:test',
      build({ previous: PREVIOUS, priorNote: PRIOR_NOTE, budget: sizeOf(whole) }),
    );
    expect(fitting.user).toBe(whole.user);
  });

  it('drops the oldest previous visit to fit, keeping the transcript, the note so far and the clinician notes whole', () => {
    const whole = unbounded();
    const budget = sizeOf(whole) - 50;

    const fitted = composeLivePromptParts(
      { source: 'inline', content: DEPARTMENT_BODY },
      {},
      'agent:test',
      build({ previous: PREVIOUS, priorNote: PRIOR_NOTE, budget }),
    );

    expect(sizeOf(fitted)).toBeLessThanOrEqual(budget);
    expect(fitted.user).not.toContain('CARDIOLOGY');
    expect(fitted.user).toContain('NEPHROLOGY');
    expect(fitted.user).toContain('UROLOGY');
    expect(fitted.user).toContain('older history record omitted to fit the prompt budget');
    expect(fitted.user).toContain(TRANSCRIPT);
    expect(fitted.user).toContain(PRIOR_NOTE);
    expect(fitted.user).toContain('Clinician note: patient fasting.');
  });

  it('never cuts the transcript, even when history alone cannot make the budget', () => {
    const fitted = composeLivePromptParts(
      { source: 'inline', content: DEPARTMENT_BODY },
      {},
      'agent:test',
      build({ previous: PREVIOUS, priorNote: PRIOR_NOTE, budget: 10 }),
    );

    expect(fitted.user).not.toContain('PATIENT CASE SHEET');
    expect(fitted.user).toContain(TRANSCRIPT);
    expect(fitted.user).toContain(PRIOR_NOTE);
  });

  it('composes exactly what composeMessages would for the fitted turn', () => {
    const fitted = composeLivePromptParts(
      { source: 'inline', content: DEPARTMENT_BODY },
      {},
      'agent:test',
      build({ previous: PREVIOUS, budget: 10 }),
    );
    const again = composeMessages({
      platformRules: platformRules(),
      resolvedPrompt: { source: 'inline', content: DEPARTMENT_BODY },
      scope: {},
      outputContractParts: fitted.parts.instructionParts,
      dataBlocks: fitted.parts.blocks,
      templateRef: 'agent:test',
      dropEmptyBlocks: true,
    });
    expect(fitted.system).toBe(again.system);
    expect(fitted.user).toBe(again.user);
  });
});
