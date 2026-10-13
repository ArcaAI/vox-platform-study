/**
 * The STT aggregate TRANSCRIPT item belongs to the encounter it was recorded in.
 *
 * The consultation history lists a TRANSCRIPT item under ATTACHMENT, and both the streaming
 * finalize and the batch completion created it without an `encounterSeq` — every encounter's
 * transcript showed as an unscoped attachment. Both writers stamp the consultation's current
 * encounter, like every other encounter-scoped context write.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SttInternalService } from '../sttInternal.service';

const created: Array<Record<string, unknown>> = [];

function buildService(currentEncounterSeq: number | null) {
  const jobRepository = {
    findById: vi.fn(async () => ({ id: 'job-1', tenantId: 'tenant-1', consultationId: 'c-1', createdBy: 'user-1', setContextItem: vi.fn() })),
    findByIdOrNull: vi.fn(async () => null),
    update: vi.fn(async () => undefined),
  };
  const contextItemRepository = {
    findTranscripts: vi.fn(async () => []),
    encryptContentIntoEntity: vi.fn(async () => undefined),
    create: vi.fn(async (entity: Record<string, unknown>) => {
      created.push(entity);
      return entity;
    }),
  };
  const consultationRepository = { findByIdOrNull: vi.fn(async () => ({ id: 'c-1', currentEncounterSeq })) };
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? 'tenant-1' : null)) };
  const service = new SttInternalService(
    jobRepository as never,
    contextItemRepository as never,
    {} as never,
    {} as never,
    { emit: vi.fn() } as never,
    cls as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    consultationRepository as never,
  );
  return service;
}

beforeEach(() => {
  created.length = 0;
});

describe('SttInternalService — aggregate TRANSCRIPT encounter stamp', () => {
  it('a streaming finalize stamps the current encounter', async () => {
    await buildService(3).createTranscript({ tenantId: 'tenant-1', consultationId: 'c-1', transcriptText: 'hello there' } as never);
    expect(created).toHaveLength(1);
    expect(created[0].encounterSeq).toBe(3);
  });

  it('a batch completion stamps the current encounter', async () => {
    await buildService(2).createTranscript({ jobId: 'job-1', transcriptText: 'hello there' } as never);
    expect(created).toHaveLength(1);
    expect(created[0].encounterSeq).toBe(2);
  });

  it('a consultation with no encounter leaves it unset', async () => {
    await buildService(null).createTranscript({ tenantId: 'tenant-1', consultationId: 'c-1', transcriptText: 'hello there' } as never);
    expect(created[0].encounterSeq ?? null).toBeNull();
  });
});
