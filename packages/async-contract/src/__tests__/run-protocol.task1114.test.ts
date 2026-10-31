/**
 * TASK-1114 AC-5 — `model.response`, the admin-only settle of ONE model call, held to the fixture
 * `tests/contracts/run-protocol.fixture.json` (the harness mirror reads the same file).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ADMIN_RUN_EVENT_TYPES,
  PUBLIC_RUN_EVENT_TYPES,
  RUN_EVENT_DATA_SCHEMAS,
  RUN_EVENT_NODE_SCOPE,
  RUN_EVENT_VISIBILITY,
  runEventProblems,
  toPublicRunEvent,
  type RunEventV2,
} from '../run-protocol';

interface Entry {
  name: string;
  event: RunEventV2;
  problem?: string;
  plane?: 'public' | 'admin';
}

// __dirname, not import.meta.url: this package's tests compile to CommonJS (see envelope.test.ts).
const fixture = JSON.parse(readFileSync(join(__dirname, '../../../../tests/contracts/run-protocol.fixture.json'), 'utf-8')) as {
  visibility: Record<string, string>;
  nodeScope: Record<string, string>;
  examples: Entry[];
  invalid: Entry[];
};

const examples = fixture.examples.filter((entry) => entry.event.type === 'model.response');
const ok = examples.find((entry) => entry.name === 'model.response')!.event;

describe('model.response — catalogue', () => {
  it('is an admin type with a required nodeId, right after model.request, in the fixture too', () => {
    expect(ADMIN_RUN_EVENT_TYPES).toContain('model.response');
    expect(PUBLIC_RUN_EVENT_TYPES).not.toContain('model.response');
    expect(ADMIN_RUN_EVENT_TYPES.indexOf('model.response')).toBe(ADMIN_RUN_EVENT_TYPES.indexOf('model.request') + 1);
    expect(RUN_EVENT_VISIBILITY['model.response']).toBe('admin');
    expect(RUN_EVENT_NODE_SCOPE['model.response']).toBe('required');
    expect(fixture.visibility['model.response']).toBe('admin');
    expect(fixture.nodeScope['model.response']).toBe('required');
  });

  it('declares exactly the frozen W1 fields plus the media fields', () => {
    const schema = RUN_EVENT_DATA_SCHEMAS['model.response'];
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      [
        'attempt',
        'provider',
        'model',
        'connectionId',
        'fundingTier',
        'outcome',
        'errorCode',
        'finishReason',
        'ttftMs',
        'latencyMs',
        'tokens',
        'costEstimate',
        'requestId',
        'composedPromptId',
        'ttfaMs',
        'audioSeconds',
        'characters',
        'sampleRate',
        'format',
        'device',
        'inferenceMs',
        'modelVersion',
      ].sort(),
    );
    expect([...(schema.required ?? [])].sort()).toEqual(['attempt', 'latencyMs', 'model', 'outcome', 'provider']);
  });
});

describe('model.response — fixture examples', () => {
  it('has an ok, an error, a cancelled and a media example', () => {
    expect(examples.map((entry) => entry.event.data)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outcome: 'ok' }),
        expect.objectContaining({ outcome: 'error' }),
        expect.objectContaining({ outcome: 'cancelled' }),
        expect.objectContaining({ audioSeconds: expect.any(Number) }),
      ]),
    );
  });

  it.each(examples.map((entry) => [entry.name, entry] as const))('%s is valid', (_name, entry) => {
    expect(runEventProblems(entry.event)).toEqual([]);
  });

  it.each(fixture.invalid.filter((entry) => entry.event.type === 'model.response').map((entry) => [entry.name, entry] as const))(
    '%s is refused',
    (_name, entry) => {
      const problems = runEventProblems(entry.event, entry.plane ? { plane: entry.plane } : {});
      expect(problems.join('\n')).toContain(entry.problem);
    },
  );
});

describe('model.response — the closed schema', () => {
  const withData = (data: Record<string, unknown>) => ({ ...ok, data: { ...ok.data, ...data } });

  it.each([
    ['fundingTier', { fundingTier: 'tenant' }],
    ['attempt', { attempt: 0 }],
    ['tokens', { tokens: { in: 1 } }],
    ['costEstimate', { costEstimate: { amount: 1 } }],
    ['latencyMs', { latencyMs: -1 }],
  ] as const)('refuses a bad %s', (field, data) => {
    expect(runEventProblems(withData(data)).join('\n')).toContain(field);
  });

  it('never reaches the public plane', () => {
    expect(toPublicRunEvent(ok)).toBeNull();
    expect(runEventProblems(ok, { plane: 'public' }).join('\n')).toContain('admin');
  });
});
