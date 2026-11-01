/**
 * TASK-1104 OD-1 / AC-10 — WHOSE inbox a request reads.
 *
 * | Credential      | `clinicianUserId` absent | named                                        |
 * |-----------------|--------------------------|----------------------------------------------|
 * | JWT             | the caller               | = caller → caller; else 400 CLINICIAN_NOT_ALLOWED |
 * | API key         | its bound user           | = bound user → ok; else 400 CLINICIAN_NOT_ALLOWED  |
 * | Service account | 400 CLINICIAN_REQUIRED   | a member of the working tenant → ok; else 404 |
 *
 * Unlike note attribution, an administrator never reads a colleague's inbox here (admins keep
 * `admin/notifications`).
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ResourceStatusType } from '@arcaai/domains';

import { CLINICIAN_NOT_ALLOWED_CODE, CLINICIAN_REQUIRED_CODE, type ClinicalCaller } from '../../consultation/summary/clinician-attribution';
import { resolveInboxOwner, resolveStreamOwner } from '../inbox-owner';

const TENANT = 'tenant-1';
const jwt: ClinicalCaller = { credentialClass: 'jwt', principalId: 'doctor-1' };
const apiKey: ClinicalCaller = { credentialClass: 'api-key', principalId: 'key-1', boundUserId: 'doctor-1' };
const unboundKey: ClinicalCaller = { credentialClass: 'api-key', principalId: 'key-2', boundUserId: null };
const serviceAccount: ClinicalCaller = { credentialClass: 'service-account', principalId: 'sa-1' };

function membership(member: boolean) {
  return {
    userRoleAssignmentRepository: {
      findFirst: vi.fn(async () => (member ? { id: 'ura', userId: 'doctor-2', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED } : null)),
    },
    userDepartmentRepository: {
      findFirst: vi.fn(async () => (member ? { id: 'ud', userId: 'doctor-2', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED } : null)),
    },
    userRepository: { findFirst: vi.fn(async () => ({ id: 'doctor-2', isServiceAccount: false })) },
  } as never;
}

async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof BadRequestException) return (error.getResponse() as { code?: string }).code;
    throw error;
  }
  return 'resolved';
}

describe('resolveInboxOwner', () => {
  it('JWT: no clinicianUserId → the caller', async () => {
    await expect(resolveInboxOwner({ caller: jwt, tenantId: TENANT, repositories: membership(true) })).resolves.toBe('doctor-1');
  });

  it('JWT: naming itself → the caller', async () => {
    await expect(resolveInboxOwner({ named: 'doctor-1', caller: jwt, tenantId: TENANT, repositories: membership(true) })).resolves.toBe('doctor-1');
  });

  it('JWT: naming a colleague → 400 CLINICIAN_NOT_ALLOWED (a human reads only their own inbox)', async () => {
    expect(await codeOf(resolveInboxOwner({ named: 'doctor-2', caller: jwt, tenantId: TENANT, repositories: membership(true) }))).toBe(
      CLINICIAN_NOT_ALLOWED_CODE,
    );
  });

  it('API key: no clinicianUserId → its bound user; naming the bound user → ok', async () => {
    await expect(resolveInboxOwner({ caller: apiKey, tenantId: TENANT, repositories: membership(true) })).resolves.toBe('doctor-1');
    await expect(resolveInboxOwner({ named: 'doctor-1', caller: apiKey, tenantId: TENANT, repositories: membership(true) })).resolves.toBe(
      'doctor-1',
    );
  });

  it('API key: naming another user → 400 CLINICIAN_NOT_ALLOWED; an unbound key has no inbox', async () => {
    expect(await codeOf(resolveInboxOwner({ named: 'doctor-2', caller: apiKey, tenantId: TENANT, repositories: membership(true) }))).toBe(
      CLINICIAN_NOT_ALLOWED_CODE,
    );
    expect(await codeOf(resolveInboxOwner({ caller: unboundKey, tenantId: TENANT, repositories: membership(true) }))).toBe(
      CLINICIAN_NOT_ALLOWED_CODE,
    );
  });

  it('service account: no clinicianUserId → 400 CLINICIAN_REQUIRED', async () => {
    expect(await codeOf(resolveInboxOwner({ caller: serviceAccount, tenantId: TENANT, repositories: membership(true) }))).toBe(
      CLINICIAN_REQUIRED_CODE,
    );
  });

  it('service account: a named member of the working tenant → that clinician', async () => {
    await expect(resolveInboxOwner({ named: 'doctor-2', caller: serviceAccount, tenantId: TENANT, repositories: membership(true) })).resolves.toBe(
      'doctor-2',
    );
  });

  it('service account: a clinician outside the working tenant → 404, never 403', async () => {
    await expect(resolveInboxOwner({ named: 'outsider', caller: serviceAccount, tenantId: TENANT, repositories: membership(false) })).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('resolveStreamOwner — `GET notifications/stream/:userId` (AC-8)', () => {
  it('a bearer may say `me` or its own id', () => {
    expect(resolveStreamOwner(jwt, 'me')).toBe('doctor-1');
    expect(resolveStreamOwner(jwt, 'doctor-1')).toBe('doctor-1');
  });

  it('an API key may name only its bound user, and not by `me`', () => {
    expect(resolveStreamOwner(apiKey, 'doctor-1')).toBe('doctor-1');
    expect(() => resolveStreamOwner(apiKey, 'me')).toThrow(NotFoundException);
  });

  it('any other id → 404', () => {
    expect(() => resolveStreamOwner(jwt, 'doctor-2')).toThrow(NotFoundException);
    expect(() => resolveStreamOwner(apiKey, 'doctor-2')).toThrow(NotFoundException);
    expect(() => resolveStreamOwner(unboundKey, 'doctor-1')).toThrow(NotFoundException);
  });

  it('a service account has the tenant stream, not a per-user one → 404', () => {
    expect(() => resolveStreamOwner(serviceAccount, 'doctor-1')).toThrow(NotFoundException);
  });
});
