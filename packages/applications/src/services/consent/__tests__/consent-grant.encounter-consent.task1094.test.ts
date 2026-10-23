/**
 * TASK-1094 round 2 (owner) — consent is recorded PER ENCOUNTER, at the Start that begins it.
 *
 * Grants are patient-level and idempotent (one ACTIVE grant per purpose — a partial unique index),
 * so `ensureConsultationConsent` writes NOTHING for a patient who already consented: the live e2e
 * found a post-sign revisit (a new chained consultation) with no consent record at all. The
 * per-encounter record is therefore a WORM `CONSENT_GIVEN` row BOUND to the consultation and the
 * encounter, written on every encounter start whether or not a grant had to be (re)created.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ConsentGrantService } from '../consent-grant.service';
import { ConsentPurpose, HarnessAuditAction } from '@arcaai/domains';

const cls = { get: vi.fn(), set: vi.fn() };
const emitter = { emit: vi.fn() };
const audit = { append: vi.fn() };
const grants = {
  findByTenantPatientPurpose: vi.fn(),
  create: vi.fn(),
};

const activeGrant = (purpose: ConsentPurpose) => ({ id: `g-${purpose}`, purpose, isActive: () => true });

describe('ConsentGrantService.recordEncounterConsent — TASK-1094', () => {
  let service: ConsentGrantService;

  beforeEach(() => {
    vi.clearAllMocks();
    cls.get.mockImplementation((key: string) => (key === 'tenantId' ? 'tenant-1' : key === 'user' ? { id: 'doctor-1' } : undefined));
    audit.append.mockResolvedValue({});
    grants.create.mockImplementation(async (entity: any) => ({
      id: `new-${entity.purpose}`,
      tenantId: 'tenant-1',
      externalPatientId: 'patient-1',
      purpose: entity.purpose,
      grantedAt: new Date('2026-10-23T00:00:00Z'),
      grantedBy: 'doctor-1',
      grantMethod: entity.grantMethod,
      createdAt: new Date('2026-10-23T00:00:00Z'),
      updatedAt: new Date('2026-10-23T00:00:00Z'),
      version: 1,
      isActive: () => true,
    }));
    service = new ConsentGrantService(grants as any, emitter as any, cls as any, audit as any);
  });

  it('writes a CONSENT_GIVEN ledger row bound to the consultation and encounter even when every purpose is already granted', async () => {
    grants.findByTenantPatientPurpose.mockImplementation(async (_t: string, _p: string, purpose: ConsentPurpose) => activeGrant(purpose));

    await service.recordEncounterConsent('patient-1', { consultationId: 'c-2', encounterSeq: 1 });

    expect(grants.create).not.toHaveBeenCalled();
    expect(audit.append).toHaveBeenCalledTimes(1);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        consultationId: 'c-2',
        action: HarnessAuditAction.CONSENT_GIVEN,
        clinicianId: 'doctor-1',
        createdBy: 'doctor-1',
        sensorScores: { encounterSeq: 1 },
      }),
    );
  });

  it('also (re)grants every purpose that has no active grant — the patient-level grant the gates read', async () => {
    grants.findByTenantPatientPurpose.mockResolvedValue(null);

    await service.recordEncounterConsent('patient-1', { consultationId: 'c-2', encounterSeq: 3 });

    expect(grants.create).toHaveBeenCalledTimes(Object.values(ConsentPurpose).length);
    const bound = audit.append.mock.calls.filter((call) => call[0].consultationId === 'c-2');
    expect(bound).toHaveLength(1);
    expect(bound[0][0].sensorScores).toEqual({ encounterSeq: 3 });
  });

  it('fails closed when the ledger row cannot be written', async () => {
    grants.findByTenantPatientPurpose.mockImplementation(async (_t: string, _p: string, purpose: ConsentPurpose) => activeGrant(purpose));
    audit.append.mockRejectedValue(new Error('ledger down'));

    await expect(service.recordEncounterConsent('patient-1', { consultationId: 'c-2', encounterSeq: 1 })).rejects.toThrow('ledger down');
  });
});
