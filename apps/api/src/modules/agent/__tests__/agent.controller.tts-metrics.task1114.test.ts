/**
 * TASK-1114 OD-11 / AC-15 — the `X-Tts-*` headers the gateway already receives from apps/tts are
 * mapped onto `metrics` in the `delivery: 'blob'` JSON (frozen W1 names). A header apps/tts did not
 * send is absent from `metrics` — never a guessed value.
 */
import 'reflect-metadata';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { AgentController } from '../agent.controller';

const TENANT = '50000000-0000-0000-0000-000000000000';
const RESOLVED = {
  agentId: 'a-tts',
  agentVersionId: 'a-tts',
  slug: 'calm-voice',
  versionNumber: 1,
  task: 'TEXT_TO_SPEECH',
  tenantId: TENANT,
  source: 'explicit',
  compiledConfig: { model: { slug: 'kokoro', provider: 'built-in' }, parameters: { voice: 'af', format: 'pcm' } },
  models: [],
};

function fakeRes() {
  const res = {
    headers: {} as Record<string, string>,
    chunks: [] as Buffer[],
    statusCode: 0,
    body: undefined as unknown,
    setHeader: vi.fn((k: string, v: string) => void (res.headers[k] = v)),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: Buffer) => void res.chunks.push(chunk)),
    end: vi.fn(),
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((body: unknown) => void (res.body = body)),
    on: vi.fn(),
  };
  return res;
}

function make(extraHeaders: Record<string, string> = {}) {
  const audio = Buffer.alloc(32_000); // 1 s of PCM16 mono at 16 kHz
  const post = vi.fn(async () => ({
    headers: {
      'content-type': 'audio/pcm',
      'x-tts-provider': 'kokoro',
      'x-tts-sample-rate': '16000',
      'x-tts-audio-format': 'pcm',
      ...extraHeaders,
    },
    data: Readable.from([audio.subarray(0, 16_000), audio.subarray(16_000)]),
  }));
  const usageLedger = { recordUsage: vi.fn(async () => ({ written: 1 })) };
  const media = { create: vi.fn(async (request: Record<string, unknown>) => ({ id: 'media-7', ...request })) };
  const blobStorage = { putObject: vi.fn(async () => undefined), presignGet: vi.fn(async () => 'https://signed/url') };
  const tenantBuckets = { getBucketByPurpose: vi.fn(async () => ({ name: 'tenant-audio' })), getBucketBySlug: vi.fn(async () => null) };
  const controller = new AgentController(
    {} as never,
    { resolve: vi.fn(async () => RESOLVED) } as never,
    {
      buildSpeechRequest: vi.fn(() => ({ input: 'Hello there', voice: 'af', model: 'kokoro', response_format: 'pcm' })),
    } as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : undefined)) } as never,
    { axiosRef: { post } } as never,
    { getConfigValue: () => 'http://tts' } as never,
    undefined,
    undefined,
    { assertMeterQuota: vi.fn(async () => undefined) } as never,
    usageLedger as never,
    undefined,
    undefined,
    media as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    tenantBuckets as never,
    blobStorage as never,
    { resolvePlatform: () => ({ value: 300 }) } as never,
  );
  return { controller, post, usageLedger, media, blobStorage, audio };
}

describe('POST /agents/:slug/speech — blob metrics (TASK-1114)', () => {
  it('maps every X-Tts-* header onto metrics with the frozen names', async () => {
    const { controller } = make({
      'x-tts-ttfa-ms': '180',
      'x-tts-synthesis-ms': '640',
      'x-tts-audio-seconds': '1.0',
      'x-tts-characters': '11',
      'x-tts-device': 'cuda',
      'x-tts-connection-id': 'conn-9',
      'x-tts-byte-source': 'wire',
      'x-tts-response-bytes': '32000',
    });
    const res = fakeRes();
    await controller.speech('calm-voice', { text: 'Hello there', delivery: 'blob' }, res as never);
    expect((res.body as { metrics?: unknown }).metrics).toEqual({
      ttfaMs: 180,
      synthesisMs: 640,
      audioSeconds: 1,
      characters: 11,
      sampleRate: 16_000,
      format: 'pcm',
      device: 'cuda',
      provider: 'kokoro',
      model: 'kokoro',
      connectionId: 'conn-9',
      byteSource: 'wire',
      responseBytes: 32_000,
    });
  });

  it('a streamed synthesis has no synthesisMs, and an off-vocabulary device is dropped', async () => {
    const { controller } = make({ 'x-tts-ttfa-ms': '95', 'x-tts-device': 'gpu' });
    const res = fakeRes();
    await controller.speech('calm-voice', { text: 'Hello there', delivery: 'blob' }, res as never);
    const metrics = (res.body as { metrics: Record<string, unknown> }).metrics;
    expect(metrics).toMatchObject({ ttfaMs: 95, characters: 11, sampleRate: 16_000, format: 'pcm', provider: 'kokoro', model: 'kokoro' });
    expect(metrics).not.toHaveProperty('synthesisMs');
    expect(metrics).not.toHaveProperty('device');
    expect(metrics).not.toHaveProperty('connectionId');
    // The relay's own byte count stands in for an unreported one, declared as an app-level count.
    expect(metrics).toMatchObject({ responseBytes: 32_000, byteSource: 'app' });
  });
});
