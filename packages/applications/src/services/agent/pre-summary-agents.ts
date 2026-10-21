import { StringDecoder } from 'node:string_decoder';
import { Transform, type Readable } from 'node:stream';
import { guardPreSummaryAllergies, type PriorRecord } from '../consultation/summary/pre-summary-allergy-guard';

/**
 * TASK-1079 r15 (lane K2) — the agents whose business-plane output is a PRE-SUMMARY, and so carries
 * the recorded-allergy guard (`guardPreSummaryAllergies`) on `invokeText`.
 *
 * There is no pre-summary `AgentTask` (a warm start is a `TEXT_GENERATION` agent like any other).
 * `case-notes-pre-summary` is the platform warm start (`PRE_SUMMARY_AGENT_SLUG` in the seed), the
 * agent ALaaS's "Before this visit" panel invokes per department.
 *
 * TASK-1079 r17 (D16) — a department-specific pre-summary agent is recognised by its CAPABILITY
 * (`capability:pre-summary` tag → `ResolvedAgent.capabilities`) as well, so adding one needs no code
 * change. The slug list stays: it covers a row published before the tag existed.
 */
export const PRE_SUMMARY_AGENT_SLUGS: readonly string[] = ['case-notes-pre-summary'];

/** The `capability:` tag value that marks a pre-summary agent. */
export const PRE_SUMMARY_CAPABILITY = 'pre-summary';

export function isPreSummaryAgent(slug: string, capabilities?: readonly string[]): boolean {
  return PRE_SUMMARY_AGENT_SLUGS.includes(slug) || (capabilities?.includes(PRE_SUMMARY_CAPABILITY) ?? false);
}

/**
 * The prior records a pre-summary invocation was given: every string value of its `variables` and
 * `context` (the case notes / `formatted_previous_visits` text). The instruction turn (`message`, or
 * its `text` alias) is the caller's request, not a record, and is never read.
 */
export function preSummaryRecordsFromInput(input: Record<string, unknown>): PriorRecord[] {
  const records: PriorRecord[] = [];
  for (const root of [input.variables, input.context]) {
    if (root === null || typeof root !== 'object' || Array.isArray(root)) continue;
    for (const value of Object.values(root as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) records.push({ text: value });
    }
  }
  return records;
}

const FRAME_END = /\r?\n\r?\n/;

/** `{ type, content }` of one SSE frame's `data:` line, or `null` when it is not a JSON event. */
function frameEvent(frame: string): { type: string; content?: string } | null {
  const dataLine = frame.split(/\r?\n/).find((line) => line.startsWith('data:'));
  if (!dataLine) return null;
  try {
    const payload = JSON.parse(dataLine.slice('data:'.length).trim()) as { type?: unknown; content?: unknown };
    if (typeof payload.type !== 'string') return null;
    return { type: payload.type, ...(typeof payload.content === 'string' ? { content: payload.content } : {}) };
  } catch {
    // swallow-ok: a frame that is not our JSON event is forwarded untouched.
    return null;
  }
}

/**
 * TASK-1079 r17 (D16) — the recorded-allergy guard for `?mode=stream`.
 *
 * The guard rewrites a claim INSIDE the text ("No known allergies" -> the recorded allergy), so tokens
 * already sent cannot be corrected afterwards. A pre-summary is short and its reader waits for the whole
 * panel, so the text is HELD: `chunk` frames are withheld, and when the generation ends (the terminal
 * `done` / `error` frame, or the stream closing) ONE `chunk` frame carrying the guarded text is released
 * ahead of it. Every other frame (`meta`, `reasoning`, `guardrail.notice`, the terminal frame with its
 * usage block) is forwarded byte-for-byte, in order. The wire shape is unchanged.
 */
export function guardPreSummaryStream(upstream: Readable, records: readonly PriorRecord[]): Readable {
  const decoder = new StringDecoder('utf8');
  let tail = '';
  let held = '';
  let firstChunkFrame: string | null = null;
  let released = false;

  const release = (push: (data: string) => void): void => {
    if (released || firstChunkFrame === null) return;
    released = true;
    const text = guardPreSummaryAllergies(held, records);
    const body = JSON.stringify({ type: 'chunk', content: text });
    // Re-use the first chunk frame (its `id:` / `event:` lines and line endings), replacing its data.
    push(firstChunkFrame.replace(/^data:.*$/m, () => `data: ${body}`));
  };

  const consume = (push: (data: string) => void, final: boolean): void => {
    for (;;) {
      const match = FRAME_END.exec(tail);
      if (!match) break;
      const end = match.index + match[0].length;
      const frame = tail.slice(0, end);
      tail = tail.slice(end);
      const event = frameEvent(frame);
      if (event?.type === 'chunk' && event.content !== undefined) {
        held += event.content;
        firstChunkFrame ??= frame;
        continue;
      }
      if (event?.type === 'done' || event?.type === 'error') release(push);
      push(frame);
    }
    if (final) {
      release(push);
      if (tail.length > 0) push(tail);
      tail = '';
    }
  };

  const guarded = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      tail += decoder.write(chunk);
      consume((data) => this.push(data), false);
      callback();
    },
    flush(callback) {
      tail += decoder.end();
      consume((data) => this.push(data), true);
      callback();
    },
  });
  upstream.on('error', (error) => guarded.destroy(error));
  guarded.on('close', () => upstream.destroy());
  return upstream.pipe(guarded);
}
