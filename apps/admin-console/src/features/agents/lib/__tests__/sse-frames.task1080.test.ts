/** TASK-1080 C1 #4 — `?mode=stream` frames, read off a fetch body (an EventSource cannot POST). */
import { describe, expect, it } from 'vitest';
import { readSseFrames } from '../sse-frames';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe('readSseFrames', () => {
  it('yields named frames across chunk boundaries and skips keepalive comments', async () => {
    const frames = [];
    for await (const frame of readSseFrames(streamOf(['event: meta\ndata: {"generation_id":"g"}\nid: g:0\n\n:keepalive\n\nevent: chu', 'nk\ndata: {"content":"Hel"}\n\r\nevent: chunk\ndata: {"content":"lo"}\n\n', 'event: done\ndata: {"finish_reason":"stop"}\n\n']))) {
      frames.push(frame);
    }
    expect(frames).toEqual([
      { event: 'meta', data: '{"generation_id":"g"}' },
      { event: 'chunk', data: '{"content":"Hel"}' },
      { event: 'chunk', data: '{"content":"lo"}' },
      { event: 'done', data: '{"finish_reason":"stop"}' },
    ]);
  });

  it('defaults the event name to message and joins multi-line data', async () => {
    const frames = [];
    for await (const frame of readSseFrames(streamOf(['data: a\ndata: b\n\n']))) frames.push(frame);
    expect(frames).toEqual([{ event: 'message', data: 'a\nb' }]);
  });
});
