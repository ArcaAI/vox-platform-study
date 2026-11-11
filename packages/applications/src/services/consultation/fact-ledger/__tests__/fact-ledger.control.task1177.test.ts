/**
 * TASK-1177 — the producer obeys the fact-ledger policy.
 *
 *  - AC-2/AC-5: ledger off ⇒ the listener queues nothing on encounter stop or a transcript rebuild,
 *    and a job already queued does not call the extractor (the switch may change in between).
 *  - OD-7 (A, build on demand): a job the note composer queued ON DEMAND runs even with the ledger off.
 *  - AC-9: the extractor is the policy's agent (the workflow's `extractorAgentSlug`, else the built-in).
 *  - AC-10: a missing / inactive / wrong-task extractor fails ONCE, terminally, with a named code —
 *    no 3× retry, no re-run by the composer, and the composer stops waiting for it.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { AiActivityRunStatus } from '@arcaai/domains';

import { FactLedgerAgentUnavailableError, FactLedgerService, FACT_LEDGER_AGENT_UNAVAILABLE } from '../fact-ledger.service';
import { FACT_LEDGER_AGENT_SLUG } from '../fact-ledger.schema';
import { FactLedgerListener } from '../fact-ledger.listener';
import { FactLedgerProcessor, FactLedgerQueue } from '../fact-ledger.processor';
import type { FactLedgerPolicy } from '../fact-ledger-policy';

const TENANT = 'tenant-1177';
const CID = 'consult-1177';

const policyOf = (overrides: Partial<FactLedgerPolicy> = {}) => ({
  resolve: vi.fn(
    async (): Promise<FactLedgerPolicy> => ({
      enabled: true,
      source: 'default',
      extractorAgentSlug: FACT_LEDGER_AGENT_SLUG,
      workflowDefinitionSlug: null,
      ...overrides,
    }),
  ),
});

const cls = { run: (fn: () => unknown) => fn(), set: vi.fn(), get: vi.fn(), getId: vi.fn(() => 'rid'), isActive: vi.fn(() => false) };

function listenerWith(policy: ReturnType<typeof policyOf> | undefined) {
  const factLedger = {
    computeEncounterDigest: vi.fn(async () => 'sha256:aaa'),
    staleLedgerEncounters: vi.fn(async () => [{ encounterSeq: 1, inputDigest: 'sha256:bbb' }]),
  };
  const queue = { enqueue: vi.fn(async () => undefined) };
  const listener = new FactLedgerListener(factLedger as never, queue as never, cls as never, policy as never);
  return { listener, queue, factLedger };
}

describe('FactLedgerListener — AC-2/AC-5', () => {
  it('ledger on: an encounter stop queues its ledger (today’s behaviour)', async () => {
    const { listener, queue } = listenerWith(policyOf());
    await listener.onEncounterStopped({ tenantId: TENANT, consultationId: CID, encounterSeq: 1 } as never);
    expect(queue.enqueue).toHaveBeenCalledWith({ tenantId: TENANT, consultationId: CID, encounterSeq: 1, inputDigest: 'sha256:aaa' });
  });

  it('ledger off: nothing is queued on a stop, a rebuild or an uploaded transcript', async () => {
    const policy = policyOf({ enabled: false, source: 'workflow' });
    const { listener, queue, factLedger } = listenerWith(policy);
    await listener.onEncounterStopped({ tenantId: TENANT, consultationId: CID, encounterSeq: 1 } as never);
    await listener.onFullTranscriptRebuilt({ tenantId: TENANT, consultationId: CID } as never);
    await listener.onContextAdded({ tenantId: TENANT, consultationId: CID, contextType: 'TRANSCRIPT' } as never);
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(factLedger.computeEncounterDigest).not.toHaveBeenCalled();
    expect(policy.resolve).toHaveBeenCalledWith({ tenantId: TENANT, consultationId: CID });
  });

  it('unwired policy: the ledger is on (no fixture changes behaviour)', async () => {
    const { listener, queue } = listenerWith(undefined);
    await listener.onEncounterStopped({ tenantId: TENANT, consultationId: CID, encounterSeq: 1 } as never);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });
});

describe('FactLedgerProcessor — the switch is re-read at run time', () => {
  const job = (data: Record<string, unknown> = {}) => ({
    id: 'j1',
    data: { tenantId: TENANT, consultationId: CID, encounterSeq: 1, inputDigest: 'sha256:abc', ...data },
    opts: {},
  });
  function processorWith(policy: ReturnType<typeof policyOf>, error?: Error) {
    const factLedger = {
      buildForEncounter: vi.fn(async () => {
        if (error) throw error;
        return { status: 'skipped', reason: 'unchanged', inputDigest: 'sha256:abc' };
      }),
    };
    return { processor: new FactLedgerProcessor(factLedger as never, cls as never, undefined, policy as never), factLedger };
  }

  it('switched off after the job was queued: no extraction', async () => {
    const { processor, factLedger } = processorWith(policyOf({ enabled: false }));
    await processor.process(job() as never);
    expect(factLedger.buildForEncounter).not.toHaveBeenCalled();
  });

  it('OD-7 — a job the note composer queued on demand runs with the ledger off', async () => {
    const { processor, factLedger } = processorWith(policyOf({ enabled: false, extractorAgentSlug: 'long-ledger' }));
    await processor.process(job({ onDemand: true }) as never);
    expect(factLedger.buildForEncounter).toHaveBeenCalledWith({
      tenantId: TENANT,
      consultationId: CID,
      encounterSeq: 1,
      extractorAgentSlug: 'long-ledger',
    });
  });

  it('AC-9 — the policy’s extractor is the one built with', async () => {
    const { processor, factLedger } = processorWith(policyOf({ extractorAgentSlug: 'long-ledger' }));
    await processor.process(job() as never);
    expect(factLedger.buildForEncounter).toHaveBeenCalledWith(expect.objectContaining({ extractorAgentSlug: 'long-ledger' }));
  });

  it('AC-10 — an unavailable extractor is terminal (BullMQ skips the remaining attempts)', async () => {
    const { processor } = processorWith(policyOf(), new FactLedgerAgentUnavailableError("Agent 'gone' is not available"));
    const error = await processor.process(job() as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(String((error as Error).message)).toContain(FACT_LEDGER_AGENT_UNAVAILABLE);
  });
});

describe('FactLedgerQueue — AC-10 terminal reasons', () => {
  const ref = { consultationId: CID, encounterSeq: 1, inputDigest: 'sha256:abc' };
  const reason = `${FACT_LEDGER_AGENT_UNAVAILABLE}: Agent 'gone' is not available`;

  it('the composer neither re-runs nor waits on an extractor-unavailable failure', async () => {
    const found = { data: { tenantId: TENANT, ...ref }, failedReason: reason, getState: vi.fn(async () => 'failed'), remove: vi.fn() };
    const add = vi.fn();
    const queue = new FactLedgerQueue({ getJob: vi.fn(async () => found), add } as never);
    await expect(queue.retryIfFailed(found.data)).resolves.toBe(false);
    expect(add).not.toHaveBeenCalled();
    await expect(queue.failedOnOutput(ref)).resolves.toBe(true);
  });

  it('an on-demand job carries its flag', async () => {
    const add = vi.fn(async () => undefined);
    await new FactLedgerQueue({ add } as never).enqueue({ tenantId: TENANT, ...ref, onDemand: true });
    expect(add).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ onDemand: true }), expect.any(Object));
  });
});

describe('FactLedgerService — AC-9/AC-10 extractor choice', () => {
  const SEGMENT = {
    id: 'seg-1',
    segmentSeq: 1,
    encounterSeq: 1,
    speaker: 'Doctor',
    t0Ms: 1000,
    content: 'I am starting you on aspirin 75 mg once daily.',
    currentVersionNumber: 1,
  };
  function serviceWith(resolve: ReturnType<typeof vi.fn>) {
    const repo = {
      findSegments: vi.fn(async () => [SEGMENT]),
      findTranscripts: vi.fn(async () => []),
      findEncounterArtifact: vi.fn(async () => null),
    };
    const invokeText = vi.fn(async () => ({ text: JSON.stringify({ facts: [] }), model: 'm', provider: 'p', usage: null, promptFragments: null }));
    const record = vi.fn(async () => undefined);
    const upsert = vi.fn(async (input: { type: string }) => ({ contextItemId: `${input.type}-item`, versionNumber: 1 }));
    const service = new FactLedgerService(
      repo as never,
      { resolve } as never,
      { invokeText } as never,
      { upsertEncounterArtifact: upsert } as never,
      undefined,
      { record } as never,
    );
    return { service, invokeText, record };
  }
  const agent = { slug: 'long-ledger', versionNumber: 2, agentVersionId: 'v2', agentId: 'a2', task: 'TEXT_GENERATION' };

  it('resolves the named extractor', async () => {
    const resolve = vi.fn(async () => agent);
    const { service } = serviceWith(resolve);
    await service.buildForEncounter({ tenantId: TENANT, consultationId: CID, encounterSeq: 1, extractorAgentSlug: 'long-ledger' });
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT, agentSlug: 'long-ledger' }));
  });

  it('no slug named ⇒ the built-in extractor', async () => {
    const resolve = vi.fn(async () => ({ ...agent, slug: FACT_LEDGER_AGENT_SLUG }));
    const { service } = serviceWith(resolve);
    await service.buildForEncounter({ tenantId: TENANT, consultationId: CID, encounterSeq: 1 });
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ agentSlug: FACT_LEDGER_AGENT_SLUG }));
  });

  it.each([
    ['missing or inactive', new NotFoundException('Agent not found')],
    ['the wrong task', new BadRequestException("Agent 'x' is a SPEECH_TO_TEXT agent; this call needs TEXT_GENERATION.")],
  ])('a %s extractor is FactLedgerAgentUnavailableError, recorded on the run, with no extraction call', async (_label, cause) => {
    const resolve = vi.fn(async () => Promise.reject(cause));
    const { service, invokeText, record } = serviceWith(resolve);
    const error = await service
      .buildForEncounter({ tenantId: TENANT, consultationId: CID, encounterSeq: 1, extractorAgentSlug: 'gone' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FactLedgerAgentUnavailableError);
    expect((error as FactLedgerAgentUnavailableError).code).toBe(FACT_LEDGER_AGENT_UNAVAILABLE);
    expect(invokeText).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ status: AiActivityRunStatus.ERROR, errorCode: FACT_LEDGER_AGENT_UNAVAILABLE }));
  });

  it('any other resolver failure (a dependency down) stays retryable', async () => {
    const resolve = vi.fn(async () => Promise.reject(new Error('db down')));
    const { service } = serviceWith(resolve);
    const error = await service.buildForEncounter({ tenantId: TENANT, consultationId: CID, encounterSeq: 1 }).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(FactLedgerAgentUnavailableError);
  });
});
