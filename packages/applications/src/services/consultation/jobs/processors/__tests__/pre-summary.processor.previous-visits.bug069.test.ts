/**
 * BUG-069 — the async pre-summary job (what the SDK's `pre-summary/async` runs) feeds the previous
 * visits the integrator chose: the ones named at open, or exactly `request.previousConsultationIds`.
 * Before this the job read only the consultation's own case notes, so a revisit (no notes of its own)
 * failed and a selection never reached the prompt. Assertions are on what reaches `assemble`.
 */
import { describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';

import { PreSummaryProcessor } from '../pre-summary.processor';

const TENANT = 'tenant-1';
const PATIENT = 'p-1';
const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const visit = (id: string, n: number) => ({ id, tenantId: TENANT, patientId: PATIENT, appointmentDate: day(n), parentConsultationId: null, status: 'CLOSED_COMPLETE' });

const CURRENT = {
  id: 'consult-1',
  tenantId: TENANT,
  patientId: PATIENT,
  departmentId: 'dept-1',
  doctorId: 'doctor-1',
  appointmentDate: day(25),
  parentConsultationId: 'v3',
  metadata: { previousVisitRefs: ['v2'] } as Record<string, unknown>,
};
const ROWS = [CURRENT, visit('v1', 1), visit('v2', 10), visit('v3', 20)];

function build() {
  const byId = new Map<string, Record<string, unknown>>(ROWS.map((r) => [r.id, r]));
  const assemble = vi.fn().mockResolvedValue({ userPrompt: 'u', systemPrompt: 's', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' });
  const contextItemRepository = {
    findByConsultation: vi.fn().mockResolvedValue([]),
    findById: vi.fn(),
    findByType: vi.fn(async (id: string, type: ContextItemType) =>
      type === ContextItemType.SIGNED_NOTE && id.startsWith('v') ? [{ content: `NOTE-${id}`, createdAt: new Date() }] : [],
    ),
    findLatestByKindKey: vi.fn(async () => null),
    create: vi.fn().mockImplementation(async (entity: any) => ({ id: 'ctx-1', content: entity.content })),
    encryptContentIntoEntity: vi.fn(),
  };
  const consultationRepository = { findById: vi.fn(async (id: string) => byId.get(id) ?? null) };
  const jobMetrics = { recordJobStart: vi.fn(() => () => 1), recordWaitingDuration: vi.fn(), recordJobComplete: vi.fn(), recordJobFailed: vi.fn(), recordTextCallDuration: vi.fn() };
  const processor = new PreSummaryProcessor(
    { notifyProgress: vi.fn(), notifyComplete: vi.fn(), notifyFailed: vi.fn() } as any,
    contextItemRepository as any,
    consultationRepository as any,
    { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: 'PRE-SUMMARY' } }) } } as any,
    { get: vi.fn(() => 'http://text.test') } as any,
    { resolve: vi.fn().mockResolvedValue({ resolvedFrom: 'tenant', template: 'Pre-Summary', promptId: 'p1' }) } as any,
    { assemble } as any,
    jobMetrics as any,
    { run: vi.fn(async (fn: () => Promise<unknown>) => fn()), set: vi.fn(), get: vi.fn() } as any,
  );
  return { processor, assemble };
}

const job = (request: Record<string, unknown>) =>
  ({ id: 'b-1', timestamp: Date.now(), data: { jobId: 'job-1', consultationId: 'consult-1', tenantId: TENANT, userId: 'u-1', request } }) as any;
const visitsOf = (assemble: ReturnType<typeof vi.fn>) => (assemble.mock.calls[0]![0] as { previousVisits?: string }).previousVisits ?? '';

describe('PreSummaryProcessor — previous visits (BUG-069)', () => {
  it('a revisit with no notes of its own is fed by the visits named at open', async () => {
    const { processor, assemble } = build();
    await processor.process(job({ options: {} }));
    expect(visitsOf(assemble)).toContain('NOTE-v3');
    expect(visitsOf(assemble)).toContain('NOTE-v2');
    expect(visitsOf(assemble)).not.toContain('NOTE-v1');
  });

  it('previousConsultationIds replaces that selection for this call', async () => {
    const { processor, assemble } = build();
    await processor.process(job({ options: {}, previousConsultationIds: ['v1', 'v3'] }));
    expect(visitsOf(assemble)).toContain('NOTE-v1');
    expect(visitsOf(assemble)).toContain('NOTE-v3');
    expect(visitsOf(assemble)).not.toContain('NOTE-v2');
  });

  it('an empty list uses no previous visit (and a revisit with nothing else has nothing to summarise)', async () => {
    const { processor, assemble } = build();
    await expect(processor.process(job({ options: {}, previousConsultationIds: [] }))).rejects.toThrow(/No case notes/);
    expect(assemble).not.toHaveBeenCalled();
  });
});
