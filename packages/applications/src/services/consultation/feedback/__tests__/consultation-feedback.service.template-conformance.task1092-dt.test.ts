/**
 * TASK-1092 lane DT — a correction (the SECTION splice, and a whole-NOTE correction) stores the note
 * in the consultation's Document template: the splice result is conformed like every other note
 * write — the template's sections, order and exact headings.
 *
 * Scaffolding copied from consultation-feedback.service.section-correction.task1092.test.ts.
 */

import { ConsultationFeedbackEntity } from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { Logger, UnprocessableEntityException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JobIdempotencyService } from '../../jobs/job-idempotency.service';
import { ConsultationFeedbackService } from '../consultation-feedback.service';
import { FeedbackProvenanceResolver } from '../feedback-provenance';
import { CreateFeedbackRequest } from '../dto';
import { BREN_REVISIT } from '../../summary/__tests__/fixtures/task1092-dt/bren-templates';
import { splitHeadedNote } from '../../summary/final-note-sections';

const TENANT = 'tenant-1';
const CONSULTATION = 'consultation-1';
const DOCTOR = 'doctor-1';
const USER = 'user-1';
const ITEM = 'item-note-1';
const TX = { __tx: true };

/** The note as stored at v3 — CRLF-free, a trailing newline, a blank line between sections. */
const NOTE = [
  '## Subjective',
  'Chest tightness on exertion for two weeks.',
  '',
  '**Assessment:**',
  'Stable angina, likely.',
  '',
  '## Plan',
  'Start aspirin 75 mg daily.',
  'Review in one week.',
  '',
  '## Safety Net',
  'Call emergency services if pain lasts over 15 minutes.',
  '',
].join('\n');
const PLAN_BODY = 'Start aspirin 75 mg daily.\nReview in one week.';

const human = { userId: USER, isMachine: false };

function makeConsultation(overrides: Record<string, unknown> = {}) {
  return { id: CONSULTATION, tenantId: TENANT, doctorId: DOCTOR, currentEncounterSeq: 2, ...overrides };
}

function makeItem(overrides: Record<string, unknown> = {}) {
  return { id: ITEM, tenantId: TENANT, consultationId: CONSULTATION, currentVersionNumber: 3, encounterSeq: 1, content: NOTE, ...overrides };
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
const documentSections = { findByConsultation: vi.fn() };
const eventEmitter = { emit: vi.fn() };
const cls = { get: vi.fn(), set: vi.fn() };
const expectedTemplates = { forConsultation: vi.fn() };
const moduleRef = { get: vi.fn(() => expectedTemplates) };

let cache: ReturnType<typeof makeCache>;
let tenantReasons: unknown;
let warn: ReturnType<typeof vi.spyOn>;

function build(opts: { reader?: boolean; sections?: boolean } = {}): ConsultationFeedbackService {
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
    opts.sections === false ? undefined : (documentSections as never),
    moduleRef as never,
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
  documentSections.findByConsultation.mockResolvedValue([]);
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

function appended(): { content: string; expectedVersion?: number } {
  expect(contextService.appendVersion).toHaveBeenCalledTimes(1);
  return contextService.appendVersion.mock.calls[0]![0] as { content: string; expectedVersion?: number };
}

function sectionCorrection(sectionKey: string | undefined, content: string, expectedVersion?: number) {
  return body({
    target: { kind: 'SECTION', contextItemId: ITEM, ...(sectionKey !== undefined ? { sectionKey } : {}) },
    correction: { content, ...(expectedVersion !== undefined ? { expectedVersion } : {}) },
  });
}

const REVISIT_TEMPLATE = {
  slug: 'arcaai-bren-soap-revisit',
  templateId: 't',
  visitType: 'revisit',
  workflowDefinitionSlug: 'w',
  sections: BREN_REVISIT,
};
/** A BREN revisit note whose plan heading is spelled with a hyphen and whose identifiers section is missing. */
const DRIFTED = ['## Interval Since Last Visit', '6 minutes', '', '## Plan of Care - Current', 'Increase metformin to 1000 mg twice daily.', ''].join(
  '\n',
);

describe('TASK-1092 DT — corrections store the note in its Document template', () => {
  beforeEach(() => {
    expectedTemplates.forConsultation.mockReset().mockResolvedValue(REVISIT_TEMPLATE);
    contextItemRepository.findByIdOrNull.mockResolvedValue(makeItem({ content: DRIFTED, type: 'RAW_SUMMARY' }));
    documentSections.findByConsultation.mockResolvedValue([]);
  });

  it('a SECTION splice is stored in the template: exact headings, every section, template order', async () => {
    await build().create(CONSULTATION, sectionCorrection('plan_of_care_current', 'Increase metformin to 1000 mg BD.', 3), undefined, human);

    const { content } = appended();
    expect(splitHeadedNote(content).map((span) => span.title)).toEqual(BREN_REVISIT.map((section) => section.title));
    expect(content).toContain('## Plan of Care – Current\nIncrease metformin to 1000 mg BD.');
    expect(content).toContain('## Patient Identifiers\nNot discussed');
    expect(expectedTemplates.forConsultation).toHaveBeenCalledWith(expect.objectContaining({ id: CONSULTATION }));
  });

  it('a whole-NOTE correction is stored in the template too', async () => {
    await build().create(
      CONSULTATION,
      body({ target: { kind: 'NOTE', contextItemId: ITEM }, correction: { content: DRIFTED, expectedVersion: 3 } }),
      undefined,
      human,
    );
    const { content } = appended();
    expect(splitHeadedNote(content).map((span) => span.title)).toEqual(BREN_REVISIT.map((section) => section.title));
  });

  it('a correction to an item that is not the case note (the pre-summary) is never conformed', async () => {
    contextItemRepository.findByIdOrNull.mockResolvedValue(makeItem({ content: DRIFTED, type: 'PRE_SUMMARY' }));
    await build().create(CONSULTATION, sectionCorrection('plan_of_care_current', 'Increase metformin to 1000 mg BD.', 3), undefined, human);
    expect(appended().content).toBe(DRIFTED.replace('Increase metformin to 1000 mg twice daily.', 'Increase metformin to 1000 mg BD.'));
    expect(expectedTemplates.forConsultation).not.toHaveBeenCalled();
  });

  it('no template for the consultation → the splice is stored as before', async () => {
    expectedTemplates.forConsultation.mockResolvedValue(null);
    await build().create(CONSULTATION, sectionCorrection('plan_of_care_current', 'Increase metformin to 1000 mg BD.', 3), undefined, human);
    expect(appended().content).toBe(DRIFTED.replace('Increase metformin to 1000 mg twice daily.', 'Increase metformin to 1000 mg BD.'));
  });
});
