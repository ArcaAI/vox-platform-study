/**
 * TASK-1102 — DocumentTemplateAssignment / DnaHouseStyle mappers: round-trip, and `_version`
 * (the OCC counter) is stripped from both write paths.
 */
import { describe, it, expect } from 'vitest';
import 'reflect-metadata';
import { DocumentTemplateAssignmentEntityMapper } from '../DocumentTemplateAssignmentEntityMapper';
import { DnaHouseStyleEntityMapper } from '../DnaHouseStyleEntityMapper';
import { DocumentTemplateAssignmentFactory } from '../../../../factories/generated/core/DocumentTemplateAssignmentFactory';
import { DnaHouseStyleFactory } from '../../../../factories/generated/core/DnaHouseStyleFactory';
import { DocumentTemplateAssignment } from '../../../../models/generated/core/DocumentTemplateAssignmentModel';
import { DnaHouseStyle } from '../../../../models/generated/core/DnaHouseStyleModel';
import { PipelinePolicyScope } from '../../../../enums/generated/PipelinePolicyScope';
import { ResourceStatusType } from '../../../../enums/generated/ResourceStatusType';

const base = { metaData: null, createdBy: null, updatedBy: null, createdAt: new Date(), updatedAt: new Date(), resourceStatus: ResourceStatusType.ENABLED, resourceStatusUpdatedAt: null, resourceStatusUpdatedBy: null };

describe('DocumentTemplateAssignmentEntityMapper', () => {
  const mapper = new DocumentTemplateAssignmentEntityMapper();
  const row = () =>
    new DocumentTemplateAssignment({
      ...base,
      id: 'dta-1',
      tenantId: 't-1',
      version: 4,
      scope: PipelinePolicyScope.DOCTOR,
      scopeId: 'doc-1',
      departmentId: 'dept-1',
      visitTypeKey: 'revisit',
      documentTemplateSlug: 'soap-revisit',
    } as never);

  it('round-trips model -> entity -> model', () => {
    const entity = mapper.toDomainEntity(row());
    expect(entity).toMatchObject({ scope: 'DOCTOR', scopeId: 'doc-1', departmentId: 'dept-1', visitTypeKey: 'revisit', documentTemplateSlug: 'soap-revisit' });
    const back = mapper.toPersistence(entity);
    expect(back).toMatchObject({ scope: 'DOCTOR', scopeId: 'doc-1', departmentId: 'dept-1', visitTypeKey: 'revisit', documentTemplateSlug: 'soap-revisit' });
  });

  it('never writes _version from toPersistence or toPersistenceChanges', () => {
    const entity = mapper.toDomainEntity(row());
    expect('version' in mapper.toPersistence(entity)).toBe(false);
    entity.documentTemplateSlug = 'other';
    const changes = mapper.toPersistenceChanges(entity);
    expect('version' in changes).toBe(false);
    expect(changes.documentTemplateSlug).toBe('other');
  });

  it('factory defaults visitTypeKey to the empty (any) key and departmentId to null', () => {
    const e = DocumentTemplateAssignmentFactory.CreateDocumentTemplateAssignment({ tenantId: 't-1', scope: PipelinePolicyScope.TENANT, documentTemplateSlug: 's' });
    expect(e.visitTypeKey).toBe('');
    expect(e.departmentId).toBeNull();
    expect(e.scopeId).toBeNull();
  });

  it('entity rejects a TENANT row with a scopeId and a DEPARTMENT/DOCTOR row without one', () => {
    expect(() => DocumentTemplateAssignmentFactory.CreateDocumentTemplateAssignment({ tenantId: 't', scope: PipelinePolicyScope.TENANT, scopeId: 'x', documentTemplateSlug: 's' }).validate()).toThrow();
    expect(() => DocumentTemplateAssignmentFactory.CreateDocumentTemplateAssignment({ tenantId: 't', scope: PipelinePolicyScope.DEPARTMENT, documentTemplateSlug: 's' }).validate()).toThrow();
  });
});

describe('DnaHouseStyleEntityMapper', () => {
  const mapper = new DnaHouseStyleEntityMapper();
  const row = () =>
    new DnaHouseStyle({
      ...base,
      id: 'dhs-1',
      tenantId: 't-1',
      version: 2,
      scope: PipelinePolicyScope.DEPARTMENT,
      departmentId: 'dept-1',
      name: 'Surgery house style',
      encryptedStyleText: Buffer.from('cipher-style'),
      encryptedRedactionRules: Buffer.from('cipher-rules'),
      keyVersion: 3,
      isActive: true,
    } as never);

  it('round-trips, keeping the ciphertext Buffers intact', () => {
    const entity = mapper.toDomainEntity(row());
    expect(entity).toMatchObject({ scope: 'DEPARTMENT', departmentId: 'dept-1', name: 'Surgery house style', isActive: true, keyVersion: 3 });
    const back = mapper.toPersistence(entity);
    expect(Buffer.isBuffer(back.encryptedStyleText)).toBe(true);
    expect(back.encryptedStyleText?.toString()).toBe('cipher-style');
    expect(back.encryptedRedactionRules?.toString()).toBe('cipher-rules');
  });

  it('never writes _version', () => {
    const entity = mapper.toDomainEntity(row());
    expect('version' in mapper.toPersistence(entity)).toBe(false);
    entity.name = 'renamed';
    const changes = mapper.toPersistenceChanges(entity);
    expect('version' in changes).toBe(false);
    expect(changes.name).toBe('renamed');
  });

  it('factory defaults isActive to false; entity rejects DOCTOR scope', () => {
    const e = DnaHouseStyleFactory.CreateDnaHouseStyle({ tenantId: 't', scope: PipelinePolicyScope.TENANT, name: 'n' });
    expect(e.isActive).toBe(false);
    expect(() => DnaHouseStyleFactory.CreateDnaHouseStyle({ tenantId: 't', scope: PipelinePolicyScope.DOCTOR, name: 'n' }).validate()).toThrow();
  });
});
