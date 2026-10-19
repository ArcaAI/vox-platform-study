/**
 * TASK-1074 item 2 (e2e r3 L2/L3) — the live drafts wrote the clinic's dated vitals as today's
 * examination: encounter 1 "General Exam: BP 110/60 …" (the clinic's 2025-06-20 set) before any BP
 * was spoken, encounter 2 "General Exam: Blood pressure was 150/95 mmHg. SpO2 was 98%" (encounter 1's
 * spoken BP + the clinic's SpO2). The finalizer's prompt carries a code-compiled "Vitals stated in
 * this consultation" line; the live prompt carried only the clinic line, labelled history. It now
 * carries the same kind of block: the readings the transcript (and the same day's earlier visit)
 * states, or that none was, and what the clinic's dated set is.
 */
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService, type LivePromptParts } from '../live-documentation.service';
import { liveVitalsStatedToday } from '../live-vitals-stated-today';

const CLINIC = 'BP 110/60 mmHg · HR 74 bpm · RR 18 /min · Temp 97.8 °F · SpO2 98 % · recorded 2025-06-20';

describe('liveVitalsStatedToday', () => {
  it('lists what this encounter states, and says the clinic set is its dated earlier record', () => {
    expect(liveVitalsStatedToday({ transcript: 'Your blood pressure today is 150/95, which is high', clinicVitals: CLINIC })).toBe(
      [
        'Stated in this encounter: BP 150/95 mmHg.',
        "Recent Vitals (recorded 2025-06-20) are the clinic's earlier record, not today's examination: an examination section never writes them as today's reading; where the clinician refers to one, write it as \"Earlier record (2025-06-20): …\".",
      ].join('\n'),
    );
  });

  // TASK-1075 item 1 (e2e r4 L2 enc 2) — "Stated in this consultation today: BP 150/95 mmHg (earlier
  // visit today)" under a block labelled "the only vitals of this visit" produced "Vitals recorded for
  // this visit were BP 150/95 mmHg" in an encounter whose audio stated none. The earlier visit's
  // reading is now named as that visit's, apart from this encounter's.
  it('a reading of the same day’s earlier visit is that visit’s, never this encounter’s', () => {
    const prequel = '### Encounter 1 of this consultation (2026-10-18 06:07 UTC)\nFindings:\n- Blood pressure is 150/95, which is high.';
    expect(
      liveVitalsStatedToday({ transcript: 'Your ECG is normal', sameDayPrequel: prequel, clinicVitals: CLINIC })?.split('\n').slice(0, 2),
    ).toEqual([
      'No vital has been stated in this encounter yet.',
      'Stated at the earlier visit today, not in this encounter: BP 150/95 mmHg — that visit\'s reading, never this encounter\'s examination; where it is relevant, write it as "Earlier visit today: BP 150/95 mmHg".',
    ]);
  });

  it('a vital this encounter restates is this encounter’s; the earlier visit keeps only the others', () => {
    const prequel = 'Findings:\n- Blood pressure is 150/95 and pulse is 88.';
    expect(liveVitalsStatedToday({ transcript: 'Your blood pressure is 140/90 today', sameDayPrequel: prequel })?.split('\n')).toEqual([
      'Stated in this encounter: BP 140/90 mmHg.',
      'Stated at the earlier visit today, not in this encounter: HR 88 bpm — that visit\'s reading, never this encounter\'s examination; where it is relevant, write it as "Earlier visit today: HR 88 bpm".',
    ]);
  });

  it('no reading stated: says so', () => {
    expect(liveVitalsStatedToday({ transcript: 'Welcome back', clinicVitals: CLINIC })?.split('\n')[0]).toBe(
      'No vital has been stated in this encounter yet.',
    );
  });

  // TASK-1079 r13 lane V (d) — ALaaS sends the vitals measured at THIS visit at open (no date). The
  // block called them "the clinic's earlier record" and said "No vital has been stated in this
  // encounter yet."; encounter 1 then wrote today's spoken BP as "(Earlier record)" and encounter 2
  // wrote the "not stated" line into the exam instead of BP 142/90 · HR 78.
  it('an undated set sent at open is this visit’s measured vitals, and no "not stated" line is given', () => {
    expect(liveVitalsStatedToday({ transcript: 'Welcome back', clinicVitals: 'BP 142/90 mmHg · HR 78 bpm' })).toBe(
      "Measured at this visit (Recent Vitals): BP 142/90 mmHg, HR 78 bpm — today's examination readings, never an earlier record; write them under the examination.",
    );
  });

  it('a reading spoken today and the measured set are both today’s', () => {
    expect(
      liveVitalsStatedToday({ transcript: 'Your blood pressure today is 150/95.', clinicVitals: 'BP 150/95 mmHg · HR 84 bpm' })?.split('\n'),
    ).toEqual([
      'Stated in this encounter: BP 150/95 mmHg.',
      "Measured at this visit (Recent Vitals): BP 150/95 mmHg, HR 84 bpm — today's examination readings, never an earlier record; write them under the examination.",
    ]);
  });

  it('no clinic set and nothing stated: no block', () => {
    expect(liveVitalsStatedToday({ transcript: 'Welcome back' })).toBeNull();
  });
});

describe('the live prompt carries it beside Recent Vitals', () => {
  type Build = (...args: unknown[]) => LivePromptParts;
  function build(): Build {
    const args: unknown[] = new Array(29).fill(undefined);
    args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
    args[1] = { get: vi.fn(() => undefined) };
    args[2] = { get: vi.fn(), set: vi.fn(), setex: vi.fn(), publish: vi.fn(), del: vi.fn() };
    args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
    const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
    return (service as unknown as { buildLivePromptParts: Build }).buildLivePromptParts.bind(service);
  }

  it('renders the block right after Recent Vitals', () => {
    const parts = build()('', 'Welcome back', '', false, 'PREFIX', 'Note', '', '', CLINIC, undefined, {
      vitalsStatedToday: 'No vital has been stated in this encounter yet.',
    });
    const keys = parts.blocks.map((block) => block.key);
    expect(keys.indexOf('vitals_stated_today')).toBe(keys.indexOf('recent_vitals') + 1);
    const block = parts.blocks.find((entry) => entry.key === 'vitals_stated_today');
    expect(block?.label).toBe("Vitals stated in this encounter — the only vitals of today's examination");
    expect(block?.content).toBe('No vital has been stated in this encounter yet.');
  });
});
