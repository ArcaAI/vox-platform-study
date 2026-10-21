/**
 * TASK-1092 P1 (e2e round 17) -- the progressive pre-summary stream re-used the `id:` of the upstream frame
 * that completed a line for EVERY chunk it released from that frame, and the final allergy append re-used
 * the previous chunk's id. A consumer that de-duplicates SSE frames by id (ALaaS does) dropped the append,
 * so the recorded allergy never reached the clinician.
 *
 * A synthesized frame now keeps the upstream id at most ONCE; every further one carries no `id:` line.
 */
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import type { PriorRecord } from '../../consultation/summary/pre-summary-allergy-guard';
import { guardPreSummaryStream } from '../pre-summary-agents';

const RECORDS: PriorRecord[] = [{ text: '2025-11-14: Fever. Allergy: penicillin (rash).' }];

const frame = (id: string, type: string, extra: Record<string, unknown>) =>
  `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ...extra })}\n\n`;

async function frames(wire: string[]): Promise<string[]> {
  let out = '';
  for await (const chunk of guardPreSummaryStream(Readable.from(wire.map((w) => Buffer.from(w))), RECORDS)) out += chunk.toString('utf-8');
  return out.split(/\n\n/).filter(Boolean).map((f) => `${f}\n\n`);
}

const idOf = (f: string) => /^id: (.*)$/m.exec(f)?.[1];
const content = (f: string) => (JSON.parse(/^data: (.*)$/m.exec(f)![1]!) as { content?: string }).content;

describe('guardPreSummaryStream -- SSE ids are never repeated (P1)', () => {
  it('several lines completed by one upstream frame, then the allergy append: no id appears twice', async () => {
    const out = await frames([
      frame('g1:0', 'chunk', { content: '## Active problems\n- Fever.\n- Cough.\n' }),
      frame('g1:1', 'chunk', { content: '- Settling.' }),
      frame('g1:2', 'done', { usage: {} }),
    ]);
    const ids = out.map(idOf).filter((id): id is string => id !== undefined);
    expect(new Set(ids).size).toBe(ids.length);
    // The allergy append is still emitted, and carries no id an id-deduping consumer could have seen.
    const append = out.find((f) => content(f)?.includes('Recorded allergies'));
    expect(append).toBeDefined();
    expect(idOf(append!)).toBeUndefined();
  });

  it('the upstream id is kept once, on the first frame released from it', async () => {
    const out = await frames([frame('g1:0', 'chunk', { content: 'A\nB\nC\n' }), frame('g1:1', 'done', {})]);
    const chunkFrames = out.filter((f) => content(f) !== undefined);
    expect(idOf(chunkFrames[0]!)).toBe('g1:0');
    for (const f of chunkFrames.slice(1)) expect(idOf(f)).not.toBe('g1:0');
  });
});
