/**
 * TASK-1101 OD-4 — `POST :id/summary/async` asks the summary-trigger service whether the
 * consultation may be summarised, AFTER the ownership check and BEFORE anything is persisted or started.
 */
import 'reflect-metadata';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationController } from '../consultation.controller';

const TENANT = '10000000-0000-0000-0000-000000000001';

function build(opts: { notFound?: boolean; refuse?: boolean } = {}) {
  const order: string[] = [];
  const owned = {
    id: 'c-1',
    doctorId: 'doc-1',
    patientId: 'p',
    status: 'RECORDING',
    departmentId: 'd-1',
    currentEncounterSeq: 2,
    metadata: { stamp: true },
  };
  const summaryTrigger = {
    assertRequestable: vi.fn(async () => {
      order.push('assert');
      if (opts.refuse) throw new ConflictException({ code: 'CONSULTATION_NOT_STOPPED' });
    }),
  };
  const consultationJobService = {
    registerHarnessNoteJob: vi.fn(),
    runIdempotent: vi.fn(async (_s: unknown, _i: unknown, create: () => Promise<unknown>) => {
      order.push('run');
      return { value: await create() };
    }),
  };
  const noteGenerationService = { generate: vi.fn(async () => ({ generator: 'harness', harnessJobId: 'harness-doc-1' })) };
  const controller = Object.create(ConsultationController.prototype) as ConsultationController;
  Object.assign(controller, {
    noteGenerationService,
    consultationJobService,
    summaryTrigger,
    cls: { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'doc-1' } : undefined)) },
    logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
    verifyConsultationOwnership: vi.fn(async () => {
      order.push('owner');
      if (opts.notFound) throw new NotFoundException();
      return owned;
    }),
  });
  return { controller, summaryTrigger, consultationJobService, noteGenerationService, order, owned };
}

describe('POST :id/summary/async — manual-trigger gate (TASK-1101)', () => {
  it('asks assertRequestable with the owned row, after ownership and before the idempotent start', async () => {
    const { controller, summaryTrigger, order, owned } = build();
    await controller.generateSummaryAsync('c-1', {} as never);
    // TASK-1127: `id` and `currentEncounterSeq` ride along so a STOPPED manual request can be checked for input.
    expect(summaryTrigger.assertRequestable).toHaveBeenCalledWith({
      id: 'c-1',
      tenantId: TENANT,
      departmentId: 'd-1',
      status: 'RECORDING',
      currentEncounterSeq: 2,
      metadata: owned.metadata,
    });
    expect(order).toEqual(['owner', 'assert', 'run']);
  });

  it('a refusal (409 CONSULTATION_NOT_STOPPED) starts nothing and persists nothing', async () => {
    const { controller, consultationJobService, noteGenerationService } = build({ refuse: true });
    await expect(controller.generateSummaryAsync('c-1', { documentTemplateSlug: 'x' } as never, 'k1')).rejects.toBeInstanceOf(ConflictException);
    expect(consultationJobService.runIdempotent).not.toHaveBeenCalled();
    expect(noteGenerationService.generate).not.toHaveBeenCalled();
  });

  it('a missing / foreign consultation is 404 before the state check', async () => {
    const { controller, summaryTrigger } = build({ notFound: true });
    await expect(controller.generateSummaryAsync('c-1', {} as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(summaryTrigger.assertRequestable).not.toHaveBeenCalled();
  });
});
