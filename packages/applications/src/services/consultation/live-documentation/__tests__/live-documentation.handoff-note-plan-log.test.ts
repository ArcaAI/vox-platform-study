/**
 * ALaaS#440 — QC must be able to prove which same-day encounters fed a note's prompt, including an
 * encounter the note does not cite. Citations cannot prove that; the plan's own sources can, so the
 * handoff's composition log names them. Ids and counts only.
 */
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';

const TENANT = 'tenant-plan-log';
const CID = 'consultation-plan-log';
const RECORD = { endedAt: '2026-11-03T08:27:00.000Z', tenantId: TENANT, outputs: {}, noteNodeIds: ['n_summary'] };
const REF = { consultationId: CID, mode: 'final' as const, planId: '0199a000-0000-7000-8000-000000000001' };
const ENCOUNTERS = [
  { seq: 1, segmentCount: 20, rendered: 'ledger_cited' },
  { seq: 2, segmentCount: 32, rendered: 'verbatim' },
];

function buildService(composeNotePlan: ReturnType<typeof vi.fn>) {
  const stored = new Map<string, string>([[`live-doc:handoff:${CID}`, JSON.stringify(RECORD)]]);
  const cache = {
    get: vi.fn(async (key: string) => stored.get(key) ?? null),
    exists: vi.fn(async (key: string) => stored.has(key)),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      stored.set(key, value);
    }),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
  };
  const args: unknown[] = new Array(34).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = cache;
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[15] = {
    findById: vi.fn(async () => ({
      id: CID,
      tenantId: TENANT,
      doctorId: 'doctor-1',
      departmentId: null,
      status: 'STOPPED',
      metadata: null,
      segmentSeqHead: 79,
      currentEncounterSeq: 2,
    })),
  };
  args[32] = { composeNotePlan };
  return new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
}

describe('readLiveHandoff — the composition log names the plan’s encounters (ALaaS#440)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs every encounter source beside the plan id', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const service = buildService(vi.fn().mockResolvedValue({ notePlanRef: REF, strategy: 'single_pass', callCount: 1, encounters: ENCOUNTERS }));

    await service.readLiveHandoff(CID, ['n_summary'], 'run-1');

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Note plan composed for the live handoff',
        consultationId: CID,
        planId: REF.planId,
        encounters: ENCOUNTERS,
      }),
    );
  });
});
