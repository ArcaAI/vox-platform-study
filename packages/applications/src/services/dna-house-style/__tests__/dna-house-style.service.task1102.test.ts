import { describe, expect, it, vi, beforeEach } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DnaHouseStyleEntity, DnaHouseStyleFactory, PipelinePolicyScope, ResourceType, SysEventType } from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';

import { DnaHouseStyleService } from '../dna-house-style.service';

// TASK-1102 T5 — the admin-authored department / tenant house styles (AC-8, AC-13).

const TENANT = 't-1';
const OTHER_TENANT = 't-2';

// The fake Vault: ciphertext is `vault:v3:<base64>`, so encryption is observable and reversible.
const secrets = {
  encrypt: vi.fn(async (plaintext: Buffer) => `vault:v3:${plaintext.toString('base64')}`),
  decrypt: vi.fn(async (ciphertext: string) => Buffer.from(ciphertext.split(':')[2], 'base64')),
};
const plainOf = (ciphertext: unknown): string =>
  Buffer.from(String(Buffer.from(ciphertext as Buffer).toString('utf8')).split(':')[2], 'base64').toString('utf8');

function makeRow(
  overrides: Partial<{
    id: string;
    tenantId: string;
    scope: PipelinePolicyScope;
    departmentId: string | null;
    isActive: boolean;
    version: number;
  }> = {},
) {
  const row = DnaHouseStyleFactory.CreateDnaHouseStyle({
    tenantId: overrides.tenantId ?? TENANT,
    scope: overrides.scope ?? PipelinePolicyScope.DEPARTMENT,
    departmentId: overrides.departmentId === undefined ? 'dept-surg' : overrides.departmentId,
    name: 'Surgery house style',
    isActive: overrides.isActive ?? false,
  });
  // Rehydrate as a persisted row: fixed id + version, no pending changes.
  return new DnaHouseStyleEntity({
    ...(row as unknown as Record<string, unknown>),
    id: overrides.id ?? 'hs-1',
    tenantId: row.tenantId,
    scope: row.scope,
    departmentId: row.departmentId,
    name: row.name,
    isActive: row.isActive,
    version: overrides.version ?? 3,
    encryptedStyleText: Buffer.from(`vault:v3:${Buffer.from('Surgery voice').toString('base64')}`),
    encryptedRedactionRules: null,
  } as never);
}

describe('DnaHouseStyleService (TASK-1102 T5)', () => {
  let repository: {
    findAllForTenant: ReturnType<typeof vi.fn>;
    findByIdOrNull: ReturnType<typeof vi.fn>;
    findActive: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateWithVersion: ReturnType<typeof vi.fn>;
    softDelete: ReturnType<typeof vi.fn>;
  };
  let departmentRepository: { findByIdOrNull: ReturnType<typeof vi.fn> };
  let departmentGuard: {
    assertMayManageDepartment: ReturnType<typeof vi.fn>;
    assertMayManageTenantTier: ReturnType<typeof vi.fn>;
    managedDepartmentIds: ReturnType<typeof vi.fn>;
  };
  let eventEmitter: { emit: ReturnType<typeof vi.fn> };
  let cls: { get: ReturnType<typeof vi.fn> };
  let databaseService: { baseClient: { $transaction: ReturnType<typeof vi.fn> } };
  let service: DnaHouseStyleService;
  const TX = { tx: true };

  beforeEach(() => {
    vi.clearAllMocks();
    repository = {
      findAllForTenant: vi.fn(async () => []),
      findByIdOrNull: vi.fn(async () => null),
      findActive: vi.fn(async () => null),
      create: vi.fn(async (entity: DnaHouseStyleEntity) => entity),
      update: vi.fn(async (_id: string, entity: DnaHouseStyleEntity) => entity),
      updateWithVersion: vi.fn(async (_id: string, entity: DnaHouseStyleEntity) => entity),
      softDelete: vi.fn(async () => undefined),
    };
    departmentRepository = {
      findByIdOrNull: vi.fn(async (id: string) =>
        id === 'dept-surg' ? { id, tenantId: TENANT } : id === 'dept-foreign' ? { id, tenantId: OTHER_TENANT } : null,
      ),
    };
    departmentGuard = {
      assertMayManageDepartment: vi.fn(async () => undefined),
      assertMayManageTenantTier: vi.fn(async () => undefined),
      // null = not department-limited (tenant-wide admin): reads are unchanged.
      managedDepartmentIds: vi.fn(async () => null),
    };
    eventEmitter = { emit: vi.fn() };
    cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'admin-1' } : undefined)) };
    databaseService = { baseClient: { $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback(TX)) } };
    service = new DnaHouseStyleService(
      repository as never,
      departmentRepository as never,
      departmentGuard as never,
      databaseService as never,
      eventEmitter as never,
      cls as never,
      secrets as never,
    );
  });

  const emitted = (type: SysEventType) => eventEmitter.emit.mock.calls.filter(([channel]) => channel === type).map(([, payload]) => payload);

  describe('create', () => {
    it('builds the row through the factory, encrypts both payloads, persists and broadcasts', async () => {
      const factory = vi.spyOn(DnaHouseStyleFactory, 'CreateDnaHouseStyle');

      const result = await service.create({
        scope: PipelinePolicyScope.DEPARTMENT,
        departmentId: 'dept-surg',
        name: 'Surgery house style',
        styleText: 'Short, imperative sentences.',
        redactionRules: { rules: [{ id: 'r1', type: 'remove', match: 'literal', pattern: 'VIP' }] },
      });

      expect(factory).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: TENANT, scope: PipelinePolicyScope.DEPARTMENT, departmentId: 'dept-surg', isActive: false }),
      );
      const persisted = repository.create.mock.calls[0][0] as DnaHouseStyleEntity;
      expect(plainOf(persisted.encryptedStyleText)).toBe('Short, imperative sentences.');
      expect(JSON.parse(plainOf(persisted.encryptedRedactionRules))).toEqual({
        rules: [{ id: 'r1', type: 'remove', match: 'literal', pattern: 'VIP' }],
      });
      expect(persisted.keyVersion).toBe(3);
      expect(emitted(SysEventType.ResourceCreated)).toEqual([
        expect.objectContaining({ resourceType: ResourceType.DnaHouseStyle, resourceId: persisted.id }),
      ]);
      // metadata only — the response never carries the text
      expect(result).not.toHaveProperty('styleText');
      expect(result).toMatchObject({ scope: 'DEPARTMENT', departmentId: 'dept-surg', isActive: false, hasStyleText: true, hasRedactionRules: true });
    });

    it('never puts style text or rules on the sys-event', async () => {
      await service.create({ scope: PipelinePolicyScope.TENANT, name: 'Hospital', styleText: 'SECRET-STYLE', redactionRules: { rules: [] } });

      expect(JSON.stringify(eventEmitter.emit.mock.calls)).not.toContain('SECRET-STYLE');
    });

    it('rejects malformed redaction rules (400)', async () => {
      await expect(service.create({ scope: PipelinePolicyScope.TENANT, name: 'Hospital', redactionRules: { rules: [{ id: 'x' }] } })).rejects.toThrow(
        BadRequestException,
      );
      expect(repository.create).not.toHaveBeenCalled();
    });

    it('a DEPARTMENT scope without departmentId is 400; a TENANT scope with one is 400; DOCTOR is 400', async () => {
      await expect(service.create({ scope: PipelinePolicyScope.DEPARTMENT, name: 'x' })).rejects.toThrow(BadRequestException);
      await expect(service.create({ scope: PipelinePolicyScope.TENANT, departmentId: 'dept-surg', name: 'x' })).rejects.toThrow(BadRequestException);
      await expect(service.create({ scope: PipelinePolicyScope.DOCTOR, name: 'x' })).rejects.toThrow(BadRequestException);
    });

    it("another tenant's department is 404, before the department-admin guard", async () => {
      await expect(service.create({ scope: PipelinePolicyScope.DEPARTMENT, departmentId: 'dept-foreign', name: 'x' })).rejects.toThrow(
        NotFoundException,
      );
      expect(departmentGuard.assertMayManageDepartment).not.toHaveBeenCalled();
    });

    it('a department admin outside the department is 403 (guard runs after the lookup)', async () => {
      departmentGuard.assertMayManageDepartment.mockRejectedValue(new ForbiddenException({ code: 'DEPARTMENT_ADMIN_SCOPE' }));

      await expect(service.create({ scope: PipelinePolicyScope.DEPARTMENT, departmentId: 'dept-surg', name: 'x' })).rejects.toThrow(
        ForbiddenException,
      );
      expect(departmentRepository.findByIdOrNull).toHaveBeenCalledWith('dept-surg');
      expect(departmentGuard.assertMayManageDepartment).toHaveBeenCalledWith(TENANT, 'dept-surg');
      expect(repository.create).not.toHaveBeenCalled();
    });
  });

  describe('reads', () => {
    it('list returns metadata only', async () => {
      repository.findAllForTenant.mockResolvedValue([makeRow()]);

      const rows = await service.list();

      expect(repository.findAllForTenant).toHaveBeenCalledWith(TENANT);
      expect(rows).toHaveLength(1);
      expect(rows[0]).not.toHaveProperty('styleText');
      expect(rows[0]).toMatchObject({ id: 'hs-1', version: 3, hasStyleText: true, hasRedactionRules: false });
    });

    it('get without include returns no text', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow());

      const row = await service.getById('hs-1');

      expect(row).not.toHaveProperty('styleText');
      expect(secrets.decrypt).not.toHaveBeenCalled();
    });

    it('get with include=content decrypts, after the department guard', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow());

      const row = await service.getById('hs-1', { includeContent: true });

      expect(departmentGuard.assertMayManageDepartment).toHaveBeenCalledWith(TENANT, 'dept-surg');
      expect(row).toMatchObject({ styleText: 'Surgery voice', redactionRules: null });
    });

    it("another tenant's id is 404", async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ tenantId: OTHER_TENANT }));

      await expect(service.getById('hs-1')).rejects.toThrow(NotFoundException);
      await expect(service.getById('hs-missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('update (If-Match)', () => {
    it('re-encrypts changed text and writes through the CAS with the If-Match version', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow());

      await service.update('hs-1', { styleText: 'New voice' }, 3);

      const [id, entity, expected] = repository.updateWithVersion.mock.calls[0];
      expect(id).toBe('hs-1');
      expect(expected).toBe(3);
      expect(plainOf((entity as DnaHouseStyleEntity).encryptedStyleText)).toBe('New voice');
      expect(emitted(SysEventType.ResourceUpdated)).toEqual([expect.objectContaining({ resourceId: 'hs-1' })]);
    });

    it('a stale If-Match is 412 before anything is written', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ version: 4 }));

      await expect(service.update('hs-1', { name: 'Renamed' }, 3)).rejects.toThrow(OptimisticConcurrencyException);
      expect(repository.updateWithVersion).not.toHaveBeenCalled();
    });

    it('cross-tenant is 404; department admin outside it is 403 after the lookup', async () => {
      repository.findByIdOrNull.mockResolvedValueOnce(makeRow({ tenantId: OTHER_TENANT }));
      await expect(service.update('hs-1', { name: 'x' }, 3)).rejects.toThrow(NotFoundException);
      expect(departmentGuard.assertMayManageDepartment).not.toHaveBeenCalled();

      repository.findByIdOrNull.mockResolvedValueOnce(makeRow());
      departmentGuard.assertMayManageDepartment.mockRejectedValueOnce(new ForbiddenException());
      await expect(service.update('hs-1', { name: 'x' }, 3)).rejects.toThrow(ForbiddenException);
      expect(repository.updateWithVersion).not.toHaveBeenCalled();
    });

    it('a TENANT row does not consult the department guard', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ scope: PipelinePolicyScope.TENANT, departmentId: null }));

      await service.update('hs-1', { name: 'Hospital' }, 3);

      expect(departmentGuard.assertMayManageDepartment).not.toHaveBeenCalled();
    });
  });

  describe('remove (soft, If-Match)', () => {
    it('soft-deletes and broadcasts', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow());

      await service.remove('hs-1', 3);

      expect(repository.softDelete).toHaveBeenCalledWith('hs-1', 'admin-1');
      expect(emitted(SysEventType.ResourceDeleted)).toEqual([expect.objectContaining({ resourceId: 'hs-1' })]);
    });

    it('a stale If-Match is 412', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ version: 9 }));

      await expect(service.remove('hs-1', 3)).rejects.toThrow(OptimisticConcurrencyException);
      expect(repository.softDelete).not.toHaveBeenCalled();
    });
  });

  describe('activate (one active per owner)', () => {
    it("deactivates the owner's previous active row and activates this one in ONE transaction", async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-new' }));
      repository.findActive.mockResolvedValue(makeRow({ id: 'hs-old', isActive: true, version: 7 }));

      await service.activate('hs-new', 3);

      expect(repository.findActive).toHaveBeenCalledWith(TENANT, PipelinePolicyScope.DEPARTMENT, 'dept-surg');
      expect(databaseService.baseClient.$transaction).toHaveBeenCalledTimes(1);
      // W4 A6 — the demote is version-checked too (a concurrent activate loses the CAS, not the index).
      const [oldId, oldEntity, oldExpected, oldTx] = repository.updateWithVersion.mock.calls[0];
      expect([oldId, (oldEntity as DnaHouseStyleEntity).isActive, oldExpected, oldTx]).toEqual(['hs-old', false, 7, TX]);
      const [newId, newEntity, expected, newTx] = repository.updateWithVersion.mock.calls[1];
      expect([newId, (newEntity as DnaHouseStyleEntity).isActive, expected, newTx]).toEqual(['hs-new', true, 3, TX]);
      // demote BEFORE promote, or the partial unique index refuses the promotion
      expect(repository.update).not.toHaveBeenCalled();
      expect(emitted(SysEventType.ResourceUpdated)).toEqual([
        expect.objectContaining({
          resourceId: 'hs-new',
          data: expect.objectContaining({ kind: 'dna-house-style-activated', deactivatedId: 'hs-old' }),
        }),
      ]);
    });

    it('no previous active row ⇒ only the promotion', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-new' }));

      await service.activate('hs-new', 3);

      expect(repository.update).not.toHaveBeenCalled();
      expect(repository.updateWithVersion).toHaveBeenCalledTimes(1);
    });

    it('already active ⇒ idempotent (the If-Match is still checked)', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-new', isActive: true }));

      await service.activate('hs-new', 3);
      expect(repository.updateWithVersion).not.toHaveBeenCalled();

      await expect(service.activate('hs-new', 2)).rejects.toThrow(OptimisticConcurrencyException);
    });

    it('department admin outside the department is 403, after the lookup', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-new' }));
      departmentGuard.assertMayManageDepartment.mockRejectedValue(new ForbiddenException());

      await expect(service.activate('hs-new', 3)).rejects.toThrow(ForbiddenException);
      expect(databaseService.baseClient.$transaction).not.toHaveBeenCalled();
    });
  });
  describe('W4 A6 — concurrent activate is a 409, never a 23505', () => {
    it('the previous row moved under us (its CAS fails) ⇒ 409 Conflict', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-new' }));
      repository.findActive.mockResolvedValue(makeRow({ id: 'hs-old', isActive: true, version: 7 }));
      repository.updateWithVersion.mockImplementationOnce(async () => {
        throw new OptimisticConcurrencyException('dnaHouseStyle', 'hs-old', { expectedVersion: 7, currentVersion: 8 } as never);
      });

      await expect(service.activate('hs-new', 3)).rejects.toThrow(ConflictException);
    });

    it('a unique violation from the one-active index (P2002) ⇒ 409 Conflict', async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-new' }));
      repository.updateWithVersion.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));

      await expect(service.activate('hs-new', 3)).rejects.toThrow(ConflictException);
      expect(emitted(SysEventType.ResourceUpdated)).toEqual([]);
    });

    it("this row's own stale version is still the caller's 412", async () => {
      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-new' }));
      repository.updateWithVersion.mockImplementationOnce(async () => {
        throw new OptimisticConcurrencyException('dnaHouseStyle', 'hs-new', { expectedVersion: 3, currentVersion: 4 } as never);
      });

      await expect(service.activate('hs-new', 3)).rejects.toThrow(OptimisticConcurrencyException);
    });
  });

  describe('W4 A7 — a department admin reads only their departments', () => {
    const rows = () => [
      makeRow({ id: 'hs-surg', departmentId: 'dept-surg' }),
      makeRow({ id: 'hs-derm', departmentId: 'dept-derm' }),
      makeRow({ id: 'hs-tenant', scope: PipelinePolicyScope.TENANT, departmentId: null }),
    ];

    it('tenant-wide caller (null) ⇒ the list is unchanged', async () => {
      repository.findAllForTenant.mockResolvedValue(rows());

      const listed = await service.list();

      expect(departmentGuard.managedDepartmentIds).toHaveBeenCalledWith(TENANT);
      expect(listed.map((row) => row.id)).toEqual(['hs-surg', 'hs-derm', 'hs-tenant']);
    });

    it('department-limited caller ⇒ only DEPARTMENT rows of their departments', async () => {
      repository.findAllForTenant.mockResolvedValue(rows());
      departmentGuard.managedDepartmentIds.mockResolvedValue(['dept-surg']);

      const listed = await service.list();

      expect(listed.map((row) => row.id)).toEqual(['hs-surg']);
    });

    it('by id outside their departments ⇒ 403 DEPARTMENT_ADMIN_SCOPE, after the lookup', async () => {
      departmentGuard.managedDepartmentIds.mockResolvedValue(['dept-surg']);

      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-derm', departmentId: 'dept-derm' }));
      await expect(service.getById('hs-derm')).rejects.toMatchObject({ response: expect.objectContaining({ code: 'DEPARTMENT_ADMIN_SCOPE' }) });

      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-tenant', scope: PipelinePolicyScope.TENANT, departmentId: null }));
      await expect(service.getById('hs-tenant')).rejects.toThrow(ForbiddenException);

      // existence first: another tenant's id is still 404
      repository.findByIdOrNull.mockResolvedValue(makeRow({ tenantId: OTHER_TENANT }));
      await expect(service.getById('hs-1')).rejects.toThrow(NotFoundException);
    });

    it('include=content follows the same rule: outside ⇒ 403 and nothing decrypted; inside ⇒ the content', async () => {
      departmentGuard.managedDepartmentIds.mockResolvedValue(['dept-surg']);

      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-derm', departmentId: 'dept-derm' }));
      await expect(service.getById('hs-derm', { includeContent: true })).rejects.toThrow(ForbiddenException);
      expect(secrets.decrypt).not.toHaveBeenCalled();

      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-surg', departmentId: 'dept-surg' }));
      await expect(service.getById('hs-surg', { includeContent: true })).resolves.toMatchObject({ styleText: 'Surgery voice' });
    });

    it('inside their departments ⇒ the metadata', async () => {
      departmentGuard.managedDepartmentIds.mockResolvedValue(['dept-surg']);
      repository.findByIdOrNull.mockResolvedValue(makeRow({ id: 'hs-surg', departmentId: 'dept-surg' }));

      await expect(service.getById('hs-surg')).resolves.toMatchObject({ id: 'hs-surg' });
    });
  });
});
