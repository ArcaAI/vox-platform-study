/**
 * TASK-1078 N4 item 2 (owner option A) — the fact ledger is an internal EXTRACTION artifact.
 *
 * The extraction call declares `responseUse: 'extraction'`; the egress enrichment states it on the
 * TEXT body as `response_use` from that hint ONLY (a caller's body copy is discarded, so a client can
 * never declare its own response an extraction to silence a warning). Guardrail then records an
 * outbound classifier warning on the ledger without a clinician notice — the note those facts reach
 * is screened outbound in its own right.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ClsService } from 'nestjs-cls';
import type { IActiveUserContext } from '../../../../interfaces';
import { TextRequestEnrichmentService } from '../../../text-request/text-request-enrichment.service';
import { FactLedgerService } from '../fact-ledger.service';
import { FACT_LEDGER_AGENT_SLUG } from '../fact-ledger.schema';

describe('fact ledger — declared an extraction on its outbound screen', () => {
  it('the extraction call carries responseUse: extraction', async () => {
    const invokeText = vi.fn(async () => ({ text: JSON.stringify({ facts: [] }), model: 'm', provider: 'p', usage: null, promptFragments: null }));
    const service = new FactLedgerService(
      {
        findSegments: vi.fn(async () => [
          { id: 'seg-1', segmentSeq: 1, encounterSeq: 1, speaker: 'Doctor', t0Ms: 0, content: 'Metformin increased.', currentVersionNumber: 1 },
        ]),
        findTranscripts: vi.fn(async () => []),
        findEncounterArtifact: vi.fn(async () => null),
      } as never,
      {
        resolve: vi.fn(async () => ({
          slug: FACT_LEDGER_AGENT_SLUG,
          versionNumber: 1,
          agentVersionId: 'v1',
          agentId: 'a1',
          task: 'TEXT_GENERATION',
        })),
      } as never,
      { invokeText } as never,
      { upsertEncounterArtifact: vi.fn(async () => ({ contextItemId: 'ledger', versionNumber: 1 })) } as never,
      undefined,
      { record: vi.fn(async () => undefined) } as never,
    );

    await service.buildForEncounter({ tenantId: 'tenant-1', consultationId: 'consult-1', encounterSeq: 1 });

    const options = invokeText.mock.calls.at(-1)?.[4] as { attribution?: Record<string, unknown> } | undefined;
    expect(options?.attribution).toMatchObject({ responseUse: 'extraction' });
  });
});

describe('egress enrichment — response_use only from the gateway`s own hint', () => {
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? 'tenant-a' : undefined)) } as unknown as ClsService<IActiveUserContext>;
  const enrichment = () => new TextRequestEnrichmentService(cls);

  it('states the declared use', async () => {
    const body = await enrichment().applyEgressSafety({ prompt: 'p' } as Record<string, unknown>, { responseUse: 'extraction' });
    expect(body.response_use).toBe('extraction');
  });

  it('discards a caller-supplied copy', async () => {
    const body = await enrichment().applyEgressSafety({ prompt: 'p', response_use: 'extraction' } as Record<string, unknown>, {});
    expect('response_use' in body).toBe(false);
  });
});
