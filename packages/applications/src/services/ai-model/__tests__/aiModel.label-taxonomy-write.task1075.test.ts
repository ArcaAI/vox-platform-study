/**
 * TASK-1075 (owner decision 2026-10-18) — the admin WRITE path for a NER row's label-taxonomy
 * hygiene config: `labelTaxonomy.{lexicon, stoplist, fillerWords, minChars, labelPrecedence}` on
 * `AiModel._metadata`, read live by `readNerEntityHygiene` / `readNerLabelRules`.
 *
 * `PATCH admin/ai-models/:id` takes an optional nested `labelTaxonomy` — strict at the DTO boundary
 * (400 naming the field), MERGED into `_metadata.labelTaxonomy` (the classifier keys `threshold` /
 * `labels` / `tasks` / `benignLabels` and every other `_metadata` key survive, and cannot be written
 * through this field), only on a TOKEN_CLASSIFICATION row, through the same platform-admin + OCC
 * path every other field of the route takes.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { AiDeploymentKind, AiModelFormat, ModelTaskType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiModelService } from '../aiModel.service';
import { UpdateModelRequest } from '../dto';
import { readNerEntityHygiene } from '../../consultation/shared/resolveNerModelSelection';

/** The gateway's global pipe options (`apps/api` `createGlobalValidationPipe`). */
const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });

async function parse(body: Record<string, unknown>): Promise<UpdateModelRequest> {
  return pipe.transform(body, { type: 'body', metatype: UpdateModelRequest });
}

async function refusal(body: Record<string, unknown>): Promise<string> {
  const error = await parse(body).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(BadRequestException);
  return JSON.stringify((error as BadRequestException).getResponse());
}

const SEED_HYGIENE = {
  lexicon: { MEDICATION: { from: ['DISEASE_DISORDER', 'SIGN_SYMPTOM'], terms: ['penicillin', 'amoxicillin'] } },
  stoplist: ['blood', 'hard'],
  fillerWords: ['a', 'the', 'mostly'],
  minChars: 3,
  labelPrecedence: ['MEDICATION', 'DOSAGE', 'SIGN_SYMPTOM'],
};

describe('UpdateModelRequest.labelTaxonomy — strict at the boundary', () => {
  it('accepts the seed shape and each field alone', async () => {
    const dto = await parse({ labelTaxonomy: SEED_HYGIENE, expectedVersion: 3 });
    expect(JSON.parse(JSON.stringify(dto.labelTaxonomy))).toEqual(SEED_HYGIENE);
    await expect(parse({ labelTaxonomy: { minChars: 1 }, expectedVersion: 3 })).resolves.toBeInstanceOf(UpdateModelRequest);
    await expect(parse({ labelTaxonomy: { stoplist: [] }, expectedVersion: 3 })).resolves.toBeInstanceOf(UpdateModelRequest);
    await expect(parse({ labelTaxonomy: { lexicon: { MEDICATION: { terms: ['sulfa'] } } }, expectedVersion: 3 })).resolves.toBeInstanceOf(
      UpdateModelRequest,
    );
  });

  it.each([
    ['minChars', { minChars: 0 }],
    ['minChars', { minChars: 21 }],
    ['minChars', { minChars: 2.5 }],
    ['stoplist', { stoplist: 'blood' }],
    ['stoplist', { stoplist: ['blood', 7] }],
    ['stoplist', { stoplist: [''] }],
    ['stoplist', { stoplist: ['x'.repeat(101)] }],
    ['fillerWords', { fillerWords: Array.from({ length: 501 }, (_, i) => `w${i}`) }],
    ['labelPrecedence', { labelPrecedence: ['MEDICATION', 'MEDICATION'] }],
    ['labelPrecedence', { labelPrecedence: ['not a label'] }],
    ['lexicon', { lexicon: { MEDICATION: { terms: [] } } }],
    ['lexicon', { lexicon: { MEDICATION: ['penicillin'] } }],
    ['lexicon', { lexicon: { 'bad label': { terms: ['x'] } } }],
    ['lexicon', { lexicon: { MEDICATION: { terms: ['x'], extra: 1 } } }],
    ['lexicon', { lexicon: { MEDICATION: { terms: ['x'], from: ['not a label'] } } }],
  ])('rejects an invalid %s with 400 naming it', async (field, labelTaxonomy) => {
    expect(await refusal({ labelTaxonomy, expectedVersion: 3 })).toContain(field);
  });

  it.each(['threshold', 'labels', 'tasks', 'benignLabels'])('refuses the classifier key %s (not writable through this field)', async (key) => {
    expect(await refusal({ labelTaxonomy: { [key]: key === 'threshold' ? 0.5 : [] }, expectedVersion: 3 })).toContain(key);
  });

  it('rejects labelTaxonomy: null and a non-object labelTaxonomy', async () => {
    expect(await refusal({ labelTaxonomy: null, expectedVersion: 3 })).toContain('labelTaxonomy');
    expect(await refusal({ labelTaxonomy: 5, expectedVersion: 3 })).toContain('labelTaxonomy');
  });
});

// ---------------------------------------------------------------------------
// Service write path — merge, task gate, OCC, platform-admin gate.
// ---------------------------------------------------------------------------

const BASE_CLIENT = { $lane: 'unscoped' };
const SUPER_ADMIN = { id: 'u1', roles: ['SUPER_ADMIN'], isSuperAdmin: true };

function makeService(user: Record<string, unknown> = SUPER_ADMIN, workingTenant: string | null = null) {
  const cls = { get: (k: string) => (k === 'user' ? user : k === 'tenantId' ? workingTenant : undefined) };
  const calls: { id: string; expectedVersion: number }[] = [];
  const events: unknown[] = [];
  const repo = {
    findById: async (_id: string) => null as any,
    findBySlug: async (..._args: unknown[]) => null,
    updateWithVersion: async (id: string, entity: any, expectedVersion: number) => {
      calls.push({ id, expectedVersion });
      return { ...entity, version: expectedVersion + 1 };
    },
  };
  const emitter = { emit: (...args: unknown[]) => events.push(args) };
  const service = new AiModelService(repo as never, { baseClient: BASE_CLIENT } as never, emitter as never, cls as never);
  return { service, repo, calls, events };
}

function nerRow(metaData: Record<string, unknown> | undefined, taskType: ModelTaskType = ModelTaskType.TOKEN_CLASSIFICATION) {
  return {
    id: '80000000-0000-0000-0007-000000000010',
    tenantId: SYSTEM_TENANT_ID,
    version: 4,
    name: 'Medical NER',
    slug: 'medical-ner',
    taskType,
    format: AiModelFormat.SAFETENSOR,
    libraryName: 'transformers',
    servedBy: 'nlp',
    provider: 'built-in',
    wireModelId: null,
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    sourceUri: 'blaze999/Medical-NER',
    resourceStatus: 'ENABLED',
    metaData,
    validate() {},
  };
}

describe('AiModelService.update — labelTaxonomy hygiene', () => {
  it('writes the hygiene keys, after which the live reader sees them; OCC CAS and sys-event as for every field', async () => {
    const { service, repo, calls, events } = makeService();
    const row = nerRow({ residency: { defaultDevice: 'gpu0' }, clinicalTaxonomy: { k: 1 } });
    (repo as any).findById = async () => row;

    await service.update(row.id, await parse({ labelTaxonomy: SEED_HYGIENE, expectedVersion: 4 }));

    expect(row.metaData).toEqual({ residency: { defaultDevice: 'gpu0' }, clinicalTaxonomy: { k: 1 }, labelTaxonomy: SEED_HYGIENE });
    const hygiene = readNerEntityHygiene(row.metaData);
    expect(hygiene).toMatchObject({ stoplist: ['blood', 'hard'], fillerWords: ['a', 'the', 'mostly'], minChars: 3 });
    expect(hygiene.labelRules).toEqual([{ terms: ['penicillin', 'amoxicillin'], from: ['DISEASE_DISORDER', 'SIGN_SYMPTOM'], to: 'MEDICATION' }]);
    expect(calls).toEqual([{ id: row.id, expectedVersion: 4 }]);
    expect(JSON.stringify(events)).toContain('previousVersion');
  });

  it('merges: an omitted hygiene key survives, classifier keys and sibling _metadata keys are untouched', async () => {
    const { service, repo } = makeService();
    const row = nerRow({
      residency: { defaultDevice: 'gpu0' },
      labelTaxonomy: { threshold: 0.4, labels: ['PII'], tasks: { t: {} }, benignLabels: ['SAFE'], ...SEED_HYGIENE },
    });
    (repo as any).findById = async () => row;

    await service.update(row.id, await parse({ labelTaxonomy: { stoplist: ['blood', 'soft'], minChars: 4 }, expectedVersion: 4 }));

    expect(row.metaData).toEqual({
      residency: { defaultDevice: 'gpu0' },
      labelTaxonomy: {
        threshold: 0.4,
        labels: ['PII'],
        tasks: { t: {} },
        benignLabels: ['SAFE'],
        ...SEED_HYGIENE,
        stoplist: ['blood', 'soft'],
        minChars: 4,
      },
    });
  });

  it('a field sent as an empty list replaces the stored one (clears that pass)', async () => {
    const { service, repo } = makeService();
    const row = nerRow({ labelTaxonomy: { ...SEED_HYGIENE } });
    (repo as any).findById = async () => row;

    await service.update(row.id, await parse({ labelTaxonomy: { fillerWords: [], lexicon: {} }, expectedVersion: 4 }));

    expect((row.metaData as any).labelTaxonomy.fillerWords).toEqual([]);
    expect((row.metaData as any).labelTaxonomy.lexicon).toEqual({});
    expect(readNerEntityHygiene(row.metaData).labelRules).toEqual([]);
  });

  it('refuses a non-TOKEN_CLASSIFICATION row with 400 naming the field and writes nothing', async () => {
    const { service, repo, calls } = makeService();
    const row = nerRow({ labelTaxonomy: { threshold: 0.5 } }, ModelTaskType.TEXT_CLASSIFICATION);
    (repo as any).findById = async () => row;

    const error = await service.update(row.id, await parse({ labelTaxonomy: { minChars: 3 }, expectedVersion: 4 })).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as Error).message).toContain('labelTaxonomy');
    expect(row.metaData).toEqual({ labelTaxonomy: { threshold: 0.5 } });
    expect(calls).toHaveLength(0);
  });

  it('keeps the platform-admin gate: a tenant admin gets 403, a super admin with a working tenant gets 403', async () => {
    for (const [user, tenant] of [
      [{ id: 'u2', roles: ['TENANT_ADMIN'], isSuperAdmin: false }, null],
      [SUPER_ADMIN, '50000000-0000-0000-0000-000000000000'],
    ] as const) {
      const { service, repo, calls } = makeService(user as any, tenant);
      const row = nerRow(undefined);
      (repo as any).findById = async () => row;
      const error = await service.update(row.id, await parse({ labelTaxonomy: { minChars: 3 }, expectedVersion: 4 })).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect(row.metaData).toBeUndefined();
      expect(calls).toHaveLength(0);
    }
  });

  it('a tenant-owned (non-SYSTEM) row is 404 on the registry route, unchanged', async () => {
    const { service, repo, calls } = makeService();
    const row = { ...nerRow(undefined), tenantId: '51000000-0000-0000-0000-000000000000' };
    (repo as any).findById = async () => row;
    const error = await service.update(row.id, await parse({ labelTaxonomy: { minChars: 3 }, expectedVersion: 4 })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect(calls).toHaveLength(0);
  });
});
