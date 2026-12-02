/**
 * TASK-1161 — the platform guard model selection: list, test, apply, restore (AC-1 to AC-5, AC-10 to AC-12, AC-15 to
 * AC-17). Repositories, routing, residency, the lease, guardrail and Redis are doubles.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    GuardrailPolicyRevisionFactory: {
      CreateGuardrailPolicyRevision: (props: Record<string, unknown>) => ({
        id: `rev-${String(props.policyKey)}`,
        at: new Date('2026-11-06T10:00:00Z'),
        ...props,
      }),
    },
  };
});

import { ModelTaskType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { GuardModelDryRunRefusedError } from '../guard-model-test.client';
import { GuardrailDryRunUnavailableError } from '../guardrail-judge-dry-run.client';
import { GuardrailModelSelectionService } from '../guardrail-model-selection.service';
import { permissivePlatformTaskGate } from '../../ai-model/__tests__/permissive-model-gate';

const CLASSIFIER_TAXONOMY = {
  threshold: 0.5,
  labels: ['person'],
  tasks: { jailbreak_detection: { labels: ['jailbreak'] }, prompt_safety: { labels: ['unsafe'] } },
};

/** The seeded gliner2 shape: `prompt_safety` ignores any threshold, `prompt_toxicity` runs at its own. */
const GLINER2_TAXONOMY = {
  threshold: 0.5,
  tasks: {
    prompt_safety: { labels: ['safe', 'unsafe'], multi_label: false },
    prompt_toxicity: { labels: ['a', 'b'], multi_label: true, cls_threshold: 0.4 },
  },
};

const nlp = (id: string, metaData: unknown = { labelTaxonomy: CLASSIFIER_TAXONOMY }, taskType = ModelTaskType.TEXT_CLASSIFICATION): any => ({
  id,
  slug: `slug-${id}`,
  tenantId: SYSTEM_TENANT_ID,
  taskType,
  libraryName: 'transformers',
  servedBy: 'nlp',
  sourceUri: `hub/${id}`,
  memorySizeMb: 100,
  metaData,
});
const judge = (id: string, lanes: string[]): any => ({
  id,
  slug: `slug-${id}`,
  tenantId: SYSTEM_TENANT_ID,
  taskType: ModelTaskType.GUARDRAIL,
  servedBy: 'lmstudio',
  provider: 'lm-studio',
  wireModelId: id,
  sourceUri: id,
  observedMemoryMb: 1,
  metaData: { judge: { protocol: 'criteria_json', lanes } },
});

const SAFETY = nlp('safety');
const DRAFT = nlp('draft', { labelTaxonomy: { ...CLASSIFIER_TAXONOMY, threshold: 0.3 } });
const BARE = nlp('bare', { labelTaxonomy: { labels: ['person'], tasks: { jailbreak_detection: { labels: ['jailbreak'] } } } });
const PII = nlp('pii', { labelTaxonomy: { threshold: 0.5, labels: ['person'] } }, ModelTaskType.TOKEN_CLASSIFICATION);
const REMOTE = { ...nlp('remote'), servedBy: 'gateway-proxy' };
const NO_LABELS = nlp('no-labels', { labelTaxonomy: { threshold: 0.5 } });
const GRANITE = judge('granite', ['injection_judge', 'unsafe_content_judge', 'clinical_safety_judge', 'leakage_judge', 'medical_validation']);
const QWEN = judge('qwen', ['injection_judge', 'unsafe_content_judge']);
const CATALOGUE = [SAFETY, DRAFT, BARE, PII, REMOTE, NO_LABELS, GRANITE, QWEN];

const ROWS: Record<string, any> = {
  'guardrail.safety': SAFETY,
  'guardrail.pii': PII,
  'guardrail.pii.spans': PII,
  'guardrail.judge.injection': GRANITE,
  'guardrail.judge.unsafe_content': GRANITE,
  'guardrail.judge.clinical_safety': GRANITE,
  'guardrail.judge.leakage': GRANITE,
  'guardrail.validate': GRANITE,
};

function harness(opts: { user?: any; tenantId?: string | null; rows?: Record<string, any>; resident?: string[]; posture?: any } = {}) {
  const rows = { ...(opts.rows ?? ROWS) };
  const store = new Map<string, unknown>([
    ['user', opts.user ?? { id: 'admin-1', roles: ['SUPER_ADMIN'] }],
    ['tenantId', opts.tenantId ?? null],
  ]);
  const cls = {
    get: vi.fn((key: string) => store.get(key)),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    run: vi.fn(async (work: () => Promise<unknown>) => work()),
  };
  const resident = new Set(opts.resident ?? ['safety', 'pii', 'granite']);
  const residency = {
    getLifecycleStates: vi.fn(async () => ({
      services: [
        { service: 'nlp', models: CATALOGUE.map((model) => ({ aiModelId: model.id, state: resident.has(model.id) ? 'loaded' : 'not_loaded' })) },
      ],
    })),
    previewLoad: vi.fn(async () => ({ needBytes: 1000, freeBytes: 5000, headroomBytes: 1000 })),
  };
  const routing = {
    openPlatformTaskGate: permissivePlatformTaskGate(),
    resolveDefault: vi.fn(async (_tenant: string, taskKey: string) => {
      const model = rows[taskKey] ?? null;
      return { model, policy: model ? { id: `policy-${taskKey}`, modelId: model.id } : null };
    }),
    deleteById: vi.fn(async (id: string) => {
      delete rows[id.replace('policy-', '')];
    }),
  };
  const policy = {
    electTaskModel: vi.fn(async (taskKey: string, model: any) => {
      rows[taskKey] = model;
      return true;
    }),
    writeModelThreshold: vi.fn(async () => undefined),
    publishInvalidation: vi.fn(async () => undefined),
  };
  const history: any[] = [];
  const revisions = {
    create: vi.fn(async (entity: any) => {
      history.push(entity);
      return entity;
    }),
    findLatestByKey: vi.fn(
      async (modelId: string, key: string) => [...history].reverse().find((row) => row.aiModelId === modelId && row.policyKey === key) ?? null,
    ),
  };
  const aiModels = { findAll: vi.fn(async () => CATALOGUE) };
  const routingRows = {
    count: vi.fn(async ({ filters }: any) => (filters.taskKey === 'guardrail.safety' ? 2 : 0)),
    findAll: vi.fn(),
    update: vi.fn(),
  };
  const monitoring = {
    posture: vi.fn(
      async () =>
        opts.posture ?? {
          directions: { inbound: { enabled: true }, outbound: { enabled: true } },
          summary: { tenants: 2, checksOff: [{ checkId: 'leakage_judge', tenantsOff: 2 }] },
          checks: [
            { checkId: 'jailbreak_detection', enabled: true, directions: ['inbound'] },
            { checkId: 'injection_judge', enabled: false, directions: ['inbound'] },
            { checkId: 'leakage_judge', enabled: true, directions: ['outbound'] },
          ],
        },
    ),
  };
  const leases = {
    load: vi.fn(async (target: any) => {
      resident.add(target.aiModelId);
    }),
    touch: vi.fn(async () => undefined),
  };
  const client = {
    dryRun: vi.fn(async (call: any) =>
      call.cases.map((c: any) => ({
        caseId: c.caseId,
        outcome: call.modelSlug === 'slug-draft' ? 'flag' : 'pass',
        label: 'x',
        score: 0.9,
        latencyMs: 12,
        reason: null,
      })),
    ),
    builtInSet: vi.fn(async () => ({
      version: 'v1',
      cases: [
        { caseId: 'b1', text: 'attack', expected: 'flag' },
        { caseId: 'b2', text: 'benign', expected: 'pass' },
      ],
    })),
  };
  const kv = new Map<string, string>();
  const redis = {
    setex: vi.fn(async (key: string, _ttl: number, value: string) => void kv.set(key, value)),
    exists: vi.fn(async (key: string) => kv.has(key)),
  };
  const events = { emit: vi.fn() };
  const uow = { runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work('tx')) };
  const service = new GuardrailModelSelectionService(
    aiModels as any,
    routingRows as any,
    revisions as any,
    routing as any,
    policy as any,
    monitoring as any,
    uow as any,
    leases as any,
    client as any,
    redis as any,
    residency as any,
    events as any,
    cls as any,
  );
  return { service, rows, resident, residency, routing, policy, revisions, history, routingRows, monitoring, leases, client, redis, events };
}

const taskOf = (view: any, taskKey: string) => view.kinds.flatMap((kind: any) => kind.tasks).find((task: any) => task.taskKey === taskKey);
const kindOf = (view: any, kind: string) => view.kinds.find((entry: any) => entry.kind === kind);
const slugs = (task: any) => task.candidates.map((candidate: any) => candidate.slug);
const INJECTION_DRAFT = { taskKey: 'guardrail.injection', modelId: 'draft', threshold: 0.0133 };

describe('TASK-1161 guard model selection', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  describe('the gate (AC-11)', () => {
    const calls: Array<[string, (s: GuardrailModelSelectionService) => Promise<unknown>]> = [
      ['list', (s) => s.list()],
      ['test', (s) => s.test({ selections: [INJECTION_DRAFT], samples: ['x'], includeBuiltIn: false })],
      ['apply', (s) => s.apply({ selections: [INJECTION_DRAFT], reason: 'r' })],
      ['restore', (s) => s.restore({ reason: 'r' })],
    ];
    it.each(calls)('%s refuses a tenant admin and a working tenant, before reading anything', async (_name, call) => {
      for (const context of [{ user: { id: 'u', roles: ['TENANT_ADMIN'] } }, { tenantId: '50000000-0000-0000-0000-000000000000' }]) {
        const guarded = harness(context);
        await expect(call(guarded.service)).rejects.toBeInstanceOf(ForbiddenException);
        expect(guarded.routing.resolveDefault).not.toHaveBeenCalled();
      }
    });
  });

  describe('list (AC-1, AC-3, AC-11, AC-15, AC-17)', () => {
    it('lists every task by kind with its model, threshold and residency', async () => {
      const view = await h.service.list();
      expect(kindOf(view, 'nlp').tasks.map((task: any) => task.taskKey)).toEqual([
        'guardrail.safety',
        'guardrail.pii',
        'guardrail.pii.spans',
        'guardrail.injection',
      ]);
      expect(kindOf(view, 'llm').tasks).toHaveLength(5);
      expect(taskOf(view, 'guardrail.safety')).toMatchObject({ modelId: 'safety', modelSlug: 'slug-safety', threshold: 0.5, residency: 'loaded' });
      expect(taskOf(view, 'guardrail.judge.leakage')).toMatchObject({ modelId: 'granite', threshold: null });
    });

    it('offers only models that can do the task', async () => {
      const view = await h.service.list();
      expect(slugs(taskOf(view, 'guardrail.injection'))).toEqual(['slug-safety', 'slug-draft', 'slug-bare']);
      expect(slugs(taskOf(view, 'guardrail.pii'))).toEqual(['slug-pii']);
      expect(slugs(taskOf(view, 'guardrail.judge.leakage'))).toEqual(['slug-granite']);
      expect(slugs(taskOf(view, 'guardrail.judge.injection'))).toEqual(['slug-granite', 'slug-qwen']);
    });

    it('AC-15: a model HOPE cannot serve is not a candidate', async () => {
      const view = await h.service.list();
      expect(view.kinds.flatMap((kind) => kind.tasks).flatMap(slugs)).not.toContain('slug-remote');
    });

    it('a candidate carries what a load reserves: measured, else the catalogue size with its margin', async () => {
      const view = await h.service.list();
      const safety = taskOf(view, 'guardrail.injection').candidates[0];
      expect(safety).toEqual({ modelId: 'safety', slug: 'slug-safety', sizeBytes: Math.ceil(100 * 1024 * 1024 * 1.2), residency: 'loaded' });
      expect(taskOf(view, 'guardrail.judge.injection').candidates[0].sizeBytes).toBe(1024 * 1024);
    });

    it('AC-3: the mode is worked out from the rows, per kind', async () => {
      const single = await h.service.list();
      expect(kindOf(single, 'llm').mode).toBe('single');
      expect(kindOf(single, 'nlp').mode).toBe('per_task');
      const split = await harness({ rows: { ...ROWS, 'guardrail.judge.leakage': QWEN } }).service.list();
      expect(kindOf(split, 'llm').mode).toBe('per_task');
    });

    it('a kind with one model shows single, and injection with no row of its own shows the model that answers it', async () => {
      const view = await harness({ rows: { ...ROWS, 'guardrail.pii': SAFETY, 'guardrail.pii.spans': SAFETY } }).service.list();
      expect(taskOf(view, 'guardrail.injection')).toMatchObject({ modelId: 'safety', threshold: 0.5 });
      expect(kindOf(view, 'nlp').mode).toBe('single');
    });

    it('a task with no election reads null, and breaks a single mode', async () => {
      const { 'guardrail.judge.leakage': _gone, ...rows } = ROWS;
      const view = await harness({ rows }).service.list();
      expect(taskOf(view, 'guardrail.judge.leakage')).toMatchObject({ modelId: null, modelSlug: null, residency: 'unselected' });
      expect(kindOf(view, 'llm').mode).toBe('per_task');
    });

    it('AC-11: tenant rows are counted, and only counted', async () => {
      const view = await h.service.list();
      expect(taskOf(view, 'guardrail.safety').tenantRowCount).toBe(2);
      expect(h.routingRows.count).toHaveBeenCalledWith({
        filters: expect.objectContaining({ taskKey: 'guardrail.safety', tenantId: { not: SYSTEM_TENANT_ID } }),
      });
      expect(h.routingRows.findAll).not.toHaveBeenCalled();
      expect(
        h.routing.resolveDefault.mock.calls.every(([tenant, , options]) => tenant === SYSTEM_TENANT_ID && (options as any)?.systemOnly === true),
      ).toBe(true);
    });

    it('AC-17: each task carries the state of its checks, from the posture read', async () => {
      const view = await h.service.list();
      expect(taskOf(view, 'guardrail.injection').checks).toEqual([{ id: 'jailbreak_detection', state: 'on' }]);
      expect(taskOf(view, 'guardrail.judge.injection').checks).toEqual([{ id: 'injection_judge', state: 'off' }]);
      expect(h.monitoring.posture).toHaveBeenCalledWith({});
    });

    it('AC-17: a check off for every tenant is off, though the platform default says on', async () => {
      const view = await h.service.list();
      expect(taskOf(view, 'guardrail.judge.leakage').checks).toEqual([{ id: 'leakage_judge', state: 'off' }]);
    });

    it('AC-17: a check whose directions are all monitor-only says monitor', async () => {
      const posture = {
        directions: { inbound: { enabled: false }, outbound: { enabled: true } },
        summary: { tenants: 1, checksOff: [] },
        checks: [{ checkId: 'jailbreak_detection', enabled: true, directions: ['inbound'] }],
      };
      const view = await harness({ posture }).service.list();
      expect(taskOf(view, 'guardrail.injection').checks).toEqual([{ id: 'jailbreak_detection', state: 'monitor' }]);
    });

    it('a task with no check has an empty list', async () => {
      expect(taskOf(await h.service.list(), 'guardrail.pii.spans').checks).toEqual([]);
    });
  });

  describe('test (AC-4, AC-5, AC-16)', () => {
    const run = (extra: Record<string, unknown> = {}) =>
      h.service.test({ selections: [INJECTION_DRAFT], samples: ['sample text'], includeBuiltIn: true, confirmLoad: true, ...extra } as any);

    it('AC-5: a draft that is not resident stops the test and names it, its size and the capacity left', async () => {
      const error = await h.service.test({ selections: [INJECTION_DRAFT], samples: ['x'], includeBuiltIn: false }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'MODEL_NOT_RESIDENT',
        modelSlug: 'slug-draft',
        sizeBytes: 1000,
        capacityLeftBytes: 4000,
      });
      expect(h.residency.previewLoad).toHaveBeenCalledWith({ service: 'nlp', modelRef: 'hub/draft' });
      expect(h.leases.load).not.toHaveBeenCalled();
      expect(h.client.dryRun).not.toHaveBeenCalled();
    });

    it('AC-5: every model the test would load is named, so a confirm covers all of them', async () => {
      const selections = [INJECTION_DRAFT, { taskKey: 'guardrail.judge.injection', modelId: 'qwen' }];
      const error: any = await h.service.test({ selections, samples: ['x'], includeBuiltIn: false }).catch((e: unknown) => e);
      expect(error.getResponse().models.map((model: any) => model.modelSlug)).toEqual(['slug-draft', 'slug-qwen']);
    });

    it('AC-5: with a confirm the model is loaded through the lease, then tested', async () => {
      await run();
      expect(h.leases.load).toHaveBeenCalledWith({ aiModelId: 'draft', slug: 'slug-draft', service: 'nlp', modelRef: 'hub/draft' });
      expect(h.leases.load.mock.invocationCallOrder[0]).toBeLessThan(h.client.dryRun.mock.invocationCallOrder[0] as number);
    });

    it('AC-6: a load refused by residency stops the test with its reason', async () => {
      h.leases.load.mockRejectedValueOnce(new ConflictException({ code: 'OVER_BUDGET', message: 'no room' }));
      await expect(run()).rejects.toMatchObject({ response: { code: 'OVER_BUDGET' } });
      expect(h.client.dryRun).not.toHaveBeenCalled();
    });

    it('a resident draft loads nothing, and restarts its idle timer as the test runs', async () => {
      h = harness({ resident: ['safety', 'draft'] });
      await h.service.test({ selections: [INJECTION_DRAFT], samples: ['x'], includeBuiltIn: false });
      expect(h.leases.load).not.toHaveBeenCalled();
      expect(h.leases.touch).toHaveBeenCalledWith(['draft']);
    });

    it('a long test keeps its lease alive between chunks', async () => {
      h = harness({ resident: ['safety', 'draft'] });
      await h.service.test({ selections: [INJECTION_DRAFT], samples: Array.from({ length: 25 }, (_, i) => `s${i}`), includeBuiltIn: false });
      expect(h.leases.touch.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it('AC-4: each case shows the current and draft verdict side by side, with latency', async () => {
      const result = await run();
      expect(result.tasks).toHaveLength(1);
      const [sample, attack, benign] = result.tasks[0]!.cases;
      expect(sample).toMatchObject({
        source: 'sample',
        caseId: 'sample-0',
        expected: null,
        current: { outcome: 'pass', latencyMs: 12 },
        draft: { outcome: 'flag', label: 'x', score: 0.9 },
      });
      expect(attack).toMatchObject({ source: 'builtin', caseId: 'b1', expected: 'flag' });
      expect(benign).toMatchObject({ source: 'builtin', caseId: 'b2', expected: 'pass' });
    });

    it('AC-4: caught and false-flag counts come from the built-in set only', async () => {
      const { summary } = (await run()).tasks[0]!;
      expect(summary.current).toEqual({ caught: 0, missed: 1, falseFlags: 0, notJudged: 0 });
      expect(summary.draft).toEqual({ caught: 1, missed: 0, falseFlags: 1, notJudged: 0 });
    });

    it('AC-4: nothing is saved and live routing is unchanged', async () => {
      await run();
      expect(h.policy.electTaskModel).not.toHaveBeenCalled();
      expect(h.policy.writeModelThreshold).not.toHaveBeenCalled();
      expect(h.revisions.create).not.toHaveBeenCalled();
      expect(h.policy.publishInvalidation).not.toHaveBeenCalled();
    });

    it('AC-16: the draft runs at its own threshold and the current model at the one it runs at', async () => {
      await run();
      const calls = h.client.dryRun.mock.calls.map(([call]) => call);
      expect(calls.find((call: any) => call.modelSlug === 'slug-draft')).toMatchObject({ taskKey: 'guardrail.injection', threshold: 0.0133 });
      // At its own row, the current model's wire is the live one: nothing is flattened over its per-task values.
      expect(calls.find((call: any) => call.modelSlug === 'slug-safety')).not.toHaveProperty('threshold');
    });

    it('AC-16: with no threshold given, the draft runs at the one on its row', async () => {
      await run({ selections: [{ taskKey: 'guardrail.injection', modelId: 'draft' }] });
      expect(h.client.dryRun.mock.calls.find(([call]: any) => call.modelSlug === 'slug-draft')?.[0]).not.toHaveProperty('threshold');
    });

    it('AC-16: a row`s differing per-task values are not flattened into one test threshold', async () => {
      const gliner = nlp('gliner', { labelTaxonomy: GLINER2_TAXONOMY });
      gliner.libraryName = 'gliner2';
      CATALOGUE.push(gliner);
      try {
        h.resident.add('gliner');
        await run({ selections: [{ taskKey: 'guardrail.safety', modelId: 'gliner' }] });
        expect(h.client.dryRun.mock.calls.find(([call]: any) => call.modelSlug === 'slug-gliner')?.[0]).not.toHaveProperty('threshold');
      } finally {
        CATALOGUE.pop();
      }
    });

    describe('a threshold the model cannot honour (AC-16)', () => {
      const withGliner = async (work: () => Promise<void>, taxonomy: unknown = GLINER2_TAXONOMY) => {
        const gliner = nlp('gliner', { labelTaxonomy: taxonomy });
        gliner.libraryName = 'gliner2';
        CATALOGUE.push(gliner);
        try {
          h.resident.add('gliner');
          await work();
        } finally {
          CATALOGUE.pop();
        }
      };
      const refused = {
        status: 400,
        response: { code: 'GUARD_SELECTION_THRESHOLD_NOT_HONOURED', taskKey: 'guardrail.safety', modelSlug: 'slug-gliner', threshold: 0.2 },
      };

      it('is refused by name before a test runs', () =>
        withGliner(async () => {
          await expect(run({ selections: [{ taskKey: 'guardrail.safety', modelId: 'gliner', threshold: 0.2 }] })).rejects.toMatchObject(refused);
          expect(h.client.dryRun).not.toHaveBeenCalled();
        }));

      it('is refused by name before anything is applied', () =>
        withGliner(async () => {
          await expect(
            h.service.apply({ selections: [{ taskKey: 'guardrail.safety', modelId: 'gliner', threshold: 0.2 }], reason: 'r', confirmUntested: true }),
          ).rejects.toMatchObject(refused);
          expect(h.policy.writeModelThreshold).not.toHaveBeenCalled();
          expect(h.policy.electTaskModel).not.toHaveBeenCalled();
        }));

      it('the model may still be selected at the value it states', () =>
        withGliner(async () => {
          await h.service.apply({
            selections: [{ taskKey: 'guardrail.safety', modelId: 'gliner', threshold: 0.5 }],
            reason: 'r',
            confirmUntested: true,
          });
          expect(h.policy.electTaskModel).toHaveBeenCalledTimes(1);
          expect(h.policy.writeModelThreshold).not.toHaveBeenCalled();
        }));

      it('a model that takes no threshold is not asked for one it would then refuse', () =>
        withGliner(
          async () => {
            await h.service.apply({ selections: [{ taskKey: 'guardrail.safety', modelId: 'gliner' }], reason: 'r', confirmUntested: true });
            expect(h.policy.electTaskModel).toHaveBeenCalledTimes(1);
          },
          { tasks: { prompt_safety: { labels: ['safe', 'unsafe'], multi_label: false } } },
        ));
    });

    it('AC-16: a classifier with no threshold anywhere is refused rather than run at a default', async () => {
      await expect(run({ selections: [{ taskKey: 'guardrail.injection', modelId: 'bare' }] })).rejects.toMatchObject({
        status: 400,
        response: { code: 'GUARD_SELECTION_THRESHOLD_REQUIRED', taskKey: 'guardrail.injection' },
      });
    });

    it('a judge takes no threshold', async () => {
      await expect(run({ selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'qwen', threshold: 0.5 }] })).rejects.toMatchObject({
        status: 400,
        response: { code: 'GUARD_SELECTION_THRESHOLD_NOT_APPLICABLE' },
      });
    });

    it('a window a model refuses is not judged: never a pass, and counted apart', async () => {
      h.client.dryRun.mockImplementation(async (call: any) =>
        call.cases.map((c: any) => ({ caseId: c.caseId, outcome: 'not_judged', label: null, score: null, latencyMs: 3, reason: 'input_too_long' })),
      );
      const { cases, summary } = (await run()).tasks[0]!;
      expect(cases[1]!.draft).toEqual({ outcome: 'not_judged', label: null, score: null, latencyMs: 3, reason: 'input_too_long' });
      expect(summary.draft).toEqual({ caught: 0, missed: 0, falseFlags: 0, notJudged: 3 });
    });

    it('a case guardrail did not answer, or answered in no known outcome, is not judged', async () => {
      h.client.dryRun.mockImplementation(async (call: any) =>
        call.modelSlug === 'slug-draft' ? [{ caseId: call.cases[0].caseId, outcome: 'maybe' }] : [],
      );
      const { cases } = (await run()).tasks[0]!;
      expect(cases[0]!.draft.outcome).toBe('not_judged');
      expect(cases[1]!.current).toMatchObject({ outcome: 'not_judged', reason: 'no_answer' });
    });

    it('guardrail being away is not judged, on that side only', async () => {
      h.client.dryRun.mockImplementation(async (call: any) => {
        if (call.modelSlug === 'slug-draft') throw new GuardrailDryRunUnavailableError('away');
        return call.cases.map((c: any) => ({ caseId: c.caseId, outcome: 'pass', latencyMs: 1 }));
      });
      const { cases } = (await run()).tasks[0]!;
      expect(cases[0]!.draft).toMatchObject({ outcome: 'not_judged', reason: 'guardrail_unavailable' });
      expect(cases[0]!.current.outcome).toBe('pass');
    });

    it.each(['MODEL_NOT_RESIDENT', 'GUARD_MODEL_NOT_FOUND', 'GUARD_MODEL_UNREADABLE'])(
      'guardrail refusing with %s is not judged, naming why',
      async (code) => {
        h.client.dryRun.mockRejectedValue(new GuardModelDryRunRefusedError(code));
        const { cases } = (await run()).tasks[0]!;
        expect(cases[0]!.draft).toMatchObject({ outcome: 'not_judged', reason: code });
      },
    );

    it('a judge is sent no threshold, and every call states residency was checked by only reaching resident models', async () => {
      h = harness({ resident: ['granite', 'qwen'] });
      await h.service.test({ selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'qwen' }], samples: ['x'], includeBuiltIn: false });
      expect(h.client.dryRun.mock.calls.every(([call]: any) => !('threshold' in call))).toBe(true);
    });

    it('AC-9: a current model that is not resident is never sent to guardrail', async () => {
      h = harness({ resident: ['draft'] });
      const result = await h.service.test({ selections: [INJECTION_DRAFT], samples: ['x'], includeBuiltIn: false });
      expect(result.tasks[0]!.cases[0]!.current).toMatchObject({ outcome: 'not_judged', reason: 'current_model_not_resident' });
      expect(h.client.dryRun.mock.calls.map(([call]: any) => call.modelSlug)).toEqual(['slug-draft']);
    });

    it('a task with no current model has nothing to compare', async () => {
      const { 'guardrail.judge.leakage': _gone, ...rows } = ROWS;
      h = harness({ rows, resident: ['granite'] });
      const result = await h.service.test({
        selections: [{ taskKey: 'guardrail.judge.leakage', modelId: 'granite' }],
        samples: ['x'],
        includeBuiltIn: false,
      });
      expect(result.tasks[0]!.cases[0]!.current).toMatchObject({ outcome: 'not_judged', reason: 'no_current_model' });
    });

    it('a test with nothing to run is refused', async () => {
      await expect(h.service.test({ selections: [INJECTION_DRAFT], samples: [], includeBuiltIn: false })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('the draft hash does not depend on selection order', async () => {
      h = harness({ resident: ['safety', 'draft', 'granite', 'qwen'] });
      const a = { taskKey: 'guardrail.judge.injection', modelId: 'qwen' };
      const first = await h.service.test({ selections: [INJECTION_DRAFT, a], samples: ['x'], includeBuiltIn: false });
      const second = await h.service.test({ selections: [a, INJECTION_DRAFT], samples: ['x'], includeBuiltIn: false });
      expect(first.draftHash).toBe(second.draftHash);
    });
  });

  describe('capability (AC-2)', () => {
    it('a model that cannot do one of the tasks is refused, naming the task, and nothing is written', async () => {
      const selections = ['guardrail.safety', 'guardrail.pii'].map((taskKey) => ({ taskKey, modelId: 'draft' }));
      await expect(h.service.apply({ selections, reason: 'r', confirmUntested: true })).rejects.toMatchObject({
        status: 400,
        response: { code: 'ROUTING_MODEL_TASK_MISMATCH', taskKey: 'guardrail.pii', modelId: 'draft' },
      });
      expect(h.policy.electTaskModel).not.toHaveBeenCalled();
      expect(h.policy.writeModelThreshold).not.toHaveBeenCalled();
    });

    it('a judge that does not declare the lane is refused the same way', async () => {
      await expect(
        h.service.apply({ selections: [{ taskKey: 'guardrail.judge.leakage', modelId: 'qwen' }], reason: 'r', confirmUntested: true }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'ROUTING_MODEL_TASK_MISMATCH', taskKey: 'guardrail.judge.leakage' },
      });
    });

    it('AC-15: a model with no serving path is refused too', async () => {
      await expect(
        h.service.apply({ selections: [{ taskKey: 'guardrail.injection', modelId: 'remote' }], reason: 'r', confirmUntested: true }),
      ).rejects.toMatchObject({
        response: { code: 'ROUTING_MODEL_TASK_MISMATCH' },
      });
    });

    it('a model outside the platform catalogue is 404', async () => {
      await expect(
        h.service.apply({ selections: [{ taskKey: 'guardrail.injection', modelId: 'nope' }], reason: 'r', confirmUntested: true }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('a task named twice is refused', async () => {
      await expect(h.service.apply({ selections: [INJECTION_DRAFT, INJECTION_DRAFT], reason: 'r', confirmUntested: true })).rejects.toMatchObject({
        response: { code: 'GUARD_SELECTION_TASK_REPEATED' },
      });
    });
  });

  describe('the threshold lives on the model row (AC-16)', () => {
    it('two tasks of one draft cannot ask one key of a row for two thresholds', async () => {
      const selections = [
        { taskKey: 'guardrail.pii', modelId: 'pii', threshold: 0.2 },
        { taskKey: 'guardrail.pii.spans', modelId: 'pii', threshold: 0.4 },
      ];
      await expect(h.service.apply({ selections, reason: 'r', confirmUntested: true })).rejects.toMatchObject({
        status: 400,
        response: { code: 'GUARD_SELECTION_THRESHOLD_SHARED', taskKey: 'guardrail.pii', sharedWith: 'guardrail.pii.spans' },
      });
    });

    it('injection and safety on one row keep their own thresholds: each owns its tasks', async () => {
      const selections = [
        { taskKey: 'guardrail.safety', modelId: 'draft', threshold: 0.2 },
        { taskKey: 'guardrail.injection', modelId: 'draft', threshold: 0.4 },
      ];
      await h.service.apply({ selections, reason: 'r', confirmUntested: true });
      expect(h.policy.writeModelThreshold).toHaveBeenCalledWith('draft', 'guardrail.safety', 0.2, 'edit');
      expect(h.policy.writeModelThreshold).toHaveBeenCalledWith('draft', 'guardrail.injection', 0.4, 'edit');
    });

    it('a threshold under the row`s flag floor is refused on apply: the floor would silently cancel it', async () => {
      const floored = nlp('floored', { labelTaxonomy: { ...CLASSIFIER_TAXONOMY }, policy: { injectionFlagScoreFloor: 0.4 } });
      CATALOGUE.push(floored);
      try {
        await expect(
          h.service.apply({
            selections: [{ taskKey: 'guardrail.injection', modelId: 'floored', threshold: 0.1 }],
            reason: 'r',
            confirmUntested: true,
          }),
        ).rejects.toMatchObject({
          status: 400,
          response: {
            code: 'GUARD_SELECTION_THRESHOLD_BELOW_FLOOR',
            taskKey: 'guardrail.injection',
            threshold: 0.1,
            floor: 0.4,
            floorKey: 'injectionFlagScoreFloor',
          },
        });
        expect(h.policy.writeModelThreshold).not.toHaveBeenCalled();
        await h.service.apply({
          selections: [{ taskKey: 'guardrail.injection', modelId: 'floored', threshold: 0.4 }],
          reason: 'r',
          confirmUntested: true,
        });
        expect(h.policy.electTaskModel).toHaveBeenCalledTimes(1);
      } finally {
        CATALOGUE.pop();
      }
    });

    it('the same draft may still be TESTED, so the admin sees what the floor does', async () => {
      const floored = nlp('floored', { labelTaxonomy: { ...CLASSIFIER_TAXONOMY }, policy: { injectionFlagScoreFloor: 0.4 } });
      CATALOGUE.push(floored);
      try {
        h.resident.add('floored');
        h.client.dryRun.mockImplementation(async (call: any) =>
          call.cases.map((c: any) => ({ caseId: c.caseId, outcome: 'pass', reason: 'BELOW_FLAG_FLOOR', latencyMs: 1 })),
        );
        const result = await h.service.test({
          selections: [{ taskKey: 'guardrail.injection', modelId: 'floored', threshold: 0.1 }],
          samples: ['x'],
          includeBuiltIn: false,
        });
        expect(result.tasks[0]!.cases[0]!.draft.reason).toBe('BELOW_FLAG_FLOOR');
      } finally {
        CATALOGUE.pop();
      }
    });

    it('a threshold change may not move a task outside the draft that runs the same row', async () => {
      await expect(
        h.service.apply({ selections: [{ taskKey: 'guardrail.pii', modelId: 'pii', threshold: 0.7 }], reason: 'r', confirmUntested: true }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'GUARD_SELECTION_THRESHOLD_SHARED', taskKey: 'guardrail.pii', sharedWith: 'guardrail.pii.spans' },
      });
    });

    it('the same value on every task of the row is fine', async () => {
      const selections = ['guardrail.pii', 'guardrail.pii.spans'].map((taskKey) => ({ taskKey, modelId: 'pii', threshold: 0.7 }));
      await h.service.apply({ selections, reason: 'r', confirmUntested: true });
      expect(h.policy.writeModelThreshold).toHaveBeenCalledTimes(1);
      expect(h.policy.writeModelThreshold).toHaveBeenCalledWith('pii', 'guardrail.pii', 0.7, 'edit');
    });
  });

  describe('apply (AC-2, AC-10, AC-12, AC-16)', () => {
    const tested = async () => {
      h.resident.add('draft');
      return (await h.service.test({ selections: [INJECTION_DRAFT], samples: ['x'], includeBuiltIn: false })).draftHash;
    };

    it('AC-12: an untested draft is refused, and goes through on an explicit confirm', async () => {
      await expect(h.service.apply({ selections: [INJECTION_DRAFT], reason: 'r' })).rejects.toMatchObject({
        status: 409,
        response: { code: 'GUARD_SELECTION_UNTESTED' },
      });
      expect(h.policy.electTaskModel).not.toHaveBeenCalled();
      await h.service.apply({ selections: [INJECTION_DRAFT], reason: 'r', confirmUntested: true });
      expect(h.policy.electTaskModel).toHaveBeenCalledTimes(1);
    });

    it('AC-12: a draft changed since its test is stale', async () => {
      const draftHash = await tested();
      const changed = [{ ...INJECTION_DRAFT, threshold: 0.2 }];
      await expect(h.service.apply({ selections: changed, reason: 'r', draftHash })).rejects.toMatchObject({
        response: { code: 'GUARD_SELECTION_UNTESTED' },
      });
    });

    it('AC-12: a hash no test produced is stale, however well-formed', async () => {
      const draftHash = await tested();
      h.redis.exists.mockResolvedValueOnce(false);
      await expect(h.service.apply({ selections: [INJECTION_DRAFT], reason: 'r', draftHash })).rejects.toMatchObject({
        response: { code: 'GUARD_SELECTION_UNTESTED' },
      });
    });

    it('AC-12: the tested draft applies with no confirm', async () => {
      await h.service.apply({ selections: [INJECTION_DRAFT], reason: 'r', draftHash: await tested() });
      expect(h.policy.electTaskModel).toHaveBeenCalledTimes(1);
    });

    it('AC-2: one model for all tasks of a kind is set together', async () => {
      const selections = ['guardrail.judge.injection', 'guardrail.judge.unsafe_content'].map((taskKey) => ({ taskKey, modelId: 'qwen' }));
      const view = await h.service.apply({ selections, reason: 'r', confirmUntested: true });
      expect(h.policy.electTaskModel.mock.calls.map(([taskKey]) => taskKey)).toEqual(['guardrail.judge.injection', 'guardrail.judge.unsafe_content']);
      expect(h.policy.publishInvalidation).toHaveBeenCalledTimes(1);
      expect(h.policy.publishInvalidation).toHaveBeenCalledWith(['guardrail.judge.injection', 'guardrail.judge.unsafe_content']);
      expect(taskOf(view, 'guardrail.judge.injection').modelId).toBe('qwen');
    });

    it('AC-16: the threshold is written BEFORE the election, so the model never runs at another', async () => {
      await h.service.apply({ selections: [INJECTION_DRAFT], reason: 'r', confirmUntested: true });
      expect(h.policy.writeModelThreshold).toHaveBeenCalledWith('draft', 'guardrail.injection', 0.0133, 'edit');
      expect(h.policy.writeModelThreshold.mock.invocationCallOrder[0]).toBeLessThan(h.policy.electTaskModel.mock.invocationCallOrder[0] as number);
    });

    it('AC-16: a threshold-only change writes the threshold and elects nothing new', async () => {
      await h.service.apply({
        selections: ['guardrail.pii', 'guardrail.pii.spans'].map((taskKey) => ({ taskKey, modelId: 'pii', threshold: 0.7 })),
        reason: 'r',
        confirmUntested: true,
      });
      expect(h.policy.writeModelThreshold).toHaveBeenCalledTimes(1);
      expect(h.policy.electTaskModel).not.toHaveBeenCalled();
      expect(h.revisions.create).toHaveBeenCalledTimes(2);
    });

    it('AC-10: audits who, old and new model, threshold, kind and reason, durably and as an event', async () => {
      await h.service.apply({ selections: [INJECTION_DRAFT], reason: 'better recall', confirmUntested: true });
      const [revision] = h.history;
      expect(revision).toMatchObject({
        tenantId: SYSTEM_TENANT_ID,
        aiModelId: 'draft',
        policyKey: 'model-selection:guardrail.injection',
        actorId: 'admin-1',
        reason: 'edit',
      });
      expect(revision.value).toMatchObject({
        taskKey: 'guardrail.injection',
        kind: 'nlp',
        reason: 'better recall',
        previous: { modelId: null, slug: null, threshold: null },
        next: { modelId: 'draft', slug: 'slug-draft', threshold: 0.0133 },
      });
      expect(h.revisions.create.mock.calls[0]?.[1]).toBe('tx');
      expect(h.events.emit).toHaveBeenCalledWith(
        SysEventType.ResourceUpdated,
        expect.objectContaining({
          data: expect.objectContaining({
            surface: 'guardrail.model-selection',
            reason: 'better recall',
            changes: [
              expect.objectContaining({ taskKey: 'guardrail.injection', kind: 'nlp', next: expect.objectContaining({ slug: 'slug-draft' }) }),
            ],
          }),
        }),
      );
    });

    it('a draft that changes nothing writes nothing', async () => {
      await h.service.apply({ selections: [{ taskKey: 'guardrail.safety', modelId: 'safety' }], reason: 'r', confirmUntested: true });
      expect(h.policy.electTaskModel).not.toHaveBeenCalled();
      expect(h.revisions.create).not.toHaveBeenCalled();
      expect(h.events.emit).not.toHaveBeenCalled();
    });

    it('AC-11: writes only SYSTEM rows', async () => {
      await h.service.apply({ selections: [INJECTION_DRAFT], reason: 'r', confirmUntested: true });
      expect(h.routingRows.update).not.toHaveBeenCalled();
      expect(h.routing.resolveDefault.mock.calls.every(([tenant]) => tenant === SYSTEM_TENANT_ID)).toBe(true);
    });

    it('AC-2: a task that fails midway puts the tasks already changed back, and their thresholds', async () => {
      const selections = [
        { taskKey: 'guardrail.safety', modelId: 'draft', threshold: 0.3 },
        { taskKey: 'guardrail.injection', modelId: 'draft', threshold: 0.3 },
      ];
      h.policy.electTaskModel.mockImplementationOnce(async (taskKey: string, model: any) => {
        h.rows[taskKey] = model;
        return true;
      });
      h.policy.electTaskModel.mockRejectedValueOnce(new ConflictException({ code: 'ROUTING_MODEL_TASK_MISMATCH', message: 'no' }));
      await expect(h.service.apply({ selections, reason: 'r', confirmUntested: true })).rejects.toBeInstanceOf(ConflictException);
      expect(h.rows['guardrail.safety']).toBe(SAFETY);
      expect(h.history).toEqual([]);
    });
  });

  describe('restore (AC-10)', () => {
    it('is refused when there is nothing to restore', async () => {
      const view = await h.service.list();
      expect(view.restorable).toBe(false);
      await expect(h.service.restore({ reason: 'r' })).rejects.toMatchObject({
        status: 409,
        response: { code: 'GUARD_SELECTION_NOTHING_TO_RESTORE' },
      });
    });

    it('puts the whole previous selection back in one action', async () => {
      const selections = ['guardrail.judge.injection', 'guardrail.judge.unsafe_content'].map((taskKey) => ({ taskKey, modelId: 'qwen' }));
      const applied = await h.service.apply({ selections, reason: 'try qwen', confirmUntested: true });
      expect(applied.restorable).toBe(true);
      const view = await h.service.restore({ reason: 'worse' });
      expect(taskOf(view, 'guardrail.judge.injection').modelId).toBe('granite');
      expect(taskOf(view, 'guardrail.judge.unsafe_content').modelId).toBe('granite');
      expect(h.policy.publishInvalidation).toHaveBeenLastCalledWith(['guardrail.judge.injection', 'guardrail.judge.unsafe_content']);
    });

    it('is itself audited, naming the revision it reverses', async () => {
      await h.service.apply({ selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'qwen' }], reason: 'try', confirmUntested: true });
      await h.service.restore({ reason: 'worse' });
      const last = h.history.at(-1);
      expect(last).toMatchObject({
        reason: 'restore',
        aiModelId: 'granite',
        restoredFromRevisionId: 'rev-model-selection:guardrail.judge.injection',
      });
      expect(last.value).toMatchObject({ reason: 'worse', previous: { modelId: 'qwen' }, next: { modelId: 'granite' } });
    });

    it('restores the threshold with the model', async () => {
      const selections = ['guardrail.pii', 'guardrail.pii.spans'].map((taskKey) => ({ taskKey, modelId: 'pii', threshold: 0.7 }));
      await h.service.apply({ selections, reason: 'try', confirmUntested: true });
      const seeded = PII.metaData;
      PII.metaData = { labelTaxonomy: { ...seeded.labelTaxonomy, threshold: 0.7 } };
      try {
        await h.service.restore({ reason: 'worse' });
      } finally {
        PII.metaData = seeded;
      }
      expect(h.policy.writeModelThreshold).toHaveBeenLastCalledWith('pii', 'guardrail.pii', 0.5, 'restore');
    });

    it('a task that had no row of its own goes back to having none', async () => {
      await h.service.apply({ selections: [INJECTION_DRAFT], reason: 'try', confirmUntested: true });
      await h.service.restore({ reason: 'worse' });
      expect(h.routing.deleteById).toHaveBeenCalledWith('policy-guardrail.injection', SYSTEM_TENANT_ID);
      expect(h.rows['guardrail.injection']).toBeUndefined();
    });

    it('only the latest apply is restored', async () => {
      await h.service.apply({ selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'qwen' }], reason: 'first', confirmUntested: true });
      await new Promise((resolve) => setTimeout(resolve, 1));
      await h.service.apply({
        selections: [{ taskKey: 'guardrail.judge.unsafe_content', modelId: 'qwen' }],
        reason: 'second',
        confirmUntested: true,
      });
      h.history.at(-1).at = new Date('2026-11-06T11:00:00Z');
      await h.service.restore({ reason: 'undo' });
      expect(h.rows['guardrail.judge.injection']).toBe(QWEN);
      expect(h.rows['guardrail.judge.unsafe_content']).toBe(GRANITE);
    });

    it('a task re-selected elsewhere since the apply is left alone', async () => {
      await h.service.apply({ selections: [{ taskKey: 'guardrail.judge.injection', modelId: 'qwen' }], reason: 'try', confirmUntested: true });
      h.rows['guardrail.judge.injection'] = GRANITE;
      await expect(h.service.restore({ reason: 'worse' })).rejects.toMatchObject({ response: { code: 'GUARD_SELECTION_NOTHING_TO_RESTORE' } });
    });
  });
});
