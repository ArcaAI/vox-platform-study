/**
 * TASK-1150 (OD-4) — the SYSTEM elections for the three chain task keys come from whichever SEED
 * DEFINITION elects the kind (`isPlatformDefaultFor`, a seed-local input since TASK-1166 OD-16 dropped
 * the column), resolved by slug; and a re-seed never replaces an admin's election.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '../00-constants';
import { seedAiRoutingPolicy, seededPlatformDefaultSlug, SYSTEM_TASK_DEFAULT_FROM_CATALOGUE } from '../16-ai-routing-policy';

const CATALOG = [
  { slug: 'lms-gemma-4-e2b-it-qat', isPlatformDefaultFor: ['TEXT_GENERATION' as const] },
  { slug: 'arcaai-whisper-large-ml-en-gguf', isPlatformDefaultFor: ['SPEECH_TO_TEXT' as const] },
  { slug: 'kokoro', isPlatformDefaultFor: ['TEXT_TO_SPEECH' as const] },
  // A disabled definition never elects, even when it names the kind.
  { slug: 'disabled-tts', resourceStatus: 'DISABLED' as const, isPlatformDefaultFor: ['TEXT_TO_SPEECH' as const] },
];

function client(elected: Set<string> = new Set()) {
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
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        // OD-16 — the column is gone: the seed may only ever look a model up by slug.
        expect(where).not.toHaveProperty('isPlatformDefaultFor');
        return { id: `model-${String(where.slug)}`, slug: where.slug };
      }),
    },
  };
}

describe('seedAiRoutingPolicy — the chain task defaults', () => {
  it('declares one deterministic row per chain key', () => {
    expect(SYSTEM_TASK_DEFAULT_FROM_CATALOGUE.map((r) => r.taskKey).sort()).toEqual(['stt.transcribe', 'text.generation', 'tts.synthesize']);
    expect(new Set(SYSTEM_TASK_DEFAULT_FROM_CATALOGUE.map((r) => r.id)).size).toBe(3);
  });

  it('elects the seed definition that elects the kind, by slug, active and on the SYSTEM tier', async () => {
    const c = client();
    await seedAiRoutingPolicy(c as never, CATALOG);
    const text = c.created.find((row) => row.taskKey === 'text.generation');
    expect(text).toMatchObject({ tenantId: SYSTEM_TENANT_ID, modelId: 'model-lms-gemma-4-e2b-it-qat', isDefault: true, status: 'ACTIVE', taskKind: 'TEXT_GENERATION' });
    expect(c.created.find((row) => row.taskKey === 'stt.transcribe')).toMatchObject({ modelId: 'model-arcaai-whisper-large-ml-en-gguf', taskKind: 'SPEECH_TO_TEXT' });
    expect(c.created.find((row) => row.taskKey === 'tts.synthesize')).toMatchObject({ modelId: 'model-kokoro', taskKind: 'TEXT_TO_SPEECH' });
  });

  it('the shipped catalogue elects one definition per chain kind', () => {
    for (const row of SYSTEM_TASK_DEFAULT_FROM_CATALOGUE) expect(seededPlatformDefaultSlug(row.taskKind)).toEqual(expect.any(String));
  });

  it('never overwrites an existing election', async () => {
    const c = client(new Set(['text.generation']));
    await seedAiRoutingPolicy(c as never, CATALOG);
    expect(c.created.some((row) => row.taskKey === 'text.generation')).toBe(false);
  });

  it('with no holder the key is left unelected, so tier 3 is simply absent', async () => {
    const c = client();
    const result = await seedAiRoutingPolicy(
      c as never,
      CATALOG.filter((m) => m.slug !== 'kokoro'),
    );
    expect(c.created.some((row) => row.taskKey === 'tts.synthesize')).toBe(false);
    expect(result.unresolved).toBeGreaterThanOrEqual(1);
  });
});

describe('the migration that lands these rows on a database that does not re-seed', () => {
  const MIGRATION = readFileSync(resolve(__dirname, '../../migrations/20261105090000_task_1150_platform_chain_defaults/migration.sql'), 'utf8');

  it('elects exactly the rows the seed declares', () => {
    for (const row of SYSTEM_TASK_DEFAULT_FROM_CATALOGUE) {
      expect(MIGRATION).toContain(`('${row.id}', '${row.taskKey}', '${row.taskKind}')`);
    }
    expect(MIGRATION.match(/\('89000000-/g)).toHaveLength(SYSTEM_TASK_DEFAULT_FROM_CATALOGUE.length);
  });

  it('keeps the seed rule: create-only, so an existing election stays', () => {
    expect(MIGRATION).toContain('NOT EXISTS');
    expect(MIGRATION).toContain('ON CONFLICT');
    expect(MIGRATION).not.toMatch(/\b(UPDATE|DELETE)\b/);
  });
});
