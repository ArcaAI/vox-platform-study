/**
 * The live prompt labels clinic vitals recorded on an earlier day as history.
 *
 * Observed on the cluster (2026-10-13): the client's `Recent Vitals` line read "BP 110/60 mmHg ·
 * HR 74 bpm · … · recorded 2025-06-20" under a bare `Recent Vitals` label, and every live draft of
 * the consultation carried "BP 110/60" as today's examination — while the transcript said
 * "Blood pressure is 150/94". The finalizer's prompt marks the same line as superseded; the live
 * prompt said nothing.
 *
 * A reading recorded before yesterday (UTC — one day of slack for the clinic's own time zone) is
 * not this consultation's: its block is labelled `History (not this consultation) — Recent Vitals`,
 * keeping the name the department templates give the tier. A reading from today, or one with no
 * stated date, keeps the bare label.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HISTORY_LABEL_PREFIX } from '../../note-composition/prompt-hygiene';
import { LiveDocumentationService, type LivePromptParts } from '../live-documentation.service';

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

const labelOf = (vitals: string) =>
  promptBuilder()('', 'Doctor: Blood pressure is 150/94.', '', false, 'PREFIX', 'Note', '', '', vitals).blocks.find(
    (block) => block.key === 'recent_vitals',
  )?.label;

describe('clinic vitals from an earlier day are labelled history on the live prompt', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-13T15:10:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('labels a reading recorded on an earlier day as history, keeping the template name', () => {
    expect(labelOf('BP 110/60 mmHg · HR 74 bpm · RR 18 /min · recorded 2025-06-20')).toBe(`${HISTORY_LABEL_PREFIX}Recent Vitals`);
    expect(labelOf('Pain 3/10 · recorded 2026-09-11T08:40:00Z')).toBe(`${HISTORY_LABEL_PREFIX}Recent Vitals`);
  });

  it('keeps the bare label for a reading recorded today or yesterday', () => {
    expect(labelOf('BP 128/82 mmHg · recorded 2026-10-13T09:00:00Z')).toBe('Recent Vitals');
    expect(labelOf('BP 128/82 mmHg · recorded 2026-10-12')).toBe('Recent Vitals');
  });

  it('keeps the bare label when no date is stated or any reading is recent', () => {
    expect(labelOf('BP 128/82 mmHg · HR 88 bpm')).toBe('Recent Vitals');
    expect(labelOf('BP 110/60 mmHg · recorded 2025-06-20\nHR 88 bpm · recorded 2026-10-13')).toBe('Recent Vitals');
  });
});
