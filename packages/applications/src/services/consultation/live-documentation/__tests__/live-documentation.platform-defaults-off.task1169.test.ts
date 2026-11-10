/** TASK-1169 AC-23 — the live `core.agent` candidate loop names a platform-defaults-off run-out. */
import { describe, expect, it, vi } from 'vitest';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import { LiveDocumentationService } from '../live-documentation.service';
import { PlatformDefaultsOffException } from '../../../agent';
import type { ResolvedTextCandidate, ResolvedTextGenerationSpec } from '../../../agent/text-generation-spec';

const TENANT = '50000000-0000-0000-0000-000000000001';
const candidate = (kind: string, model: string): ResolvedTextCandidate =>
  ({
    kind,
    agent: { slug: 'clinic-summarizer', versionId: 'a1', versionNumber: 1, tenantId: TENANT, source: 'explicit' },
    modelSlug: model,
    provider: 'vllm',
    model,
    resolvedPrompt: { source: 'inline', content: 'Write the note.' },
    instruction: { systemPrompt: 'Write the note.' },
    parameters: { responseFormat: 'text' },
    tools: [],
    fundingTier: 'tenant',
  }) as unknown as ResolvedTextCandidate;

const spec = (fallback: Record<string, unknown>): ResolvedTextGenerationSpec =>
  ({ schemaVersion: 1, agent: {}, primary: candidate('primary', 'm0'), fallback: { autoSwitch: true, chain: [candidate('fallback-model', 'm1')], ...fallback } }) as never;

const parts = { instructions: 'Write the note.', instructionParts: [{ key: 'contract', text: 'Write the note.' }], blocks: [{ key: 'transcript', label: 'Transcript', content: 'Cough.' }] };

function build(rejection: () => unknown) {
  const post = vi.fn().mockImplementation(() => Promise.reject(rejection()));
  const service = new LiveDocumentationService(
    { axiosRef: { post }, post } as never,
    { get: vi.fn() } as never,
    { get: vi.fn().mockResolvedValue(null), publish: vi.fn() } as never,
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
    undefined,
    undefined,
    {} as never,
    { encrypt: vi.fn(), decrypt: vi.fn(), getSecretOptional: vi.fn().mockResolvedValue('svc-token') } as never,
    undefined,
    { resolveEffective: vi.fn(async () => ({ value: undefined, sourceScope: 'code-default' })) } as never,
    undefined,
    { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() } as never,
    { resolveForSession: vi.fn() } as never,
  );
  const call = (fallback: Record<string, unknown>, signal?: AbortSignal) =>
    (service as unknown as { callText(...args: unknown[]): Promise<unknown> }).callText(parts, TENANT, signal, undefined, undefined, undefined, { spec: spec(fallback), overrides: {} });
  return { call, post };
}

describe('callText on a bound core.agent', () => {
  it('throws PlatformDefaultsOffException when every candidate failed and the spec is flagged', async () => {
    const h = build(() => new Error('provider down'));
    const error = await h.call({ platformDefaultsOff: true }).catch((e) => e);
    expect(error).toBeInstanceOf(PlatformDefaultsOffException);
    expect(error.getResponse()).toMatchObject({ code: PLATFORM_DEFAULTS_OFF });
    expect(h.post).toHaveBeenCalledTimes(2);
  });

  it('rethrows the last candidate error without the flag', async () => {
    const h = build(() => new Error('provider down'));
    await expect(h.call({})).rejects.toThrow('provider down');
  });

  it('keeps the abort error when the flush was aborted', async () => {
    const controller = new AbortController();
    const h = build(() => {
      controller.abort();
      return new Error('aborted call');
    });
    await expect(h.call({ platformDefaultsOff: true }, controller.signal)).rejects.toThrow('aborted call');
  });
});
