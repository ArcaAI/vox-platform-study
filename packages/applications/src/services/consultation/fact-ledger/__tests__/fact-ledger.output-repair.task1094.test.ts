/**
 * TASK-1094 lane B (B2) — the fact-ledger extractor's output is repaired once, then fails fast.
 *
 * TASK-1093 e2e (gemma-4-e2b, OD-6: the model stays): one extraction answered with output that did
 * not parse (`FACT_LEDGER_OUTPUT_INVALID`, a 70 s call). The job then retried three times with
 * exponential backoff and was re-run once more by the note composer — the same input at
 * temperature 0 gives the same answer, so every retry repeated the failure — and the note waited
 * 4 min 44 s before it composed from the verbatim, uncovered transcript.
 *
 * Now: a truncated or prose-wrapped answer is salvaged in code (only the complete facts are kept);
 * otherwise ONE repair call is made; a second invalid answer is a terminal output failure — never
 * retried by the queue and never re-run by the composer.
 */
import { describe, expect, it, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import { AiActivityRunStatus } from '@arcaai/domains';

import { FactLedgerService, FactLedgerOutputError } from '../fact-ledger.service';
import { FACT_LEDGER_AGENT_SLUG, type FactLedgerV1 } from '../fact-ledger.schema';
import { FactLedgerProcessor, FactLedgerQueue, factLedgerJobId } from '../fact-ledger.processor';

const TENANT = 'tenant-1';
const CID = 'consult-1';

const SEGMENTS = [
  {
    id: 'seg-1',
    segmentSeq: 1,
    encounterSeq: 1,
    speaker: 'Doctor',
    t0Ms: 1000,
    content: 'I am starting you on aspirin 75 mg once daily.',
    currentVersionNumber: 1,
  },
  { id: 'seg-2', segmentSeq: 2, encounterSeq: 1, speaker: 'Patient', t0Ms: 2000, content: 'No chest pain at all.', currentVersionNumber: 1 },
];

const ASPIRIN = {
  key: 'medication:aspirin',
  kind: 'dose_change',
  statement: 'Aspirin started at 75 mg once daily.',
  numbers: [{ value: '75', unit: 'mg' }],
  citations: ['S1'],
};
const NO_CHEST_PAIN = { key: 'complaint:chest_pain', kind: 'negation', statement: 'No chest pain.', citations: ['S2'] };

function answer(text: string) {
  return { text, model: 'gemma-4-e2b-it-qat', provider: 'lmstudio', usage: null, promptFragments: null };
}

function harness(...texts: string[]) {
  const repo = {
    findSegments: vi.fn(async () => SEGMENTS),
    findTranscripts: vi.fn(async () => []),
    findEncounterArtifact: vi.fn(async () => null),
  };
  const resolve = vi.fn(async () => ({
    slug: FACT_LEDGER_AGENT_SLUG,
    versionNumber: 1,
    agentVersionId: 'v1',
    agentId: 'a1',
    task: 'TEXT_GENERATION',
  }));
  const invokeText = vi.fn();
  for (const text of texts) invokeText.mockResolvedValueOnce(answer(text));
  const upsert = vi.fn(async (input: { type: string }) => ({ contextItemId: `${input.type}-item`, versionNumber: 1 }));
  const record = vi.fn(async () => undefined);
  const service = new FactLedgerService(
    repo as never,
    { resolve } as never,
    { invokeText } as never,
    { upsertEncounterArtifact: upsert } as never,
    undefined,
    { record } as never,
  );
  return { service, invokeText, upsert, record };
}

function storedFacts(upsert: ReturnType<typeof vi.fn>): FactLedgerV1['facts'] {
  const call = upsert.mock.calls.find((c) => (c[0] as { type: string }).type === 'FACT_LEDGER');
  expect(call).toBeDefined();
  return (JSON.parse((call![0] as { content: string }).content) as FactLedgerV1).facts;
}

const build = (h: ReturnType<typeof harness>) => h.service.buildForEncounter({ tenantId: TENANT, consultationId: CID, encounterSeq: 1 });

describe('TASK-1094 B2 — salvage in code before any repair call', () => {
  it('a truncated facts array keeps every complete fact, with no second call', async () => {
    const full = JSON.stringify({ facts: [ASPIRIN, NO_CHEST_PAIN] });
    const truncated = `${full.slice(0, full.indexOf('"No chest pain.'))}`;
    const h = harness(truncated);

    const result = await build(h);

    expect(result.status).toBe('built');
    expect(h.invokeText).toHaveBeenCalledTimes(1);
    expect(storedFacts(h.upsert).map((f) => f.key)).toEqual(['medication:aspirin']);
  });

  it('a JSON object wrapped in prose is read', async () => {
    const h = harness(`Here are the facts:\n${JSON.stringify({ facts: [ASPIRIN] })}\nDone.`);

    await expect(build(h)).resolves.toMatchObject({ status: 'built' });
    expect(h.invokeText).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-1094 B2 — one bounded repair call', () => {
  it('output with nothing to salvage gets ONE repair call naming the JSON shape', async () => {
    const h = harness('Patient was started on aspirin.', JSON.stringify({ facts: [ASPIRIN, NO_CHEST_PAIN] }));

    await expect(build(h)).resolves.toMatchObject({ status: 'built', factCount: 2 });

    expect(h.invokeText).toHaveBeenCalledTimes(2);
    const repairMessage = (h.invokeText.mock.calls[1][2] as { message: string }).message;
    expect(repairMessage).toContain('[S1');
    expect(repairMessage).toMatch(/\{\s*"facts"/);
  });

  it('a second invalid answer is a terminal output failure: no third call, an ERROR run, nothing stored', async () => {
    const h = harness('not json', 'still not json', JSON.stringify({ facts: [ASPIRIN] }));

    const error = await build(h).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FactLedgerOutputError);
    expect(h.invokeText).toHaveBeenCalledTimes(2);
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ status: AiActivityRunStatus.ERROR, errorCode: 'FACT_LEDGER_OUTPUT_INVALID' }));
  });
});

describe('TASK-1094 B2 — a terminal output failure is never retried', () => {
  function processorWith(error: Error) {
    const factLedger = { buildForEncounter: vi.fn(async () => Promise.reject(error)) };
    const cls = { run: (fn: () => unknown) => fn(), set: vi.fn(), get: vi.fn(), getId: vi.fn(() => 'rid'), isActive: vi.fn(() => false) };
    return new FactLedgerProcessor(factLedger as never, cls as never);
  }
  const job = { id: 'j1', data: { tenantId: TENANT, consultationId: CID, encounterSeq: 1, inputDigest: 'sha256:abc' }, opts: {} };

  it('the worker turns it into an UnrecoverableError (BullMQ skips the remaining attempts)', async () => {
    const error = await processorWith(new FactLedgerOutputError('Fact-ledger extractor returned no JSON object'))
      .process(job as never)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(String((error as Error).message)).toContain('FACT_LEDGER_OUTPUT_INVALID');
  });

  it('any other failure (a dependency down) still retries', async () => {
    const error = await processorWith(new Error('text service unavailable'))
      .process(job as never)
      .catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(UnrecoverableError);
  });

  it('the composer does not re-run a job that failed on its output', async () => {
    const found = {
      data: { tenantId: TENANT, consultationId: CID, encounterSeq: 1, inputDigest: 'sha256:abc' },
      failedReason: 'FACT_LEDGER_OUTPUT_INVALID: Fact-ledger extractor returned no JSON object',
      getState: vi.fn(async () => 'failed'),
      remove: vi.fn(async () => undefined),
    };
    const add = vi.fn(async () => undefined);
    const getJob = vi.fn(async () => found);
    const queue = new FactLedgerQueue({ getJob, add } as never);

    await expect(queue.retryIfFailed(found.data)).resolves.toBe(false);
    expect(getJob).toHaveBeenCalledWith(factLedgerJobId(found.data));
    expect(found.remove).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it('the probe reports a job failed on its output (and nothing else) to the composer', async () => {
    const ref = { consultationId: CID, encounterSeq: 1, inputDigest: 'sha256:abc' };
    const probe = (state: string, failedReason?: string) =>
      new FactLedgerQueue({ getJob: vi.fn(async () => ({ getState: async () => state, failedReason })) } as never);

    await expect(probe('failed', 'FACT_LEDGER_OUTPUT_INVALID: no JSON').failedOnOutput(ref)).resolves.toBe(true);
    await expect(probe('failed', 'text service unavailable').failedOnOutput(ref)).resolves.toBe(false);
    await expect(probe('active').failedOnOutput(ref)).resolves.toBe(false);
    await expect(
      new FactLedgerQueue({ getJob: vi.fn(async () => Promise.reject(new Error('redis down'))) } as never).failedOnOutput(ref),
    ).resolves.toBe(false);
  });
});
