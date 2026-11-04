/**
 * TASK-1150 (OD-4) — the SYSTEM elections for the three chain task keys come from whichever model
 * holds `AiModel.isPlatformDefaultFor`, and a re-seed never replaces an admin's election.
 */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '../00-constants';
import { seedAiRoutingPolicy, SYSTEM_TASK_DEFAULT_FROM_CATALOGUE } from '../16-ai-routing-policy';

const HOLDERS: Record<string, { id: string; slug: string }> = {
  TEXT_GENERATION: { id: 'm-text', slug: 'lms-gemma-4-e2b-it-qat' },
  SPEECH_TO_TEXT: { id: 'm-stt', slug: 'arcaai-whisper-large-ml-en-gguf' },
  TEXT_TO_SPEECH: { id: 'm-tts', slug: 'kokoro' },
};

function client(elected: Set<string> = new Set(), holders = HOLDERS) {
  const created: Array<Record<string, unknown>> = [];
  return {
    created,
    aiRoutingPolicy: {
      findFirst: vi.fn(async ({ where }: { where: { taskKey: string } }) => (elected.has(where.taskKey) ? { id: 'admin-row' } : null)),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return data;
      }),
    },
    aiModel: {
      findFirst: vi.fn(async ({ where }: { where: { slug?: string; isPlatformDefaultFor?: { has: string } } }) =>
        where.isPlatformDefaultFor ? (holders[where.isPlatformDefaultFor.has] ?? null) : { id: `model-${where.slug}`, slug: where.slug },
      ),
    },
  };
}

describe('seedAiRoutingPolicy — the chain task defaults', () => {
  it('declares one deterministic row per chain key', () => {
    expect(SYSTEM_TASK_DEFAULT_FROM_CATALOGUE.map((r) => r.taskKey).sort()).toEqual(['stt.transcribe', 'text.generation', 'tts.synthesize']);
    expect(new Set(SYSTEM_TASK_DEFAULT_FROM_CATALOGUE.map((r) => r.id)).size).toBe(3);
  });

  it('elects the holder of isPlatformDefaultFor, active and on the SYSTEM tier', async () => {
    const c = client();
    await seedAiRoutingPolicy(c as never);
    const text = c.created.find((row) => row.taskKey === 'text.generation');
    expect(text).toMatchObject({ tenantId: SYSTEM_TENANT_ID, modelId: 'm-text', isDefault: true, status: 'ACTIVE', taskKind: 'TEXT_GENERATION' });
    expect(c.created.find((row) => row.taskKey === 'stt.transcribe')).toMatchObject({ modelId: 'm-stt', taskKind: 'SPEECH_TO_TEXT' });
    expect(c.created.find((row) => row.taskKey === 'tts.synthesize')).toMatchObject({ modelId: 'm-tts', taskKind: 'TEXT_TO_SPEECH' });
  });

  it('never overwrites an existing election', async () => {
    const c = client(new Set(['text.generation']));
    await seedAiRoutingPolicy(c as never);
    expect(c.created.some((row) => row.taskKey === 'text.generation')).toBe(false);
  });

  it('with no holder the key is left unelected, so tier 3 is simply absent', async () => {
    const c = client(new Set(), { ...HOLDERS, TEXT_TO_SPEECH: undefined as never });
    const result = await seedAiRoutingPolicy(c as never);
    expect(c.created.some((row) => row.taskKey === 'tts.synthesize')).toBe(false);
    expect(result.unresolved).toBeGreaterThanOrEqual(1);
  });
});
