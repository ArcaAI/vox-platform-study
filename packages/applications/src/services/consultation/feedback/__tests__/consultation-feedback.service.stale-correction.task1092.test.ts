/**
 * TASK-1092 X1 — a correction (a "save") made against a superseded note version must not
 * overwrite the newer version.
 *
 * Round 17: the clinician's section correction became NOTE v4; the doctor's Save — text edited
 * from v3, without that correction — then became v5 and the correction was lost in the signed
 * note. A correction carries the version it was edited from (`correction.expectedVersion`, or
 * the explicit `target.versionNumber` it names); one behind the item's current version is a 412
 * carrying `currentVersion`, and nothing is written. A correction naming no base version keeps
 * working (additive contract) but is logged as unguarded.
 *
 * Same harness as consultation-feedback.service.task1045.test.ts.
 */

import { ConsultationFeedbackEntity } from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JobIdempotencyService } from '../../jobs/job-idempotency.service';
import { ConsultationFeedbackService } from '../consultation-feedback.service';
import { FeedbackProvenanceResolver } from '../feedback-provenance';
import { CreateFeedbackRequest } from '../dto';

const TENANT = 'tenant-1';
const CONSULTATION = 'consultation-1';
const DOCTOR = 'doctor-1';
const USER = 'user-1';
const ITEM = 'item-note-1';
const TX = { __tx: true };

const human = { userId: USER, isMachine: false };

function makeConsultation(overrides: Record<string, unknown> = {}) {
  return { id: CONSULTATION, tenantId: TENANT, doctorId: DOCTOR, currentEncounterSeq: 2, ...overrides };
}

function makeItem(overrides: Record<string, unknown> = {}) {
  return { id: ITEM, tenantId: TENANT, consultationId: CONSULTATION, currentVersionNumber: 3, encounterSeq: 1, ...overrides };
}

/** An in-memory stand-in for the Redis calls JobIdempotencyService makes. */
function makeCache() {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    setex: vi.fn(async (k: string, _ttl: number, v: string) => {
      store.set(k, v);
    }),
    del: vi.fn(async (k: string) => {
      store.delete(k);
    }),
    eval: vi.fn(async (_script: string, _n: number, k: string, v: string) => {
      const prior = store.get(k);
      if (prior !== undefined) return prior;
      store.set(k, v);
      return null;
    }),
  };
}

let saved: Map<string, ConsultationFeedbackEntity>;

const feedbackRepository = {
  appendWithSupersede: vi.fn(),
  findById: vi.fn(),
  findAll: vi.fn(),
  listCursor: vi.fn(),
  encryptFieldsIntoEntity: vi.fn(),
  decryptFieldsFromEntity: vi.fn(),
};
const consultationRepository = { findById: vi.fn() };
const contextItemRepository = { findByIdOrNull: vi.fn() };
const namedEntityRepository = { findByIdOrNull: vi.fn() };
const attachmentRepository = { findByIdOrNull: vi.fn() };
const unitOfWork = { runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(TX)) };
const gate = { assertContentWritable: vi.fn(), touchActivity: vi.fn() };
const contextService = { appendVersion: vi.fn(), getSummaryMeta: vi.fn() };
const runReader = { findProducerOf: vi.fn(), listForConsultation: vi.fn() };
const settings = { resolve: vi.fn() };
const miningQueue = { enqueue: vi.fn() };
const secrets = { encrypt: vi.fn() };
const eventEmitter = { emit: vi.fn() };
const cls = { get: vi.fn(), set: vi.fn() };

let cache: ReturnType<typeof makeCache>;
let tenantReasons: unknown;
let warn: ReturnType<typeof vi.spyOn>;

function build(opts: { reader?: boolean } = {}): ConsultationFeedbackService {
  const provenance = new FeedbackProvenanceResolver(contextService as never, opts.reader === false ? undefined : (runReader as never));
  return new ConsultationFeedbackService(
    eventEmitter as never,
    cls as never,
    feedbackRepository as never,
    consultationRepository as never,
    contextItemRepository as never,
    namedEntityRepository as never,
    attachmentRepository as never,
    unitOfWork as never,
    gate as never,
    contextService as never,
    provenance,
    settings as never,
    new JobIdempotencyService(cache as never),
    miningQueue as never,
    secrets as never,
  );
}

function body(partial: Partial<CreateFeedbackRequest>): CreateFeedbackRequest {
  return partial as CreateFeedbackRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  gate.assertContentWritable.mockReset().mockResolvedValue(undefined);
  gate.touchActivity.mockReset().mockResolvedValue(undefined);
  miningQueue.enqueue.mockReset().mockResolvedValue(undefined);
  unitOfWork.runInTransaction.mockReset().mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
  saved = new Map();
  cache = makeCache();
  tenantReasons = undefined;

  cls.get.mockImplementation((key: string) => {
    if (key === 'tenantId') return TENANT;
    if (key === 'user') return { id: USER };
    return undefined;
  });
  consultationRepository.findById.mockResolvedValue(makeConsultation());
  contextItemRepository.findByIdOrNull.mockResolvedValue(makeItem());
  settings.resolve.mockImplementation((key: string) => {
    if (key === 'consultation.feedback.reasonCodes') {
      return tenantReasons
        ? { key, value: tenantReasons, source: 'tenant' }
        : {
            key,
            value: [
              { code: 'missing_information', label: 'Missing information' },
              { code: 'too_long', label: 'Too long' },
            ],
            source: 'code-default',
          };
    }
    if (key === 'consultation.feedback.commentMaxChars') return { key, value: 20, source: 'system' };
    if (key === 'consultation.feedback.maxMediaPerFeedback') return { key, value: 2, source: 'code-default' };
    throw new Error(`unexpected key ${key}`);
  });
  feedbackRepository.appendWithSupersede.mockImplementation(async (entity: ConsultationFeedbackEntity) => {
    saved.set(entity.id, entity);
    return { saved: entity, superseded: null };
  });
  feedbackRepository.findById.mockImplementation(async (id: string) => saved.get(id));
  feedbackRepository.findAll.mockResolvedValue([]);
  feedbackRepository.encryptFieldsIntoEntity.mockImplementation(async (entity: ConsultationFeedbackEntity) => {
    if (entity.comment) {
      entity.encryptedComment = Buffer.from(`enc:${entity.comment}`);
      entity.keyVersion = 1;
    }
  });
  feedbackRepository.decryptFieldsFromEntity.mockImplementation(async (entity: ConsultationFeedbackEntity) => {
    const plain = entity.encryptedComment ? entity.encryptedComment.toString().replace(/^enc:/, '') : null;
    entity.comment = plain;
    return plain;
  });
  runReader.findProducerOf.mockResolvedValue({
    activityRunId: 'run-1',
    activityKind: 'SUMMARY',
    encounterSeq: 1,
    workflowSlug: 'soap',
    workflowVersion: 4,
    workflowRunId: 'wf-run-1',
    nodeId: 'node-summary',
    agentSlug: 'soap-writer',
    agentVersion: 7,
    modelName: 'gemma-3-27b',
    provider: 'lmstudio',
    deployment: null,
    promptTemplateId: 'pt-1',
    promptVersion: 5,
    startedAt: new Date('2026-10-05T10:00:00Z'),
    endedAt: new Date('2026-10-05T10:00:05Z'),
    costMicros: 12n,
  });
  contextService.getSummaryMeta.mockResolvedValue(null);
  contextService.appendVersion.mockResolvedValue({ versionNumber: 5 });
  warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

/** The note is at v4: the clinician's section correction already landed. */
function noteAtV4() {
  contextItemRepository.findByIdOrNull.mockResolvedValue(makeItem({ currentVersionNumber: 4 }));
}

function unguardedWarnings() {
  return warn.mock.calls.filter(([entry]) => (entry as { message?: string })?.message === 'feedback.correction_unguarded');
}

describe('ConsultationFeedbackService.create — stale correction (TASK-1092 X1)', () => {
  it('refuses a save edited from v3 once v4 exists: 412 with the current version, nothing written', async () => {
    noteAtV4();
    const err = await build()
      .create(
        CONSULTATION,
        body({ target: { kind: 'NOTE', contextItemId: ITEM }, correction: { content: 'note without the v4 edit', expectedVersion: 3 } }),
        'alaas-note-save:1',
        human,
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(OptimisticConcurrencyException);
    expect((err as OptimisticConcurrencyException).metadata).toEqual({ expectedVersion: 3, currentVersion: 4 });
    expect(contextService.appendVersion).not.toHaveBeenCalled();
    expect(feedbackRepository.appendWithSupersede).not.toHaveBeenCalled();
    expect(miningQueue.enqueue).not.toHaveBeenCalled();
  });

  it('treats an explicit target.versionNumber as the base of a correction: v3 against v4 is a 412', async () => {
    noteAtV4();
    const err = await build()
      .create(
        CONSULTATION,
        body({ target: { kind: 'NOTE', contextItemId: ITEM, versionNumber: 3 }, correction: { content: 'note without the v4 edit' } }),
        undefined,
        human,
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(OptimisticConcurrencyException);
    expect((err as OptimisticConcurrencyException).metadata).toEqual({ expectedVersion: 3, currentVersion: 4 });
    expect(contextService.appendVersion).not.toHaveBeenCalled();
    expect(feedbackRepository.appendWithSupersede).not.toHaveBeenCalled();
  });

  it('lets correction.expectedVersion win over target.versionNumber', async () => {
    noteAtV4();
    await build().create(
      CONSULTATION,
      body({ target: { kind: 'NOTE', contextItemId: ITEM, versionNumber: 3 }, correction: { content: 'edited from v4', expectedVersion: 4 } }),
      undefined,
      human,
    );
    expect(contextService.appendVersion).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 4, content: 'edited from v4' }));
  });

  it('writes a save edited from the current version and guards the write with it', async () => {
    noteAtV4();
    const res = await build().create(
      CONSULTATION,
      body({ target: { kind: 'NOTE', contextItemId: ITEM, versionNumber: 4 }, correction: { content: 'edited from v4' } }),
      undefined,
      human,
    );
    expect(contextService.appendVersion).toHaveBeenCalledWith(expect.objectContaining({ expectedVersion: 4 }));
    expect(res.correction).toEqual({ contextItemId: ITEM, versionNumber: 5 });
    expect(unguardedWarnings()).toHaveLength(0);
  });

  it('keeps a correction with no base version working, but logs it as unguarded', async () => {
    noteAtV4();
    const res = await build().create(
      CONSULTATION,
      body({ target: { kind: 'NOTE', contextItemId: ITEM }, correction: { content: 'no base' }, client: { app: 'alaas', surface: 'summary-save' } }),
      undefined,
      human,
    );
    expect(res.correction).toEqual({ contextItemId: ITEM, versionNumber: 5 });
    const call = contextService.appendVersion.mock.calls[0]?.[0] as { expectedVersion?: number };
    expect(call.expectedVersion).toBeUndefined();
    expect(unguardedWarnings()).toHaveLength(1);
    expect(unguardedWarnings()[0]?.[0]).toMatchObject({
      message: 'feedback.correction_unguarded',
      consultationId: CONSULTATION,
      contextItemId: ITEM,
      currentVersion: 4,
      clientApp: 'alaas',
    });
  });

  it('does not log a rating with no version as an unguarded correction', async () => {
    await build().create(CONSULTATION, body({ target: { kind: 'NOTE', contextItemId: ITEM }, rating: 'up' }), undefined, human);
    expect(unguardedWarnings()).toHaveLength(0);
  });

  it('releases the idempotency key on a 412, so the reloaded save can reuse it', async () => {
    noteAtV4();
    const service = build();
    await service
      .create(
        CONSULTATION,
        body({ target: { kind: 'NOTE', contextItemId: ITEM }, correction: { content: 'stale', expectedVersion: 3 } }),
        'k-1',
        human,
      )
      .catch(() => undefined);
    const res = await service.create(
      CONSULTATION,
      body({ target: { kind: 'NOTE', contextItemId: ITEM }, correction: { content: 'reloaded', expectedVersion: 4 } }),
      'k-1',
      human,
    );
    expect(res.correction).toEqual({ contextItemId: ITEM, versionNumber: 5 });
  });
});
