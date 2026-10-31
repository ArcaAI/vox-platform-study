/**
 * TASK-1114 OD-9 / AC-13 / AC-17 — the gateway half of a non-text DRAFT test.
 *
 * `AgentController` registers itself with the bench (`AgentDraftTestService.registerTaskRunner`)
 * and runs the draft — already resolved in memory, never by slug — through the SAME path its
 * published form runs: NER through `invokeNer` (a `test` run in the history, `AGENT_TEST` usage),
 * TTS through the speech proxy in blob mode (with the test-only voice / speed), ASR through the
 * batch job built from `resolveFromAgent` (never the slug cascade).
 */
import 'reflect-metadata';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { AgentController } from '../agent.controller';

const TENANT = '50000000-0000-0000-0000-000000000000';

function draft(task: string, slug: string) {
  return {
    agentId: 'draft-1',
    agentVersionId: 'draft-1',
    slug,
    versionNumber: 3,
    task,
    tenantId: TENANT,
    source: 'explicit',
    compiledConfig: { model: { slug: `${slug}-model`, provider: 'built-in' }, parameters: {} },
    models: [],
  };
}

type Deps = Partial<Record<number, unknown>>;

/** Positional construction: only the indices a case needs are supplied. */
function controller(deps: Deps) {
  const args: unknown[] = Array.from({ length: 25 }, (_, index) => deps[index]);
  args[0] = args[0] ?? {};
  args[3] = args[3] ?? { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'user-1' } : undefined)) };
  args[5] = args[5] ?? { getConfigValue: () => 'http://tts' };
  return new (AgentController as unknown as new (...a: unknown[]) => AgentController)(...args);
}

describe('AgentController as the draft-test task runner (TASK-1114)', () => {
  it('registers itself with the draft-test bench at module init', () => {
    const draftTests = { registerTaskRunner: vi.fn() };
    const instance = controller({ 24: draftTests });
    instance.onModuleInit();
    expect(draftTests.registerTaskRunner).toHaveBeenCalledWith(instance);
  });

  it('NER: runs the draft through invokeNer, records a TEST run and AGENT_TEST usage, answers the ner result', async () => {
    const resolved = draft('NAMED_ENTITY_RECOGNITION', 'ner-draft');
    const invocation = {
      inputProblems: vi.fn(() => []),
      invokeNer: vi.fn(async () => ({
        entities: [{ text: 'BP', label: 'VITAL', start: 0, end: 2 }],
        model: 'medical-ner',
        charCount: 9,
        inferenceMs: 4,
        totalMs: 11,
        device: 'cpu',
        vitals: [{ name: 'systolic', value: 120, unit: 'mmHg' }],
        modelVersion: 'v2',
      })),
    };
    const usageLedger = { recordUsage: vi.fn(async () => ({ written: 1 })) };
    const agentRuns = { record: vi.fn(async () => undefined) };
    const instance = controller({ 2: invocation, 9: usageLedger, 16: agentRuns });

    const result = await instance.runDraftTask({ resolved: resolved as never, tenantId: TENANT, input: { text: 'BP 120/80' } });

    expect(invocation.invokeNer).toHaveBeenCalledWith(resolved, TENANT, { text: 'BP 120/80' });
    expect(result).toMatchObject({
      kind: 'ner',
      entities: [{ text: 'BP', label: 'VITAL', start: 0, end: 2 }],
      vitals: [{ name: 'systolic', value: 120, unit: 'mmHg' }],
      metrics: { latencyMs: 11, inferenceMs: 4, device: 'cpu', charCount: 9, modelVersion: 'v2' },
    });
    expect(agentRuns.record).toHaveBeenCalledWith(expect.objectContaining({ slug: 'ner-draft', agentVersionId: 'draft-1', test: true }));
    const [usage] = usageLedger.recordUsage.mock.calls[0] as unknown as [{ common: { attributesJson: Record<string, unknown> } }];
    expect(usage.common.attributesJson).toMatchObject({ trigger: 'AGENT_TEST' });
  });

  it('TTS: synthesises the draft in blob mode with the test-only voice / speed, AGENT_TEST usage, and answers the tts result', async () => {
    const resolved = draft('TEXT_TO_SPEECH', 'tts-draft');
    const audio = Buffer.alloc(32_000);
    const post = vi.fn(async () => ({
      headers: { 'content-type': 'audio/pcm', 'x-tts-provider': 'kokoro', 'x-tts-sample-rate': '16000', 'x-tts-audio-format': 'pcm', 'x-tts-ttfa-ms': '50' },
      data: Readable.from([audio]),
    }));
    const usageLedger = { recordUsage: vi.fn(async () => ({ written: 1 })) };
    const media = { create: vi.fn(async () => ({ id: 'media-3' })) };
    const instance = controller({
      2: { buildSpeechRequest: vi.fn(() => ({ input: 'Hello', voice: 'af', model: 'kokoro', response_format: 'pcm', speed: 1 })) },
      4: { axiosRef: { post } },
      9: usageLedger,
      12: media,
      18: { getBucketByPurpose: vi.fn(async () => ({ name: 'tenant-audio' })), getBucketBySlug: vi.fn(async () => null) },
      19: { putObject: vi.fn(async () => undefined), presignGet: vi.fn(async () => 'https://signed/url') },
      20: { resolvePlatform: () => ({ value: 300 }) },
    });

    const result = await instance.runDraftTask({
      resolved: resolved as never,
      tenantId: TENANT,
      input: { text: 'Hello' },
      overrides: { voice: 'af_bella', speed: 1.4 },
    });

    const [, forwardBody, options] = post.mock.calls[0] as unknown as [string, Record<string, unknown>, { headers: Record<string, string> }];
    expect(forwardBody).toMatchObject({ voice: 'af_bella', speed: 1.4, input: 'Hello' });
    expect(options.headers.Accept).toBe('application/octet-stream');
    expect(result).toMatchObject({ kind: 'tts', mediaId: 'media-3', url: 'https://signed/url', format: 'pcm', sampleRate: 16_000, durationMs: 1000 });
    expect((result as { metrics: Record<string, unknown> }).metrics).toMatchObject({ ttfaMs: 50, provider: 'kokoro', model: 'tts-draft-model' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const [usage] = usageLedger.recordUsage.mock.calls[0] as unknown as [{ common: { attributesJson: Record<string, unknown> } }];
    expect(usage.common.attributesJson).toMatchObject({ trigger: 'AGENT_TEST' });
  });

  it('ASR: builds the session from the DRAFT (resolveFromAgent, never resolve) and answers the job to poll', async () => {
    const resolved = draft('SPEECH_TO_TEXT', 'asr-draft');
    const spec = { agent: { slug: 'asr-draft', versionId: 'draft-1' } };
    const asrResolver = { resolve: vi.fn(), resolveFromAgent: vi.fn(async () => ({ spec })) };
    const jobService = { createBatchJob: vi.fn(async () => ({ id: 'job-5', status: 'QUEUED' })), failJob: vi.fn() };
    const realtime = { dispatchDramatiqJob: vi.fn(async () => undefined) };
    const media = { fetchById: vi.fn(async () => ({ uri: 's3://tenant-audio/a.wav' })) };
    const instance = controller({ 10: jobService, 11: realtime, 12: media, 13: asrResolver });

    const result = await instance.runDraftTask({
      resolved: resolved as never,
      tenantId: TENANT,
      input: {},
      mediaId: 'media-1',
      overrides: { languageMode: 'en' },
    });

    expect(result).toEqual({ kind: 'stt', jobId: 'job-5' });
    expect(asrResolver.resolve).not.toHaveBeenCalled();
    expect(asrResolver.resolveFromAgent).toHaveBeenCalledWith(resolved, TENANT);
    expect(jobService.createBatchJob).toHaveBeenCalledWith(expect.objectContaining({ agentVersionId: 'draft-1', resolvedSpec: spec, mediaId: 'media-1' }));
    expect(realtime.dispatchDramatiqJob).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-5', languageMode: 'en', languageModeSource: 'request' }));
  });
});
