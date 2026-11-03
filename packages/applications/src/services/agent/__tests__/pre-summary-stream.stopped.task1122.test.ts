/**
 * TASK-1122 AC-14, AC-15 on the path ALaaS's button uses — the streamed agent pre-summary: a stopped drug
 * is marked as its line is released, and no prefix a client can render shows it unmarked; a warning line
 * comes ahead of the terminal frame. With nothing to mark, text passes through word by word. All names are
 * synthetic (TASK-1118 test data).
 */
import { NOTE_CLINICAL_GUARDS_DEFAULT } from '../../settings-registry/descriptors/consultation-note-composition.descriptors';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { guardAgentPreSummary, guardPreSummaryStream } from '../pre-summary-agents';

const WORDS = NOTE_CLINICAL_GUARDS_DEFAULT.medication;

const GEN = { text: '2026-07-14 · General Medicine · Dr. R · Review\nSTOP Tab Glimepiride 2 mg (hypoglycaemia).' };

function frame(id: number, type: string, data: object): string {
  return `id: g:${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}
const wire = (parts: string[]) => [
  ...parts.map((content, at) => Buffer.from(frame(at, 'chunk', { content }))),
  Buffer.from(frame(99, 'done', { usage: {} })),
];

async function drain(stream: Readable): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += chunk.toString();
  return out;
}
function textOf(raw: string): string[] {
  return raw
    .split('\n\n')
    .map((part) => part.split('\n').find((line) => line.startsWith('data:')))
    .filter((line): line is string => !!line)
    .map((line) => JSON.parse(line.slice(5)) as { type: string; content?: string })
    .filter((event) => event.type === 'chunk')
    .map((event) => event.content ?? '');
}

describe('guardPreSummaryStream — stopped drugs', () => {
  it('marks the line, split anywhere on the wire, and never shows it unmarked', async () => {
    const parts = ['## Medicines\n- Glimep', 'iride 2 mg OD\n- Metformin', ' 500 mg BD'];
    const raw = await drain(guardPreSummaryStream(Readable.from(wire(parts)), [GEN], { vocabulary: WORDS }));
    const chunks = textOf(raw);
    expect(chunks.join('')).toBe('## Medicines\n- Glimepiride 2 mg OD (stopped 2026-07-14, per earlier record)\n- Metformin 500 mg BD');
    let shown = '';
    for (const chunk of chunks) {
      shown += chunk;
      if (/Glimepiride 2 mg OD/.test(shown)) expect(shown).toContain('stopped 2026-07-14');
    }
  });

  it('a record with neither an allergy nor a stop and the warning option still passes text word by word', async () => {
    const parts = ['One ', 'two ', 'three'];
    const stream = guardPreSummaryStream(Readable.from(wire(parts)), [{ text: '2025-11-14: Fever.' }], { warnings: true, vocabulary: WORDS });
    expect(textOf(await drain(stream))).toEqual(parts);
  });

  it('with the option, a raw template variable raises a warning chunk ahead of the terminal frame', async () => {
    const parts = ['- No known allergies (context_', 'formatted_previous_visits)\n'];
    const raw = await drain(guardPreSummaryStream(Readable.from(wire(parts)), [{ text: '2025-11-14: Fever.' }], { warnings: true, vocabulary: WORDS }));
    const chunks = textOf(raw);
    expect(chunks.slice(0, 2)).toEqual(parts);
    expect(chunks.at(-1)).toContain('Warning');
    expect(raw.indexOf('Warning')).toBeLessThan(raw.indexOf('event: done'));
  });

  it('a date no record holds raises it on a guarded stream too', async () => {
    const raw = await drain(guardPreSummaryStream(Readable.from(wire(['- Glimepiride 2 mg (recorded 2026-04-04)\n'])), [GEN], { warnings: true, vocabulary: WORDS }));
    expect(textOf(raw).join('')).toContain('stopped 2026-07-14');
    expect(textOf(raw).join('')).toContain('2026-04-04');
  });
});

describe('guardAgentPreSummary — the blocking path', () => {
  it('marks a stopped drug, keeps the allergy guard, and warns', () => {
    const records = [GEN, { text: '2025-11-14 (General Medicine): Allergy: penicillin (rash).' }];
    const out = guardAgentPreSummary('- No known allergies documented\n- Glimepiride 2 mg (context_x)', records, WORDS);
    expect(out).toContain('Allergy: penicillin (rash)');
    expect(out).toContain('Glimepiride 2 mg (context_x) (stopped 2026-07-14, per earlier record)');
    expect(out).toContain('Warning');
  });

  it('leaves a clean pre-summary as it was', () => {
    expect(guardAgentPreSummary('- Fever, resolved', [GEN], WORDS)).toBe('- Fever, resolved');
  });
});
