/**
 * TASK-1166 L3 — `POST internal/inference-attempts` accepts the agent an attempt ran for, as a slug
 * token, stores it on the row and reads it back. A value that could be a sentence is refused (AC-30).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { AiInferenceAttemptFactory } from '@arcaai/domains';

import { AiInferenceAttemptService } from '../ai-inference-attempt.service';
import { AiInferenceAttemptDtoMapper } from '../ai-inference-attempt.dto.mapper';

const item = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  idempotencyKey: 'key-1',
  requestId: 'req-1',
  tier: 1,
  candidateKind: 'primary',
  attempt: 0,
  service: 'text',
  operation: 'generate',
  provider: 'openai-compatible',
  startedAt: '2026-11-04T10:00:00.000Z',
  status: 'ok',
  ...overrides,
});

describe('inference attempt ingest — agentSlug (TASK-1166 L3)', () => {
  let appendMany: ReturnType<typeof vi.fn>;
  let service: AiInferenceAttemptService;

  beforeEach(() => {
    appendMany = vi.fn().mockImplementation(async (entities: unknown[]) => ({ inserted: entities.length, duplicates: 0 }));
    service = new AiInferenceAttemptService({ appendMany, findAll: vi.fn() } as never);
  });

  it('stores the slug on the row, and leaves it null when absent', async () => {
    await service.recordBatch('tenant-1', [item({ agentSlug: 'clinic-summarizer' }), item({ idempotencyKey: 'key-2' })]);

    const [withAgent, without] = appendMany.mock.calls[0][0];
    expect(withAgent.agentSlug).toBe('clinic-summarizer');
    expect(without.agentSlug).toBeNull();
  });

  it.each(['two words', '-leading', 'note: chest pain', 'a'.repeat(129), 'x\ny'])('refuses %j, naming the field only', async (agentSlug) => {
    const call = service.recordBatch('tenant-1', [item({ agentSlug })]);

    await expect(call).rejects.toBeInstanceOf(ArgumentInvalidException);
    await expect(service.recordBatch('tenant-1', [item({ agentSlug })])).rejects.toThrow('agentSlug');
    expect(appendMany).not.toHaveBeenCalled();
  });

  it('reads the slug back on the admin attempt row', () => {
    const entity = AiInferenceAttemptFactory.CreateAiInferenceAttempt({
      tenantId: 't',
      idempotencyKey: 'k',
      requestId: 'r',
      tier: 1,
      candidateKind: 'primary',
      attempt: 0,
      service: 'text',
      operation: 'generate',
      provider: 'p',
      startedAt: new Date('2026-11-04T10:00:00.000Z'),
      status: 'ok',
      agentSlug: 'a1',
    } as never);

    expect(AiInferenceAttemptDtoMapper.toResponse(entity).agentSlug).toBe('a1');
  });
});
