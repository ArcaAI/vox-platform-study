/**
 * TASK-1188 P2-OD-3 — the EXISTING TASK-1166 sweep also drives engine status. For a connection an
 * engine owns, the probe verdict is handed to the engine recorder (with the
 * `inference.health.engineDegradedAfterFailures` threshold); the engines are read in ONE query per
 * sweep; a connection no engine owns is untouched; no recorder wired = the sweep as before.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { AiProviderConnectionEntityMapper, AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { AiProviderConnectionEntity } from '@arcaai/domains';
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { InferenceEngineHealthRecorder } from '../../../inference-engine/inference-engine-health.recorder';
import { ProviderHealthServiceModule } from '../provider-health.module';
import { ProviderHealthService } from '../provider-health.service';
import { INFERENCE_HEALTH_DEFAULTS, INFERENCE_HEALTH_KEYS } from '../provider-health.constants';

const NOW = new Date('2026-11-23T12:00:00.000Z');

const row = (slug: string, baseUrl: string) =>
  AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'lm-studio',
    slug,
    baseUrl,
    enabled: true,
  } as any);

function harness(rows: AiProviderConnectionEntity[], probe: (slug: string) => unknown, settings: Record<string, unknown> = {}, withRecorder = true) {
  const mapper = AiProviderConnectionEntityMapper.getInstance();
  const baseClient = {
    aiProviderConnection: { findMany: vi.fn(async () => rows.map((r) => mapper.toPersistence(r))) },
    aiInferenceAttempt: { groupBy: vi.fn(async () => []) },
  };
  const engine = { id: 'engine-1', connectionId: rows[0]!.id, status: 'HEALTHY' };
  const recorder = {
    enginesFor: vi.fn(async () => new Map([[rows[0]!.id, engine]])),
    record: vi.fn(async () => true),
  };
  const service = new ProviderHealthService(
    { getValueWithDefault: (key: string, fallback: unknown) => (key in settings ? settings[key] : fallback) } as any,
    { baseClient } as any,
    { writeHealth: vi.fn(async () => 1) } as any,
    { test: vi.fn(async (_s: string, slug: string) => probe(slug)) } as any,
    undefined,
    withRecorder ? (recorder as any) : undefined,
  );
  return { service, recorder, engine };
}

describe('provider health sweep → engine status (TASK-1188 P2-OD-3)', () => {
  it('hands the engine-owned connection its probe verdict and the threshold; leaves other rows alone', async () => {
    const owned = row('lm-studio', 'http://hope-lmstudio:1234/v1');
    const plain = row('ollama', 'http://hope-ollama:11434/v1');
    const { service, recorder, engine } = harness([owned, plain], (slug) =>
      slug === 'lm-studio'
        ? { ok: false, message: 'The endpoint responded 503', probe: 'reachability' }
        : { ok: true, message: 'Connected', probe: 'reachability' },
    );
    await service.runSweep(NOW);
    expect(recorder.enginesFor).toHaveBeenCalledTimes(1);
    expect(recorder.enginesFor).toHaveBeenCalledWith([owned.id, plain.id]);
    expect(recorder.record).toHaveBeenCalledTimes(1);
    expect(recorder.record).toHaveBeenCalledWith(
      engine,
      { status: 'UNREACHABLE', detail: { errorClass: 'HttpServerError', httpStatus: 503 } },
      NOW,
      INFERENCE_HEALTH_DEFAULTS.engineDegradedAfterFailures,
    );
  });

  it('reads the threshold from the settings registry', async () => {
    const owned = row('lm-studio', 'http://hope-lmstudio:1234/v1');
    const { service, recorder } = harness([owned], () => ({ ok: true, message: 'Connected', probe: 'reachability' }), {
      [INFERENCE_HEALTH_KEYS.engineDegradedAfterFailures]: 5,
    });
    await service.runSweep(NOW);
    expect(recorder.record.mock.calls[0]![3]).toBe(5);
  });

  it('without the recorder the sweep runs exactly as before', async () => {
    const owned = row('lm-studio', 'http://hope-lmstudio:1234/v1');
    const { service } = harness([owned], () => ({ ok: true, message: 'Connected', probe: 'reachability' }), {}, false);
    await expect(service.runSweep(NOW)).resolves.toMatchObject({ probed: 1, healthy: 1 });
  });

  it('defaults to 3 consecutive failures (owner decision P2-OD-3)', () => {
    expect(INFERENCE_HEALTH_DEFAULTS.engineDegradedAfterFailures).toBe(3);
    expect(INFERENCE_HEALTH_KEYS.engineDegradedAfterFailures).toBe('inference.health.engineDegradedAfterFailures');
  });

  it('the health module provides the recorder, and the service injects it by class token', () => {
    expect(Reflect.getMetadata('providers', ProviderHealthServiceModule)).toContain(InferenceEngineHealthRecorder);
    const injected: Array<{ index: number; param: unknown }> = Reflect.getMetadata('self:paramtypes', ProviderHealthService) ?? [];
    expect(injected).toContainEqual({ index: 5, param: InferenceEngineHealthRecorder });
  });
});
