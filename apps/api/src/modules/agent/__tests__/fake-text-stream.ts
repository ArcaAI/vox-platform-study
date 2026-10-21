import { Readable } from 'node:stream';

/** One `apps/text` SSE frame, exactly as `/generate?stream` writes it (`StreamChunk` JSON in `data`). */
export function textFrame(event: string, payload: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify({ type: event, ...payload })}\n\n`;
}

/**
 * TASK-1086 — a TEXT `/generate` stream for the controller fixtures: the given content pieces as
 * `chunk` frames, then a `usage` frame and a `done` frame. A run's TEXT_GENERATION executor now
 * calls `invokeText(…, 'stream', { signal })` so the run can emit token frames.
 */
export function fakeTextStream(
  pieces: string[],
  usage: { prompt_tokens: number; completion_tokens: number } | null = null,
  tail: string[] = [],
): Readable {
  const frames = [
    ...pieces.map((content) => textFrame('chunk', { content })),
    ...(usage ? [textFrame('usage', { data: usage })] : []),
    ...(tail.length > 0 ? tail : [textFrame('done', { data: { finish_reason: 'stop' } })]),
  ];
  return Readable.from(frames.map((frame) => Buffer.from(frame, 'utf8')));
}

/**
 * An `invokeText` fake that honours the mode: a blocking call answers the whole result, a stream
 * call answers `{ stream }` carrying the same text as one chunk (so a run's events are unchanged:
 * one `output.text.delta`).
 */
export function modeAwareInvokeText(result: {
  text: string;
  provider?: string | null;
  model?: string | null;
  usage?: { promptTokens: number | null; completionTokens: number | null } | null;
}) {
  return async (_resolved: unknown, _tenantId: unknown, _body: unknown, mode: string) =>
    mode === 'stream'
      ? {
          stream: fakeTextStream(
            [result.text],
            result.usage ? { prompt_tokens: result.usage.promptTokens ?? 0, completion_tokens: result.usage.completionTokens ?? 0 } : null,
          ),
        }
      : { provider: 'lm-studio', model: 'gpt-x', usage: null, ...result };
}
