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
        'Stated in this consultation today: BP 150/95 mmHg (this encounter).',
        "Recent Vitals (recorded 2025-06-20) are the clinic's earlier record, not today's examination: an examination section never writes them as today's reading; where the clinician refers to one, write it as \"Clinic record (2025-06-20): …\".",
      ].join('\n'),
    );
  });

  it('a reading of the same day’s earlier visit is today’s, and says where it was stated', () => {
    const prequel = '### Encounter 1 of this consultation (2026-10-18 06:07 UTC)\nFindings:\n- Blood pressure is 150/95, which is high.';
    expect(liveVitalsStatedToday({ transcript: 'Your ECG is normal', sameDayPrequel: prequel, clinicVitals: CLINIC })?.split('\n')[0]).toBe(
      'Stated in this consultation today: BP 150/95 mmHg (earlier visit today).',
    );
  });

  it('no reading stated: says so', () => {
    expect(liveVitalsStatedToday({ transcript: 'Welcome back', clinicVitals: CLINIC })?.split('\n')[0]).toBe('No vital has been stated today yet.');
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
      vitalsStatedToday: 'No vital has been stated today yet.',
    });
    const keys = parts.blocks.map((block) => block.key);
    expect(keys.indexOf('vitals_stated_today')).toBe(keys.indexOf('recent_vitals') + 1);
    const block = parts.blocks.find((entry) => entry.key === 'vitals_stated_today');
    expect(block?.label).toBe('Vitals stated today — the only vitals of this visit');
    expect(block?.content).toBe('No vital has been stated today yet.');
  });
});
