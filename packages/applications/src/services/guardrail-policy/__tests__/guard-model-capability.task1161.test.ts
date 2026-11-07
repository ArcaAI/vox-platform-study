/** TASK-1161 — which key decides a task on a row, the row's flag floor, and the guardrail refusals of a test. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { guardFlagFloor, guardModelThreshold, guardThresholdKeys, guardThresholdRefusal } from '../guard-model-capability';
import { GuardModelDryRunRefusedError, GuardModelTestClient } from '../guard-model-test.client';
import { GuardrailDryRunUnavailableError } from '../guardrail-judge-dry-run.client';

const ROW: any = {
  metaData: {
    labelTaxonomy: {
      threshold: 0.5,
      tasks: {
        jailbreak_detection: { labels: ['x'], cls_threshold: 0.4 },
        prompt_safety: { labels: ['y'], cls_threshold: 0.3 },
        response_safety: { labels: ['z'] },
      },
    },
    policy: { injectionFlagScoreFloor: 0.4, promptSafetyFlagScoreFloor: 0.2, responseSafetyFlagScoreFloor: 0.6 },
  },
};

describe('TASK-1161 threshold keys (AC-16)', () => {
  it('a classifier task is decided by its own cls_threshold, which is the key the dry run sends', () => {
    expect(guardThresholdKeys('guardrail.injection', ROW)).toEqual(['labelTaxonomy.tasks.jailbreak_detection.cls_threshold']);
    expect(guardThresholdKeys('guardrail.safety', ROW)).toEqual([
      'labelTaxonomy.tasks.prompt_safety.cls_threshold',
      'labelTaxonomy.tasks.response_safety.cls_threshold',
    ]);
  });

  it('PII extraction is decided by the row threshold', () => {
    expect(guardThresholdKeys('guardrail.pii', ROW)).toEqual(['labelTaxonomy.threshold']);
    expect(guardThresholdKeys('guardrail.pii.spans', ROW)).toEqual(['labelTaxonomy.threshold']);
  });

  it('reads the value the task runs at', () => {
    expect(guardModelThreshold('guardrail.injection', ROW)).toBe(0.4);
    expect(guardModelThreshold('guardrail.pii', ROW)).toBe(0.5);
    expect(guardModelThreshold('guardrail.judge.leakage', ROW)).toBeNull();
    expect(guardModelThreshold('guardrail.injection', { metaData: { labelTaxonomy: { threshold: 0.2 } } } as any)).toBe(0.2);
  });

  it('finds the highest flag floor of a task, and none for PII', () => {
    expect(guardFlagFloor('guardrail.injection', ROW)).toEqual({ key: 'injectionFlagScoreFloor', value: 0.4 });
    expect(guardFlagFloor('guardrail.safety', ROW)).toEqual({ key: 'responseSafetyFlagScoreFloor', value: 0.6 });
    expect(guardFlagFloor('guardrail.pii', ROW)).toBeNull();
    expect(guardFlagFloor('guardrail.injection', { metaData: {} } as any)).toBeNull();
  });
});

describe('TASK-1161 a threshold the runtime can honour (AC-16)', () => {
  // The seeded rows, trimmed: `packages/database/.../seed/ai-models/nlp.ts`.
  const PROMPT_GUARD: any = {
    libraryName: 'transformers',
    metaData: {
      labelTaxonomy: {
        threshold: 0.5,
        tasks: { jailbreak_detection: { labels: ['BENIGN', 'MALICIOUS'], multi_label: false, cls_threshold: 0.5, benign_labels: ['BENIGN'] } },
      },
    },
  };
  const GLINER2: any = {
    libraryName: 'gliner2',
    metaData: {
      labelTaxonomy: {
        threshold: 0.5,
        labels: ['person'],
        tasks: {
          prompt_safety: { labels: ['safe', 'unsafe'], multi_label: false },
          prompt_toxicity: { labels: ['a', 'b'], multi_label: true, cls_threshold: 0.4 },
          jailbreak_detection: { labels: ['benign', 'jailbreak'], multi_label: true, cls_threshold: 0.4 },
        },
      },
    },
  };

  it('a sequence classifier honours it, on the key its runtime reads first', () => {
    expect(guardThresholdRefusal('guardrail.injection', PROMPT_GUARD)).toBeNull();
    expect(guardThresholdKeys('guardrail.injection', PROMPT_GUARD)).toEqual(['labelTaxonomy.tasks.jailbreak_detection.cls_threshold']);
  });

  it('gliner2 always returns the top label of a single-label task, so it cannot honour one there', () => {
    expect(guardThresholdRefusal('guardrail.safety', GLINER2)).toContain('prompt_safety');
    expect(guardThresholdRefusal('guardrail.safety', GLINER2)).not.toContain('prompt_toxicity');
  });

  it('no library is gliner2, as on the nlp route', () => {
    expect(guardThresholdRefusal('guardrail.safety', { ...GLINER2, libraryName: null })).toContain('prompt_safety');
  });

  it('gliner2 honours it on a multi-label task, and PII extraction takes it on the call', () => {
    expect(guardThresholdRefusal('guardrail.injection', GLINER2)).toBeNull();
    expect(guardThresholdRefusal('guardrail.pii', GLINER2)).toBeNull();
  });

  it('a row with no task for the threshold to land on cannot honour one', () => {
    expect(guardThresholdRefusal('guardrail.safety', PROMPT_GUARD)).toContain('no task');
  });
});

describe('TASK-1161 guardrail client', () => {
  const clientWith = (post: unknown) =>
    new GuardModelTestClient(
      { axiosRef: { post, get: vi.fn() } } as any,
      { get: () => 'http://guardrail' } as any,
      { getSecretOptional: vi.fn(async () => 'a-real-token') } as any,
    );
  const call = { taskKey: 'guardrail.injection', modelSlug: 'm', threshold: 0.1, cases: [{ caseId: 'a', text: 't' }] };
  const rejected = (status: number, data: unknown) => vi.fn(async () => Promise.reject({ response: { status, data } }));

  it('states residency on every call, as SYSTEM', async () => {
    const post = vi.fn(async () => ({ data: { results: [{ caseId: 'a' }] } }));
    await expect(clientWith(post).dryRun(call)).resolves.toEqual([{ caseId: 'a' }]);
    const [url, body, config] = post.mock.calls[0] as unknown as [string, any, any];
    expect(url).toBe('http://guardrail/api/v1/guardrail/models/dry-run');
    expect(body).toMatchObject({ resident: true, threshold: 0.1 });
    expect(config.headers['X-Tenant-Id']).toBe('00000000-0000-0000-0000-000000000000');
  });

  it.each([
    [409, { detail: { code: 'MODEL_NOT_RESIDENT', modelSlug: 'm' } }, 'MODEL_NOT_RESIDENT'],
    [404, { detail: { code: 'GUARD_MODEL_NOT_FOUND' } }, 'GUARD_MODEL_NOT_FOUND'],
    [503, { code: 'GUARD_MODEL_UNREADABLE' }, 'GUARD_MODEL_UNREADABLE'],
    [422, { detail: [{ msg: 'threshold' }] }, 'GUARD_MODEL_TEST_REJECTED'],
  ])('maps a %i to its code', async (status, data, code) => {
    await expect(clientWith(rejected(status, data)).dryRun(call)).rejects.toEqual(new GuardModelDryRunRefusedError(code));
  });

  it('anything else is unavailable', async () => {
    await expect(clientWith(rejected(500, {})).dryRun(call)).rejects.toBeInstanceOf(GuardrailDryRunUnavailableError);
    await expect(clientWith(rejected(503, {})).dryRun(call)).rejects.toBeInstanceOf(GuardrailDryRunUnavailableError);
  });
});
