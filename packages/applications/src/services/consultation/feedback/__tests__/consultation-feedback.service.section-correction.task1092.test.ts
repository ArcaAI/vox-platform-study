/**
 * TASK-1092 N1 — a SECTION correction replaces that section, never the whole note.
 *
 * Round 18: the clinician corrected the Plan section (target `{ kind: 'SECTION', sectionKey: 'plan' }`,
 * correction = the section's new text); the service stored that text as the note's whole content,
 * so v4 was 199 characters — the Plan alone. A SECTION correction is now spliced into the note the
 * base version holds: the section is located by the same heading split and keys the final note's
 * `sections` use (`final-note-sections.ts`), its body is replaced, every other byte is kept, and
 * the merged note becomes the next version. A section that cannot be located is a 422
 * `SECTION_NOT_FOUND` and nothing is written. NOTE / SEGMENT corrections still replace the item's
 * content, and the X1 base-version guard (412) holds for every kind.
 *
 * Same harness as consultation-feedback.service.stale-correction.task1092.test.ts.
 */

import { ConsultationFeedbackEntity } from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { Logger, UnprocessableEntityException } from '@nestjs/common';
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

describe('ConsultationFeedbackService.create — SECTION correction (TASK-1092 N1)', () => {
  it('replaces only that section and keeps the rest of the note byte-for-byte', async () => {
    const res = await build().create(
      CONSULTATION,
      sectionCorrection('plan', 'Start aspirin 75 mg daily.\nRefer to cardiology.', 3),
      undefined,
      human,
    );

    const { content, expectedVersion } = appended();
    expect(content).toBe(NOTE.replace(PLAN_BODY, 'Start aspirin 75 mg daily.\nRefer to cardiology.'));
    expect(content.startsWith(NOTE.slice(0, NOTE.indexOf(PLAN_BODY)))).toBe(true);
    expect(content.endsWith(NOTE.slice(NOTE.indexOf(PLAN_BODY) + PLAN_BODY.length))).toBe(true);
    expect(expectedVersion).toBe(3);
    expect(res.correction).toEqual({ contextItemId: ITEM, versionNumber: 5 });
  });

  it('trims the correction to the section body, so the blank line before the next heading survives', async () => {
    await build().create(CONSULTATION, sectionCorrection('plan', '\n  Refer to cardiology.\n\n', 3), undefined, human);
    expect(appended().content).toBe(NOTE.replace(PLAN_BODY, 'Refer to cardiology.'));
  });

  it('locates a bold heading (`**Assessment:**`) and the last section of the note', async () => {
    await build().create(CONSULTATION, sectionCorrection('assessment', 'Unstable angina excluded.', 3), undefined, human);
    expect(appended().content).toBe(NOTE.replace('Stable angina, likely.', 'Unstable angina excluded.'));

    contextService.appendVersion.mockClear();
    await build().create(CONSULTATION, sectionCorrection('safety_net', 'Return if pain recurs.', 3), undefined, human);
    expect(appended().content).toBe(NOTE.replace('Call emergency services if pain lasts over 15 minutes.', 'Return if pain recurs.'));
  });

  it('resolves the key through the consultation`s document sections, by title', async () => {
    documentSections.findByConsultation.mockResolvedValue([{ sectionKey: 'management', title: 'Plan' }]);
    await build().create(CONSULTATION, sectionCorrection('management', 'Refer to cardiology.', 3), undefined, human);
    expect(documentSections.findByConsultation).toHaveBeenCalledWith(TENANT, CONSULTATION);
    expect(appended().content).toBe(NOTE.replace(PLAN_BODY, 'Refer to cardiology.'));
  });

  it('fills an empty section without gluing its body to the next heading', async () => {
    const note = '## Subjective\nCough.\n\n## Plan\n\n## Safety Net\nReturn if worse.\n';
    contextItemRepository.findByIdOrNull.mockResolvedValue(makeItem({ content: note }));
    await build().create(CONSULTATION, sectionCorrection('plan', 'Rest and fluids.', 3), undefined, human);
    expect(appended().content).toBe('## Subjective\nCough.\n\n## Plan\nRest and fluids.\n\n## Safety Net\nReturn if worse.\n');
  });

  it('an unknown section is 422 SECTION_NOT_FOUND and nothing is written', async () => {
    const err = await build()
      .create(CONSULTATION, sectionCorrection('family_history', 'No family history.', 3), 'k-1', human)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({ code: 'SECTION_NOT_FOUND', sectionKey: 'family_history' });
    expect(contextService.appendVersion).not.toHaveBeenCalled();
    expect(feedbackRepository.appendWithSupersede).not.toHaveBeenCalled();
    expect(miningQueue.enqueue).not.toHaveBeenCalled();
  });

  it('a SECTION correction with no sectionKey, or on an item with no headed sections, is 422', async () => {
    const noKey = await build()
      .create(CONSULTATION, sectionCorrection(undefined, 'x', 3), undefined, human)
      .catch((e: unknown) => e);
    expect(noKey).toBeInstanceOf(UnprocessableEntityException);

    contextItemRepository.findByIdOrNull.mockResolvedValue(makeItem({ content: 'A plain paragraph, no headings.' }));
    const flat = await build()
      .create(CONSULTATION, sectionCorrection('plan', 'x', 3), undefined, human)
      .catch((e: unknown) => e);
    expect(flat).toBeInstanceOf(UnprocessableEntityException);
    expect(contextService.appendVersion).not.toHaveBeenCalled();
  });

  it('a stale base is still 412 for a SECTION correction, before the section is looked up', async () => {
    contextItemRepository.findByIdOrNull.mockResolvedValue(makeItem({ currentVersionNumber: 4 }));
    const err = await build()
      .create(CONSULTATION, sectionCorrection('plan', 'Refer to cardiology.', 3), undefined, human)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OptimisticConcurrencyException);
    expect((err as OptimisticConcurrencyException).metadata).toEqual({ expectedVersion: 3, currentVersion: 4 });
    expect(contextService.appendVersion).not.toHaveBeenCalled();
  });

  it('an unguarded SECTION correction is written against the version it was merged into', async () => {
    await build().create(CONSULTATION, sectionCorrection('plan', 'Refer to cardiology.'), undefined, human);
    expect(appended().expectedVersion).toBe(3);
  });

  it('works without the document-section repository (keys derived from headings)', async () => {
    await build({ sections: false }).create(CONSULTATION, sectionCorrection('plan', 'Refer to cardiology.', 3), undefined, human);
    expect(appended().content).toBe(NOTE.replace(PLAN_BODY, 'Refer to cardiology.'));
  });
});

describe('ConsultationFeedbackService.create — SECTION correction body must be one section (TASK-1092 D8)', () => {
  async function refused(content: string) {
    const err = await build()
      .create(CONSULTATION, sectionCorrection('plan', content, 3), 'k-d8', human)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect((err as UnprocessableEntityException).getResponse()).toMatchObject({
      code: 'SECTION_CONTENT_INVALID',
      sectionKey: 'plan',
      contextItemId: ITEM,
    });
    expect(contextService.appendVersion).not.toHaveBeenCalled();
    expect(feedbackRepository.appendWithSupersede).not.toHaveBeenCalled();
    expect(miningQueue.enqueue).not.toHaveBeenCalled();
  }

  it('round 19: a body that is the whole note (twelve `##` headings) is 422 and nothing is written', async () => {
    await refused(NOTE);
  });

  it('a single other `##` heading, a bold heading line or a `**Title:**` line is refused', async () => {
    await refused('Start aspirin 75 mg daily.\n\n## Safety Net\nReturn if worse.');
    await refused('Start aspirin 75 mg daily.\n**Assessment**\nStable.');
    await refused('Start aspirin 75 mg daily.\n**Assessment:**\nStable.');
  });

  it('the section’s own heading repeated at the top is refused too (it would nest)', async () => {
    await refused('## Plan\nStart aspirin 75 mg daily.');
  });

  it('ordinary section text is accepted: bullets, a bold word inside a line, a numbered list, a # in a sentence', async () => {
    await build().create(
      CONSULTATION,
      sectionCorrection('plan', '- Start **aspirin** 75 mg daily.\n1. Review in 1 week (ref #12).\n**Important** if pain recurs, call.', 3),
      undefined,
      human,
    );
    expect(appended().content).toContain('- Start **aspirin** 75 mg daily.');
  });

  it('a NOTE correction may carry any headings (unchanged)', async () => {
    await build().create(
      CONSULTATION,
      body({ target: { kind: 'NOTE', contextItemId: ITEM }, correction: { content: NOTE, expectedVersion: 3 } }),
      undefined,
      human,
    );
    expect(appended()).toMatchObject({ content: NOTE });
  });
});

describe('ConsultationFeedbackService.create — NOTE and SEGMENT corrections are unchanged (TASK-1092 N1)', () => {
  it('a NOTE correction still replaces the whole note', async () => {
    await build().create(
      CONSULTATION,
      body({ target: { kind: 'NOTE', contextItemId: ITEM }, correction: { content: 'Whole new note.', expectedVersion: 3 } }),
      undefined,
      human,
    );
    expect(appended()).toMatchObject({ content: 'Whole new note.', expectedVersion: 3 });
    expect(documentSections.findByConsultation).not.toHaveBeenCalled();
  });

  it('a SEGMENT correction still replaces the segment item`s text', async () => {
    contextItemRepository.findByIdOrNull.mockResolvedValue(makeItem({ content: 'Doctor: take one tablet.' }));
    await build().create(
      CONSULTATION,
      body({ target: { kind: 'SEGMENT', contextItemId: ITEM }, correction: { content: 'Doctor: take two tablets.', expectedVersion: 3 } }),
      undefined,
      human,
    );
    expect(appended()).toMatchObject({ content: 'Doctor: take two tablets.', expectedVersion: 3 });
  });
});
