import { describe, expect, it } from 'vitest';
import { SEED_TENANT_ID, SYSTEM_TENANT_ID } from '../00-constants';
import {
  ASR_AGENT_SLUG,
  EN_ASR_AGENT_SLUG,
  GLOBAL_AGENT_ASSIGNMENTS,
  GLOBAL_AGENT_SPECS,
  PLATFORM_AGENT_ASSIGNMENTS,
  PLATFORM_AGENT_SPECS,
} from '../25-agents';

describe('TASK-1079 D1(a) — the English-only ASR agent', () => {
  it('has the exact slug ALaaS configures', () => {
    expect(EN_ASR_AGENT_SLUG).toBe('realtime-transcription-en');
  });

  it.each([
    ['SYSTEM', PLATFORM_AGENT_SPECS, SYSTEM_TENANT_ID],
    ['Global', GLOBAL_AGENT_SPECS, SEED_TENANT_ID],
  ])('%s carries it PUBLISHED, English-pinned, on the turbo int8 model with no fallback', (_n, specs, tenantId) => {
    const spec = specs.find((s) => s.slug === EN_ASR_AGENT_SLUG)!;
    expect(spec).toMatchObject({
      tenantId,
      task: 'SPEECH_TO_TEXT',
      status: 'PUBLISHED',
      isActive: true,
      modelSlug: 'faster-whisper-large-v3-turbo-int8',
      fallbackModelSlugs: [],
    });
    const ml = specs.find((s) => s.slug === ASR_AGENT_SLUG)!;
    const params = spec.parameters as Record<string, any>;
    const mlParams = ml.parameters as Record<string, any>;
    expect(params.decoding).toMatchObject({ languageMode: 'en', codeSwitching: false });
    expect(params.streaming).toEqual(mlParams.streaming);
    expect(params.audioFrontEnd).toEqual(mlParams.audioFrontEnd);
    expect(spec.instruction).toEqual(ml.instruction);
    expect(spec.id).not.toBe(ml.id);
  });

  it('is never the default assignment: SPEECH_TO_TEXT stays on realtime-transcription', () => {
    for (const rows of [PLATFORM_AGENT_ASSIGNMENTS, GLOBAL_AGENT_ASSIGNMENTS]) {
      expect(rows.filter((r) => r.agentSlug === EN_ASR_AGENT_SLUG)).toEqual([]);
      expect(rows.find((r) => r.task === 'SPEECH_TO_TEXT')!.agentSlug).toBe(ASR_AGENT_SLUG);
    }
  });
});
