import { readFileSync } from 'node:fs';
import path from 'node:path';
import { firstValueFrom, of, toArray } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { stripNoteCitations } from '../../note-composition/note-switches';
import { citationStripMap, stripLiveFrame, withLiveCitationPolicy } from '../live-citation-strip';

/**
 * TASK-1183 OD-9 (owner decision 2026-11-24) — citations off also strips the live running note a
 * CLIENT receives on `GET :id/live-summary/stream`. Only the relay is changed: the Redis snapshot and
 * the persisted note keep their labels (the next flush and the finalizer read them). Offsets into
 * the text (snapshot entities/findings, section-patch annotations) are moved onto the stripped text.
 */

const FIXTURE = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../../../../tests/contracts/citation-labels.fixture.json'), 'utf8')) as {
  cases: Array<{ name: string; input: string }>;
};

const span = (text: string, word: string) => ({ start: text.indexOf(word), end: text.indexOf(word) + word.length });

describe('citationStripMap', () => {
  it.each(FIXTURE.cases.map((c) => [c.name, c.input]))('reproduces stripNoteCitations exactly — %s', (_name, input) => {
    expect(citationStripMap(input)?.text).toBe(stripNoteCitations(input));
  });

  it('list labels ([S9, S34 E1]) as stripNoteCitations does', () => {
    const input = 'Chest pain [S9, S34 E1] radiating to the arm [S2].';
    expect(citationStripMap(input)?.text).toBe(stripNoteCitations(input));
  });

  it('maps an offset onto the same character, not onto a word that also appears inside a label', () => {
    const input = '[S4 E1 Patient 00:12] Patient reports chest pain [S5 E1].';
    const map = citationStripMap(input)!;
    expect(map.text).toBe('Patient reports chest pain.');
    const { start, end } = span(input, 'chest pain');
    expect(map.text.slice(map.at(start), map.at(end))).toBe('chest pain');
    const patient = input.indexOf('Patient reports');
    expect(map.at(patient)).toBe(0);
  });
});

describe('stripLiveFrame — the payload kinds of the multiplexed channel', () => {
  it('the whole-document snapshot: text, sections and entity/finding offsets', () => {
    const runningSummary = '## Assessment\nStable angina [S2 E1] with chest pain [S3 E1].';
    const frame = {
      consultationId: 'c-1',
      runningSummary,
      sections: [{ title: 'Assessment', content: 'Stable angina [S2 E1] with chest pain [S3 E1].' }],
      entities: [{ text: 'chest pain', type: 'SYMPTOM', ...span(runningSummary, 'chest pain') }],
      findings: [{ text: 'angina', type: 'DX', ...span(runningSummary, 'angina') }, { text: 'S2', type: 'X', ...span(runningSummary, 'S2 E1') }],
      updatedAt: 't',
    };
    const out = JSON.parse(stripLiveFrame(JSON.stringify(frame)));
    expect(out.runningSummary).toBe('## Assessment\nStable angina with chest pain.');
    expect(out.sections[0].content).toBe('Stable angina with chest pain.');
    expect(out.runningSummary.slice(out.entities[0].start, out.entities[0].end)).toBe('chest pain');
    expect(out.runningSummary.slice(out.findings[0].start, out.findings[0].end)).toBe('angina');
    // A span that lay wholly inside a label has nothing left to point at: dropped.
    expect(out.findings).toHaveLength(1);
  });

  it('a section.patch: content, appended and annotation offsets', () => {
    const content = 'Metformin 500 mg [S9 E1] twice daily [S10 E1].';
    const frame = {
      event: 'section.patch',
      consultationId: 'c-1',
      sectionKey: 'plan',
      revision: 4,
      content,
      appended: ' twice daily [S10 E1].',
      annotations: [{ kind: 'entity', ...span(content, 'twice daily') }],
      updatedAt: 't',
    };
    const out = JSON.parse(stripLiveFrame(JSON.stringify(frame)));
    expect(out.content).toBe('Metformin 500 mg twice daily.');
    expect(out.appended).toBe(' twice daily.');
    expect(out.content.slice(out.annotations[0].start, out.annotations[0].end)).toBe('twice daily');
    expect(out.revision).toBe(4);
  });

  it('a presummary: its content', () => {
    const out = JSON.parse(stripLiveFrame(JSON.stringify({ event: 'presummary', consultationId: 'c-1', status: 'ready', content: 'Known diabetic [S1 E1].' })));
    expect(out.content).toBe('Known diabetic.');
  });

  it('other frames, label-free frames and non-JSON pass through byte for byte', () => {
    for (const raw of [
      JSON.stringify({ type: 'heartbeat', ts: 't' }),
      JSON.stringify({ consultationId: 'c-1', closed: true }),
      JSON.stringify({ event: 'guardrail.notice', consultationId: 'c-1', notice: { text: 'see [S2 E1]' } }),
      JSON.stringify({ consultationId: 'c-1', runningSummary: 'No labels here.', sections: [], entities: [] }),
      'not json',
    ]) {
      expect(stripLiveFrame(raw)).toBe(raw);
    }
  });
});

describe('withLiveCitationPolicy — the relay', () => {
  const frame = JSON.stringify({ consultationId: 'c-1', runningSummary: 'Pain [S1 E1].', sections: [], entities: [] });
  const relay = async (keeps: Promise<boolean>) =>
    firstValueFrom(withLiveCitationPolicy(of({ data: frame } as MessageEvent, { data: frame, type: 'section.patch' } as MessageEvent), keeps).pipe(toArray()));

  it('citations off: every frame is stripped, the SSE frame type kept', async () => {
    const events = await relay(Promise.resolve(false));
    expect(events.map((event) => JSON.parse(event.data as string).runningSummary)).toEqual(['Pain.', 'Pain.']);
    expect(events[1].type).toBe('section.patch');
  });

  it('citations on, or a policy that fails: the frames untouched', async () => {
    expect((await relay(Promise.resolve(true))).map((event) => event.data)).toEqual([frame, frame]);
    expect((await relay(Promise.reject(new Error('db')))).map((event) => event.data)).toEqual([frame, frame]);
  });
});
