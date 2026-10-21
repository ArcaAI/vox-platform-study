/**
 * TASK-1091 (Option A, owner 2026-10-21) — `?mode=stream` on a pre-summary agent releases the text LINE BY
 * LINE instead of holding the whole generation:
 *
 *  - no allergy recorded in the invocation's records → the upstream stream is returned untouched;
 *  - otherwise every completed line is released (guarded) as its own `chunk` frame, the trailing partial
 *    line is guarded at `done` / `error` / close, and the missing-allergen append is a final chunk ahead
 *    of the terminal frame;
 *  - the joined text is EXACTLY `guardPreSummaryAllergies(full text)` for any chunking of the wire —
 *    mid-word, mid-`\r\n`, mid-UTF-8 — and no prefix a client can render ever shows an unguarded claim;
 *  - every non-chunk frame is forwarded byte-for-byte and in order.
 */
import { PassThrough, Readable, Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { describe, expect, it } from 'vitest';

import { guardPreSummaryAllergies, type PriorRecord } from '../../consultation/summary/pre-summary-allergy-guard';
import { guardPreSummaryStream } from '../pre-summary-agents';

const RECORDS: PriorRecord[] = [
  { text: '2025-11-14 (General Medicine): Fever for two days. Allergy: penicillin (rash). Paracetamol given.' },
  { text: '2026-02-01: She is allergic to sulfa drugs, with hives.' },
];
const NO_ALLERGY_RECORDS: PriorRecord[] = [{ text: '2025-11-14: Fever. No known allergies.' }];

/** A claim a clinician must never read over a record that states an allergy. */
const CLAIM =
  /\bno\s+known\s+(?:drug\s+|medication\s+|food\s+)?allerg|\bNKDA\b|\bNKA\b|\ballerg(?:y|ies)(?:\s*(?:&|and)\s*contraindications)?\s*[:\-–]\s*(?:none|nil|not known|unknown)\b/i;

// ------------------------------------------------------------------------------------------------ wire

type Frame = { kind: 'chunk'; content: string } | { kind: 'raw'; type: string; data?: unknown };

function encodeFrames(frames: Frame[], eol: '\n' | '\r\n'): string[] {
  return frames.map((frame, index) => {
    const payload = frame.kind === 'chunk' ? { type: 'chunk', content: frame.content } : { type: frame.type, data: frame.data };
    const event = frame.kind === 'chunk' ? 'chunk' : frame.type;
    return `id: g1:${index}${eol}event: ${event}${eol}data: ${JSON.stringify(payload)}${eol}${eol}`;
  });
}

const META: Frame = { kind: 'raw', type: 'meta', data: { provider: 'lm-studio' } };
const DONE: Frame = { kind: 'raw', type: 'done', data: { usage: { prompt_tokens: 5, completion_tokens: 7 } } };

function chunks(parts: string[]): Frame[] {
  return parts.map((content) => ({ kind: 'chunk', content }));
}

async function drain(stream: Readable): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += Buffer.isBuffer(chunk) ? chunk.toString('utf-8') : String(chunk);
  return out;
}

/** Each complete SSE frame of `wire`, raw (with its terminator), plus any incomplete remainder. */
function splitFrames(wire: string): { frames: string[]; rest: string } {
  const frames: string[] = [];
  const re = /\r?\n\r?\n/g;
  let start = 0;
  for (let m = re.exec(wire); m; m = re.exec(wire)) {
    frames.push(wire.slice(start, m.index + m[0].length));
    start = m.index + m[0].length;
  }
  return { frames, rest: wire.slice(start) };
}

function payload(frame: string): { type?: string; content?: string } {
  const line = frame.split(/\r?\n/).find((l) => l.startsWith('data:'));
  return line ? (JSON.parse(line.slice(5).trim()) as { type?: string; content?: string }) : {};
}

function analyse(wire: string) {
  const { frames, rest } = splitFrames(wire);
  const chunkContents = frames.filter((f) => payload(f).type === 'chunk').map((f) => payload(f).content!);
  const others = frames.filter((f) => payload(f).type !== 'chunk');
  return { frames, rest, chunkContents, text: chunkContents.join(''), others, types: frames.map((f) => payload(f).type) };
}

async function run(wireParts: Array<string | Buffer>, records: readonly PriorRecord[] = RECORDS) {
  const upstream = Readable.from(wireParts.map((part) => (Buffer.isBuffer(part) ? part : Buffer.from(part, 'utf-8'))));
  return analyse(await drain(guardPreSummaryStream(upstream, records)));
}

// ------------------------------------------------------------------------------------------------ prng

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cutAt<T extends string | Buffer>(value: T, rand: () => number, maxPieces: number): T[] {
  const len = value.length;
  const cuts = new Set<number>();
  const pieces = 1 + Math.floor(rand() * maxPieces);
  for (let i = 0; i < pieces; i += 1) cuts.add(Math.floor(rand() * len));
  const sorted = [...cuts].filter((c) => c > 0 && c < len).sort((a, b) => a - b);
  const out: T[] = [];
  let start = 0;
  for (const cut of [...sorted, len]) {
    out.push(value.slice(start, cut) as T);
    start = cut;
  }
  return out.filter((piece) => piece.length > 0);
}

const LINES = [
  '## Allergies & Contraindications',
  '- No known allergies documented',
  'No known drug allergies (NKDA).',
  '    * NKDA',
  'Allergies: none known. Diabetes on metformin.',
  'Allergy & Contraindications: nil',
  '## Active problems',
  '- Fever for two days, settling.',
  '- Type 2 diabetes on metformin 500 mg BD (recorded 2026-06-20)',
  '- Penicillin (rash) noted previously.',
  'Température élevée — 38.5 °C 🌡️ résolue',
  'പനി രണ്ടു ദിവസം, ചുമ ഇല്ല',
  '',
  '',
  '   ',
];

function randomText(rand: () => number): string {
  const eol = rand() < 0.4 ? '\r\n' : '\n';
  const count = 1 + Math.floor(rand() * 10);
  const lines = Array.from({ length: count }, () => LINES[Math.floor(rand() * LINES.length)]!);
  const trailing = ['', eol, `${eol}${eol}`][Math.floor(rand() * 3)]!;
  return `${lines.join(eol)}${trailing}`;
}

// ------------------------------------------------------------------------------------------------ tests

describe('guardPreSummaryStream — fast path (no allergy recorded)', () => {
  it('returns the upstream stream itself, byte-for-byte', async () => {
    const wire = encodeFrames([META, ...chunks(['## Allergies\n- No known ', 'allergies documented\n']), DONE], '\r\n').join('');
    const upstream = Readable.from([Buffer.from(wire, 'utf-8')]);
    const out = guardPreSummaryStream(upstream, NO_ALLERGY_RECORDS);
    expect(out).toBe(upstream);
    expect(await drain(out)).toBe(wire);
  });

  it('also when the invocation carried no records at all', () => {
    const upstream = Readable.from([Buffer.from('x')]);
    expect(guardPreSummaryStream(upstream, [])).toBe(upstream);
  });
});

describe('guardPreSummaryStream — line-level release', () => {
  it('releases each completed line as its own guarded chunk, ahead of the terminal frame', async () => {
    const parts = ['## Allergies\n- No known ', 'allergies documented\n\n## Active problems\n', '- Fever.'];
    const out = await run(encodeFrames([META, ...chunks(parts), DONE], '\r\n'));
    expect(out.chunkContents).toEqual([
      '## Allergies',
      '\n- Allergy: penicillin (rash)\n- Allergic to sulfa drugs, with hives',
      '\n\n## Active problems',
      '\n- Fever.',
    ]);
    expect(out.types).toEqual(['meta', 'chunk', 'chunk', 'chunk', 'chunk', 'done']);
    expect(out.text).toBe(guardPreSummaryAllergies(parts.join(''), RECORDS));
  });

  it('a line is released as soon as its newline arrives — before any later frame', async () => {
    const reasoning: Frame = { kind: 'raw', type: 'reasoning', data: { text: 'thinking' } };
    const frames: Frame[] = [META, ...chunks(['## Active problems\n- Fe']), reasoning, ...chunks(['ver.\n']), DONE];
    const out = await run(encodeFrames(frames, '\n'));
    expect(out.types).toEqual(['meta', 'chunk', 'reasoning', 'chunk', 'chunk', 'done']);
    expect(out.chunkContents[0]).toBe('## Active problems');
    expect(out.chunkContents[1]).toBe('\n- Fever.');
    // Penicillin and sulfa never named: the append is the last chunk, ahead of `done`.
    expect(out.chunkContents[2]).toBe('\n\nRecorded allergies (prior record): Allergy: penicillin (rash); Allergic to sulfa drugs, with hives');
  });

  it('a partial line is never released, even one that could later become a claim', async () => {
    const frames = [META, ...chunks(['Allergies: ', 'none known.']), DONE];
    const encoded = encodeFrames(frames, '\n');
    // Feed frame by frame and look at the output after each.
    const upstream = new PassThrough();
    const guarded = guardPreSummaryStream(upstream, RECORDS);
    let seen = '';
    guarded.on('data', (chunk: Buffer) => (seen += chunk.toString('utf-8')));
    for (const frame of encoded.slice(0, 3)) {
      upstream.write(frame);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(analyse(seen).chunkContents).toEqual([]);
    upstream.end(encoded[3]);
    await new Promise((resolve) => guarded.on('end', resolve));
    expect(analyse(seen).text).toBe('Allergies: Allergy: penicillin (rash); Allergic to sulfa drugs, with hives.');
  });

  it('keeps the id/event lines and line endings of the chunk frame it re-uses', async () => {
    const out = await run(encodeFrames([...chunks(['## A\n']), DONE], '\r\n'));
    expect(out.frames[0]).toMatch(/^id: g1:0\r\nevent: chunk\r\ndata: \{"type":"chunk","content":"## A"\}\r\n\r\n$/);
  });
});

describe('guardPreSummaryStream — property: any chunking agrees with the whole-text guard', () => {
  it('joined text === guardPreSummaryAllergies(full), no prefix shows a claim, other frames byte-identical (400 cases)', async () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const rand = prng(seed);
      const text = randomText(rand) || '- Fever.';
      const parts = cutAt(text, rand, 12);
      const eol = rand() < 0.5 ? '\r\n' : '\n';
      const frames: Frame[] = [META];
      for (const part of parts) {
        frames.push({ kind: 'chunk', content: part });
        if (rand() < 0.15) frames.push({ kind: 'raw', type: 'reasoning', data: { text: 'é…' } });
      }
      frames.push(rand() < 0.8 ? DONE : { kind: 'raw', type: 'error', data: { message: 'upstream failed' } });
      const wire = Buffer.from(encodeFrames(frames, eol).join(''), 'utf-8');
      const input = analyse(wire.toString('utf-8'));
      const out = await run(cutAt(wire, rand, 40));

      const expected = guardPreSummaryAllergies(text, RECORDS);
      const context = `seed ${seed}: ${JSON.stringify(text)}`;
      expect(out.text, context).toBe(expected);
      expect(out.others, context).toEqual(input.others);
      expect(out.rest, context).toBe('');
      let prefix = '';
      for (const content of out.chunkContents) {
        expect(content.length, context).toBeGreaterThan(0);
        prefix += content;
        expect(expected.startsWith(prefix), context).toBe(true);
        expect(prefix, context).not.toMatch(CLAIM);
      }
    }
  });
});

describe('guardPreSummaryStream — error and close paths', () => {
  it('an `error` frame: the guarded text and the append are released before it, the frame untouched', async () => {
    const encoded = encodeFrames([META, ...chunks(['- No known allergies\n- Fev']), { kind: 'raw', type: 'error', data: { message: 'boom' } }], '\n');
    const out = await run(encoded);
    expect(out.types).toEqual(['meta', 'chunk', 'chunk', 'error']);
    expect(out.text).toBe(guardPreSummaryAllergies('- No known allergies\n- Fev', RECORDS));
    expect(out.others[1]).toBe(encoded[2]);
  });

  it('the stream closing without a terminal frame flushes the partial line, then the incomplete remainder', async () => {
    const encoded = encodeFrames([META, ...chunks(['## Active problems\n- Fever.'])], '\n');
    const out = await run([...encoded, 'id: g1:9\ndata: {"type":"do']);
    expect(out.text).toBe(guardPreSummaryAllergies('## Active problems\n- Fever.', RECORDS));
    expect(out.rest).toBe('id: g1:9\ndata: {"type":"do');
  });

  it('no chunk frame at all: nothing is invented, the terminal frame passes', async () => {
    const encoded = encodeFrames([META, DONE], '\n');
    const out = await run(encoded);
    expect(out.chunkContents).toEqual([]);
    expect(out.frames).toEqual(encoded);
  });

  it('an upstream stream error destroys the guarded stream with it', async () => {
    const upstream = new PassThrough();
    const guarded = guardPreSummaryStream(upstream, RECORDS);
    const failed = new Promise<Error>((resolve) => guarded.on('error', resolve));
    upstream.destroy(new Error('socket hang up'));
    expect((await failed).message).toBe('socket hang up');
  });

  it('the client going away destroys the upstream', async () => {
    const upstream = new PassThrough();
    const guarded = guardPreSummaryStream(upstream, RECORDS);
    guarded.destroy();
    await new Promise((resolve) => setImmediate(resolve));
    expect(upstream.destroyed).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ timing

/** The TASK-1079 r17 behaviour this ticket replaces: hold every chunk, release ONE at the terminal frame. */
function legacyHoldAllStream(upstream: Readable, records: readonly PriorRecord[]): Readable {
  const decoder = new StringDecoder('utf8');
  let tail = '';
  let held = '';
  let first: string | null = null;
  let released = false;
  const release = (push: (data: string) => void): void => {
    if (released || first === null) return;
    released = true;
    push(first.replace(/^data:.*$/m, () => `data: ${JSON.stringify({ type: 'chunk', content: guardPreSummaryAllergies(held, records) })}`));
  };
  const consume = (push: (data: string) => void, final: boolean): void => {
    for (let m = /\r?\n\r?\n/.exec(tail); m; m = /\r?\n\r?\n/.exec(tail)) {
      const frame = tail.slice(0, m.index + m[0].length);
      tail = tail.slice(m.index + m[0].length);
      const event = payload(frame);
      if (event.type === 'chunk' && typeof event.content === 'string') {
        held += event.content;
        first ??= frame;
        continue;
      }
      if (event.type === 'done' || event.type === 'error') release(push);
      push(frame);
    }
    if (final) release(push);
  };
  return upstream.pipe(
    new Transform({
      transform(chunk: Buffer, _e, cb) {
        tail += decoder.write(chunk);
        consume((d) => this.push(d), false);
        cb();
      },
      flush(cb) {
        tail += decoder.end();
        consume((d) => this.push(d), true);
        cb();
      },
    }),
  );
}

/** A synthetic pre-summary generation: ~40 tok/s after a 400 ms prefill, one token per frame. */
function syntheticGeneration(): Array<{ at: number; frame: string }> {
  const note = [
    '## Allergies & Contraindications',
    '- No known allergies documented',
    '## Confirmed & Provisional Diagnoses',
    '- Type 2 diabetes mellitus on metformin 500 mg BD, HbA1c 7.8 % (recorded 2026-06-20)',
    '- Hypertension, amlodipine 5 mg stopped by the patient in 2026',
    '## Pending Investigations',
    '- Lipid profile ordered 2025-11-14, result not on file',
    '- MRI brain advised 2026-03-03, not done',
    '## Current Medications',
    '- Metformin 500 mg BD',
    '- Atorvastatin 10 mg HS',
    '## Family History',
    '- Not discussed',
  ].join('\n');
  const tokens = note.match(/\s*\S+|\s+$/g)!;
  const frames: Array<{ at: number; frame: string }> = [];
  const encoded = encodeFrames([META, ...chunks(tokens), DONE], '\r\n');
  frames.push({ at: 0, frame: encoded[0]! });
  tokens.forEach((_token, index) => frames.push({ at: 400 + index * 25, frame: encoded[index + 1]! }));
  frames.push({ at: 400 + tokens.length * 25, frame: encoded[encoded.length - 1]! });
  return frames;
}

async function replay(factory: (upstream: Readable) => Readable, timeline: Array<{ at: number; frame: string }>) {
  const upstream = new PassThrough();
  const out = factory(upstream);
  let wire = '';
  out.on('data', (chunk: Buffer) => (wire += chunk.toString('utf-8')));
  const emitted: number[] = [];
  let terminalAt = -1;
  for (const { at, frame } of timeline) {
    upstream.write(frame);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    const { chunkContents, types } = analyse(wire);
    while (emitted.length < chunkContents.length) emitted.push(at);
    if (terminalAt < 0 && types.includes('done')) terminalAt = at;
  }
  upstream.end();
  await new Promise((resolve) => out.on('end', resolve));
  const gaps = emitted.slice(1).map((at, i) => at - emitted[i]!);
  const pct = (p: number): number => (gaps.length ? [...gaps].sort((a, b) => a - b)[Math.min(gaps.length - 1, Math.floor(p * gaps.length))]! : 0);
  return { ttft: emitted[0]!, chunks: emitted.length, p50: pct(0.5), p95: pct(0.95), total: terminalAt, text: analyse(wire).text };
}

describe('guardPreSummaryStream — replay timing (synthetic, no recorded fixtures exist)', () => {
  it('first text arrives at the first completed line instead of at `done`; total and text unchanged', async () => {
    const timeline = syntheticGeneration();
    const legacy = await replay((up) => legacyHoldAllStream(up, RECORDS), timeline);
    const progressive = await replay((up) => guardPreSummaryStream(up, RECORDS), timeline);
    const fast = await replay((up) => guardPreSummaryStream(up, NO_ALLERGY_RECORDS), timeline);
    // eslint-disable-next-line no-console
    console.log(
      `[TASK-1091 replay] tokens=${timeline.length - 2} @25ms after 400ms prefill\n` +
        `  legacy hold-all : TTFT ${legacy.ttft} ms, chunks ${legacy.chunks}, total ${legacy.total} ms\n` +
        `  line-level      : TTFT ${progressive.ttft} ms, chunks ${progressive.chunks}, inter-chunk p50 ${progressive.p50} ms / p95 ${progressive.p95} ms, total ${progressive.total} ms\n` +
        `  fast path (none): TTFT ${fast.ttft} ms, chunks ${fast.chunks}, inter-chunk p50 ${fast.p50} ms / p95 ${fast.p95} ms, total ${fast.total} ms`,
    );
    expect(progressive.text).toBe(legacy.text);
    expect(progressive.total).toBe(legacy.total);
    // The first line ("## Allergies & Contraindications") completes at its 5th token: 400 + 4 x 25 ms.
    expect(progressive.ttft).toBe(500);
    expect(progressive.ttft).toBeLessThan(legacy.ttft / 4);
    expect(fast.ttft).toBe(400);
    expect(progressive.chunks).toBeGreaterThan(10);
  });
});
