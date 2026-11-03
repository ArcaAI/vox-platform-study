/**
 * TASK-1127 AC-1 / AC-2 — `POST :id/summary/async` refuses the `transcription` body field with a typed 400
 * that names the working route, instead of accepting it (201) and never reading it.
 */
import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationController } from '../consultation.controller';

const TENANT = '10000000-0000-0000-0000-000000000001';

function build(opts: { notFound?: boolean } = {}) {
  const order: string[] = [];
  const owned = { id: 'c-1', doctorId: 'doc-1', patientId: 'p', status: 'STOPPED', departmentId: 'd-1', metadata: {} };
  const summaryTrigger = {
    assertRequestable: vi.fn(async () => {
      order.push('assert');
    }),
  };
  const documentTemplateOverride = { applyChoice: vi.fn() };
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
    documentTemplateOverride,
    cls: { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'doc-1' } : undefined)) },
    logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
    verifyConsultationOwnership: vi.fn(async () => {
      order.push('owner');
      if (opts.notFound) throw new NotFoundException();
      return owned;
    }),
  });
  return { controller, summaryTrigger, consultationJobService, noteGenerationService, documentTemplateOverride, order };
}

async function refusalOf(promise: Promise<unknown>): Promise<BadRequestException> {
  try {
    await promise;
  } catch (error) {
    return error as BadRequestException;
  }
  throw new Error('expected the request to be refused');
}

describe('POST :id/summary/async — the ignored `transcription` field (TASK-1127 AC-1)', () => {
  it('answers 400 SUMMARY_TRANSCRIPTION_NOT_ACCEPTED and names the working route', async () => {
    const { controller } = build();
    const error = await refusalOf(controller.generateSummaryAsync('c-1', { transcription: 'Patient reports burning feet.' } as never));
    expect(error).toBeInstanceOf(BadRequestException);
    const body = error.getResponse() as { code: string; message: string };
    expect(body.code).toBe('SUMMARY_TRANSCRIPTION_NOT_ACCEPTED');
    expect(body.message).toContain('POST consultations/:id/context');
    expect(body.message).toContain('TRANSCRIPT');
    expect(body.message).toContain('kindKey');
    expect(body.message).toContain('content');
  });

  it('starts nothing and persists nothing: no idempotent start, no generation, no sticky template', async () => {
    const { controller, consultationJobService, noteGenerationService, documentTemplateOverride } = build();
    await refusalOf(controller.generateSummaryAsync('c-1', { transcription: 'x', documentTemplateSlug: 'surg_soap_new_visit' } as never, 'k1'));
    expect(consultationJobService.runIdempotent).not.toHaveBeenCalled();
    expect(noteGenerationService.generate).not.toHaveBeenCalled();
    expect(documentTemplateOverride.applyChoice).not.toHaveBeenCalled();
  });

  it('refuses an empty-string transcription too: the key being present is the error', async () => {
    const { controller } = build();
    const error = await refusalOf(controller.generateSummaryAsync('c-1', { transcription: '' } as never));
    expect((error.getResponse() as { code: string }).code).toBe('SUMMARY_TRANSCRIPTION_NOT_ACCEPTED');
  });

  it('a missing / foreign consultation is still 404 first (no existence oracle)', async () => {
    const { controller } = build({ notFound: true });
    await expect(controller.generateSummaryAsync('c-1', { transcription: 'x' } as never)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('AC-2: a request without `transcription` is unchanged — ownership, trigger gate, idempotent start', async () => {
    const { controller, order, noteGenerationService } = build();
    const response = await controller.generateSummaryAsync('c-1', { sectionKeys: ['plan'] } as never);
    expect(order).toEqual(['owner', 'assert', 'run']);
    expect(noteGenerationService.generate).toHaveBeenCalledTimes(1);
    expect(response.jobId).toBe('harness-doc-1');
  });
});
