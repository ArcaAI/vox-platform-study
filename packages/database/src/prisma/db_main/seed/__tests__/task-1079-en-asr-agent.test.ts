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

  // BUG-064 OD-2 (orchestrator under owner delegation, 2026-10-31) — no longer "never assigned":
  // it is assigned ONLY under the `language:en` selector, so an English request reaches it and
  // every other request keeps the untagged default.
  it('is never the DEFAULT assignment: the unqualified SPEECH_TO_TEXT row stays on realtime-transcription', () => {
    for (const rows of [PLATFORM_AGENT_ASSIGNMENTS, GLOBAL_AGENT_ASSIGNMENTS]) {
      const stt = rows.filter((r) => r.task === 'SPEECH_TO_TEXT');
      expect(stt.filter((r) => !r.selectorKey).map((r) => r.agentSlug)).toEqual([ASR_AGENT_SLUG]);
    }
  });

  it('BUG-064 OD-2 — is assigned under `language:en` at TENANT scope in both authoring tenants', () => {
    for (const rows of [PLATFORM_AGENT_ASSIGNMENTS, GLOBAL_AGENT_ASSIGNMENTS]) {
      const tagged = rows.filter((r) => r.agentSlug === EN_ASR_AGENT_SLUG);
      expect(tagged).toHaveLength(1);
      expect(tagged[0]).toMatchObject({ task: 'SPEECH_TO_TEXT', selectorKey: 'language:en' });
      expect(tagged[0]!.tenantId).toBe(rows[0]!.tenantId);
    }
  });
});
