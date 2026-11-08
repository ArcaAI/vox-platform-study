/**
 * TASK-1166 OD-16 — `findPlatformDefaultsFor` reads the election from the SYSTEM `AiRoutingPolicy`
 * default row for the kind's election key; the dropped `AiModel.isPlatformDefaultFor` column is never
 * named. A kind with no election key answers `[]` without a query.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { AiModelRepository, PLATFORM_DEFAULT_TASK_KEY_BY_KIND } from '../AiModelRepository';
import { AiTaskKind } from '../../../../enums';

const SYSTEM = '00000000-0000-0000-0000-000000000000';

function makeRepo() {
  const delegate = { findMany: vi.fn(async () => []) };
  const unitOfWork = { getDatabaseService: () => ({ aiModel: delegate }) };
  const repo = new AiModelRepository(unitOfWork as any);
  const tx = { aiModel: { findMany: vi.fn(async () => []) } };
  return { repo, delegate, tx };
}

describe('AiModelRepository.findPlatformDefaultsFor (TASK-1166 OD-16)', () => {
  it('maps exactly the three inference kinds to their routing task keys', () => {
    expect(PLATFORM_DEFAULT_TASK_KEY_BY_KIND).toEqual({
      TEXT_GENERATION: 'text.generation',
      SPEECH_TO_TEXT: 'stt.transcribe',
      TEXT_TO_SPEECH: 'tts.synthesize',
    });
  });

  it('filters ENABLED models on the tier’s live default routing row for the kind’s key, on both lanes', async () => {
    const { repo, delegate, tx } = makeRepo();
    await repo.findPlatformDefaultsFor(SYSTEM, AiTaskKind.TEXT_GENERATION);
    await repo.findPlatformDefaultsFor(SYSTEM, AiTaskKind.SPEECH_TO_TEXT, tx);
    const expected = (taskKey: string) => ({
      tenantId: SYSTEM,
      resourceStatus: 'ENABLED',
      routingPolicies: { some: { tenantId: SYSTEM, taskKey, isDefault: true, resourceStatus: { not: 'DELETED' } } },
    });
    expect((delegate.findMany.mock.calls[0] as any[])[0].where).toEqual(expected('text.generation'));
    expect((tx.aiModel.findMany.mock.calls[0] as any[])[0].where).toEqual(expected('stt.transcribe'));
  });

  it('a kind with no election key has no platform default and costs no query', async () => {
    const { repo, delegate } = makeRepo();
    expect(await repo.findPlatformDefaultsFor(SYSTEM, AiTaskKind.EMBEDDING)).toEqual([]);
    expect(delegate.findMany).not.toHaveBeenCalled();
  });
});
