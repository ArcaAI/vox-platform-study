import { StringDecoder } from 'node:string_decoder';
import { Transform, type Readable } from 'node:stream';
import {
  guardLine,
  guardPreSummaryAllergies,
  missingAllergiesTail,
  recordedAllergies,
  type PriorRecord,
} from '../consultation/summary/pre-summary-allergy-guard';
import {
  guardPreSummaryRecords,
  markStoppedLine,
  preSummaryToday,
  preSummaryWarningsTail,
  stoppedMedicationsFromRecords,
} from '../consultation/summary/pre-summary-stopped-medications';
import type { MedicationStatusVocabulary } from '../consultation/note-composition/medication-status';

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

/** The blocking path: the allergies, then the stopped drugs and the warning lines (TASK-1122). */
export function guardAgentPreSummary(
  text: string,
  records: readonly PriorRecord[],
  vocabulary: MedicationStatusVocabulary | null | undefined,
): string {
  return guardPreSummaryRecords(
    guardPreSummaryAllergies(text, records),
    records,
    records.map((record) => record.text ?? ''),
    preSummaryToday(),
    vocabulary,
  );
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
 * `template` (a `chunk` frame) with its `data:` line carrying `content`; its other lines and line endings kept.
 * Without `keepId` the `id:` line is dropped: one upstream frame can release several chunks, and an SSE
 * id is an identity — repeating it makes an id-deduping consumer discard every frame after the first.
 */
function chunkFrame(template: string, content: string, keepId: boolean): string {
  const eol = /\r\n/.test(template) ? '\r\n' : '\n';
  const lines = template.replace(/(?:\r?\n)+$/, '').split(/\r?\n/);
  const dataAt = lines.findIndex((line) => line.startsWith('data:'));
  const head = lines.filter((line, index) => (!line.startsWith('data:') || index === dataAt) && (keepId || !/^id:/.test(line)));
  const body = `data: ${JSON.stringify({ type: 'chunk', content })}`;
  return `${head.map((line) => (line.startsWith('data:') ? body : line)).join(eol)}${eol}${eol}`;
}

/**
 * TASK-1079 r17 (D16) + TASK-1091 (Option A) — the recorded-allergy guard for `?mode=stream`.
 *
 * The guard rewrites a claim INSIDE a line ("No known allergies" -> the recorded allergy), and never
 * looks across lines (`guardLine`), so the text is released LINE BY LINE:
 *
 *  - when the invocation's records state no allergy the guard is the identity, and `upstream` itself is
 *    returned (word-by-word, byte-for-byte);
 *  - otherwise each completed line is released, guarded, as its own `chunk` frame the moment its newline
 *    arrives; a partial line is never released. When the generation ends (the terminal `done` / `error`
 *    frame, or the stream closing) the trailing partial line is guarded and released, then the
 *    missing-allergen append (`missingAllergiesTail`) as a final chunk, ahead of the terminal frame.
 *
 * Trailing whitespace of the released text is held back until more text follows, because the append
 * replaces it (`guarded.trimEnd() + tail`) — so the joined chunks are EXACTLY
 * `guardPreSummaryAllergies(full text)` for any chunking. Every other frame (`meta`, `reasoning`,
 * `guardrail.notice`, the terminal frame with its usage block) is forwarded byte-for-byte, in order. The
 * wire shape is unchanged; a released chunk re-uses the `event:` line of the frame that completed it, and
 * its `id:` line only for the FIRST chunk released from that frame — every later one (and the allergy
 * append) carries no `id:`, so no SSE id is ever repeated (TASK-1092 P1).
 *
 * TASK-1122 — a stopped drug is marked by the same per-line release (`markStoppedLine`), so a line is never
 * shown unmarked. `warnings` adds the AC-15 warning lines ahead of the terminal frame; with nothing to mark
 * and that option, frames pass through unchanged, word by word, while the text is read for the warning.
 */
export function guardPreSummaryStream(
  upstream: Readable,
  records: readonly PriorRecord[],
  options: { warnings?: boolean; vocabulary?: MedicationStatusVocabulary | null } = {},
): Readable {
  const allergies = recordedAllergies(records);
  const stopped = stoppedMedicationsFromRecords(records, preSummaryToday(), options.vocabulary);
  const inputs = records.map((record) => record.text ?? '');
  const passThrough = allergies.length === 0 && stopped.length === 0;
  if (passThrough && !options.warnings) return upstream;
  const guardOf = (line: string): string => markStoppedLine(guardLine(line, allergies), stopped);

  const decoder = new StringDecoder('utf8');
  let tail = '';
  /** Text of the current, not yet completed, line. */
  let partial = '';
  /** Everything guarded so far (released or held whitespace) — what the append is decided over. */
  let guarded = '';
  /** Trailing whitespace of `guarded` not yet released. */
  let heldWhitespace = '';
  let template: string | null = null;
  /** Whether the current template's `id:` has not yet been spent on a released chunk. */
  let idUnspent = false;
  let finished = false;

  const synthesize = (content: string): string => {
    const frame = chunkFrame(template!, content, idUnspent);
    idUnspent = false;
    return frame;
  };

  const release = (push: (data: string) => void, text: string): void => {
    guarded += text;
    const buffered = heldWhitespace + text;
    const visible = buffered.trimEnd();
    heldWhitespace = buffered.slice(visible.length);
    if (visible) push(synthesize(visible));
  };

  const finish = (push: (data: string) => void): void => {
    if (finished || template === null) return;
    finished = true;
    if (partial) release(push, guardOf(partial));
    partial = '';
    const append = missingAllergiesTail(guarded, allergies);
    const warnings = options.warnings ? preSummaryWarningsTail(guarded, inputs) : null;
    if (append !== null || warnings !== null) push(synthesize(`${append ?? ''}${warnings ?? ''}`));
    else if (heldWhitespace) push(synthesize(heldWhitespace));
    heldWhitespace = '';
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
        // Text after the generation ended is dropped, as before: it could only reach the client unguarded.
        if (finished) continue;
        template = frame;
        if (passThrough) {
          guarded += event.content;
          push(frame);
          continue;
        }
        idUnspent = true;
        partial += event.content;
        for (let newline = partial.indexOf('\n'); newline >= 0; newline = partial.indexOf('\n')) {
          const line = partial.slice(0, newline);
          partial = partial.slice(newline + 1);
          release(push, `${guardOf(line)}\n`);
        }
        continue;
      }
      if (event?.type === 'done' || event?.type === 'error') finish(push);
      push(frame);
    }
    if (final) {
      finish(push);
      if (tail.length > 0) push(tail);
      tail = '';
    }
  };

  const stream = new Transform({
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
  upstream.on('error', (error) => stream.destroy(error));
  stream.on('close', () => upstream.destroy());
  return upstream.pipe(stream);
}
