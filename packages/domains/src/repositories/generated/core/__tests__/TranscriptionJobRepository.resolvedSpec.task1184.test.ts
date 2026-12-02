/**
 * TASK-1184 (lab E-17 T0) — a batch job's `resolvedSpec` snapshot is persisted VERBATIM.
 *
 * `ResolvedAsrSpec` is a cross-language wire contract: `apps/stt` validates it with pydantic models
 * that are `extra='forbid'` and declare many fields REQUIRED-but-nullable (`models.*.localPath`,
 * `models.*.checksum`, `instruction.initialPrompt`, …). The base `Repository.create` scrubs nulls
 * from the payload and used to RECURSE into JSONB columns, so the stored snapshot lost every
 * null-valued key and the worker's `ResolvedAsrSpec.model_validate` failed with "Field required".
 *
 * The expectation here is the committed parity fixture — the exact objects
 * `apps/stt/tests/unit/test_resolved_spec_parity.py` validates on the Python side — so "the row
 * stores exactly this" is "the row stores a spec STT accepts".
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TranscriptionJobType } from '../../../../enums';

vi.mock('../../../../common/unitsOfWork/core', () => ({ CoreUnitOfWorkService: vi.fn() }));

const FIXTURE = resolve(__dirname, '../../../../../../../tests/contracts/resolved-asr-spec.fixture.json');
const cases = Object.entries(JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>).filter(
  ([name, value]) => name !== '$comment' && value && typeof value === 'object' && 'expected' in (value as object),
) as Array<[string, { expected: Record<string, unknown> }]>;

const makeUow = (delegates: Record<string, unknown>) => ({ getDatabaseService: () => delegates });

describe('TranscriptionJobRepository.create — resolvedSpec is stored verbatim (TASK-1184)', () => {
  let delegate: Record<string, ReturnType<typeof vi.fn>>;
  let repo: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test handle on the concrete repository

  beforeEach(async () => {
    delegate = { create: vi.fn().mockImplementation(async ({ data }) => ({ ...data })) };
    const { TranscriptionJobRepository } = await import('../TranscriptionJobRepository');
    repo = new TranscriptionJobRepository(makeUow({ transcriptionJob: delegate }) as never);
  });

  it('the fixture carries nested nulls (otherwise this test proves nothing)', () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(JSON.stringify(cases.map(([, c]) => c.expected))).toContain(':null');
  });

  it.each(cases)('%s: the persisted resolvedSpec deep-equals the parity fixture, nulls included', async (_name, { expected }) => {
    const { TranscriptionJobFactory } = await import('../../../../factories/generated/core/TranscriptionJobFactory');
    const job = TranscriptionJobFactory.CreateTranscriptionJob({
      tenantId: 't-1',
      jobType: TranscriptionJobType.BATCH,
      agentVersionId: 'av-1',
      resolvedSpec: structuredClone(expected) as never,
      mediaId: 'm-1',
      consultationId: null,
    } as never);

    await repo.create(job);

    const data = delegate.create.mock.calls[0][0].data;
    expect(data.resolvedSpec).toStrictEqual(expected);
    // The top-level scrub still applies to every other column.
    expect(data).not.toHaveProperty('consultationId');
  });
});
