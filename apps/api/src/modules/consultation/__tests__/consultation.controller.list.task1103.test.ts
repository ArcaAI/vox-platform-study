/**
 * TASK-1103 lane W1-API — consultation list, patient history and note versions for MACHINE callers
 * acting for a named clinician (T1, T2).
 *
 * The OD-1 (a) / OD-2 (a) rules themselves — who may name which clinician, the 400 codes, the 404 for
 * a clinician outside the tenant, the relationship gate — live in the service (`resolveListClinician`,
 * `ConsultationService.listConsultations` / `getPatientHistoryPaginated`) and are proven by the
 * services lane (T3/T4). What the CONTROLLER owes them, and what this file pins:
 *
 *  1. the CREDENTIAL CLASS of the request reaches the service (`callerOf(req)`): a service account,
 *     an API key with its bound user, or a human — never inferred from CLS `user` alone, where an
 *     API key looks like a human;
 *  2. the query reaches the service as the validated class DTO, untouched (no re-parsing that would
 *     drop the new filters, F-2);
 *  3. the tenant sharing gate (F-4) is resolved here, through the cascade, and passed in;
 *  4. no handler on these routes reads `getDoctorId()` for a machine (that is a 401 for a service
 *     account) — patient history in particular no longer runs the controller-side relationship gate;
 *  5. every version read names the consultation of the route, so the service can 404 an item of
 *     another consultation (F-3);
 *  6. the new EMR-sync write checks WRITE access on the consultation first, then delegates with the
 *     caller;
 *  7. (T2) the decorator metadata: every AC-1 route declares its `svc:*` read scope; the write route
 *     declares `svc:consultation:report:write` and the API-key twin `consultation:report:write`.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ForbiddenException } from '@nestjs/common';
import { API_KEY_REQUIRED_SCOPES, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { ConsultationController } from '../consultation.controller';

const TENANT = '10000000-0000-0000-0000-000000000001';
const DOCTOR = '70000000-0000-0000-0000-000000000040';
const NAMED = '70000000-0000-0000-0000-000000000010';
const SVC_ACCOUNT_ID = 'e0000000-0000-0000-0000-000000000001';
const API_KEY_ID = '70000000-0000-0000-0000-00000000a001';
const CONSULT = '90000000-0000-0000-0001-000000000001';
const ITEM = '90000000-0000-0000-0002-000000000001';
const PATIENT = 'MRN-0001';

type Principal = { user?: { id: string }; serviceAccount?: { id: string } };

/* eslint-disable @typescript-eslint/no-explicit-any */
function build(principal: Principal, opts: { sharingEnabled?: boolean } = {}) {
  const page = { data: [], count: 0, page: 1, limit: 10 };
  const consultationService = {
    listConsultations: vi.fn(async () => page),
    getPatientHistoryPaginated: vi.fn(async () => page),
    doctorHasPatientRelationship: vi.fn(async () => true),
  };
  const contextService = {
    getVersionHistory: vi.fn(async () => []),
    getVersion: vi.fn(async () => null),
    diffVersions: vi.fn(async () => ({})),
  };
  const externalSyncService = {
    setExternalSync: vi.fn(async () => ({
      target: 'behive',
      status: 'COMMITTED',
      syncedAt: '2026-10-26T09:12:00.000Z',
      externalRef: null,
      versionNumber: 3,
    })),
  };
  const tenantSettings = { resolve: vi.fn(() => ({ value: opts.sharingEnabled ?? true })) };
  const values: Record<string, unknown> = { tenantId: TENANT, ...principal };
  const controller = Object.create(ConsultationController.prototype) as ConsultationController;
  const verifyConsultationAccess = vi.fn(async () => ({ id: CONSULT, doctorId: DOCTOR, patientId: PATIENT }));
  const verifyConsultationOwnership = vi.fn(async () => ({ id: CONSULT, doctorId: DOCTOR, patientId: PATIENT }));
  Object.assign(controller, {
    consultationService,
    contextService,
    externalSyncService,
    tenantSettings,
    cls: { get: vi.fn((key: string) => values[key]) },
    logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn(), debug: vi.fn() },
    verifyConsultationAccess,
    verifyConsultationOwnership,
  });
  return {
    controller,
    consultationService,
    contextService,
    externalSyncService,
    tenantSettings,
    verifyConsultationAccess,
    verifyConsultationOwnership,
  };
}

const SA_REQ = { serviceAccount: { id: SVC_ACCOUNT_ID } } as any;
const KEY_REQ = { apiKey: { id: API_KEY_ID, userId: DOCTOR }, user: { id: DOCTOR } } as any;
const JWT_REQ = { user: { id: DOCTOR } } as any;

describe('GET consultations — the caller and the query reach the service (T1)', () => {
  it('a service account is forwarded as a service-account caller, with its named clinician in the query', async () => {
    const { controller, consultationService } = build({ serviceAccount: { id: SVC_ACCOUNT_ID } });
    const query = { clinicianUserId: NAMED, patientId: PATIENT, status: ['STOPPED'], visitType: 'revisit', page: 2, limit: 25 } as any;

    await controller.list(query, SA_REQ);

    expect(consultationService.listConsultations).toHaveBeenCalledWith(query, {
      caller: { credentialClass: 'service-account', principalId: SVC_ACCOUNT_ID },
      sharingEnabled: true,
    });
  });

  it('an API key is forwarded as an API-key caller carrying its BOUND user (never classified as a human)', async () => {
    const { controller, consultationService } = build({ user: { id: DOCTOR } });

    await controller.list({} as any, KEY_REQ);

    expect(consultationService.listConsultations).toHaveBeenCalledWith(
      {},
      { caller: { credentialClass: 'api-key', principalId: API_KEY_ID, boundUserId: DOCTOR }, sharingEnabled: true },
    );
  });

  it('a human JWT is forwarded as a jwt caller', async () => {
    const { controller, consultationService } = build({ user: { id: DOCTOR } });

    await controller.list({} as any, JWT_REQ);

    expect(consultationService.listConsultations).toHaveBeenCalledWith(
      {},
      { caller: { credentialClass: 'jwt', principalId: DOCTOR }, sharingEnabled: true },
    );
  });

  it('the tenant sharing gate is resolved through the cascade and passed in (F-4)', async () => {
    const { controller, consultationService, tenantSettings } = build({ user: { id: DOCTOR } }, { sharingEnabled: false });

    await controller.list({} as any, JWT_REQ);

    expect(tenantSettings.resolve).toHaveBeenCalledWith('enable-consultation-sharing', TENANT);
    expect(consultationService.listConsultations).toHaveBeenCalledWith({}, expect.objectContaining({ sharingEnabled: false }));
  });

  it('a service account never reaches getDoctorId (which would be a 401 for a machine)', async () => {
    const { controller } = build({ serviceAccount: { id: SVC_ACCOUNT_ID } });

    await expect(controller.list({ clinicianUserId: NAMED } as any, SA_REQ)).resolves.toEqual(expect.objectContaining({ count: 0 }));
  });
});

describe('GET consultations/patient/:patientId/history — the gate is the named clinician`s, in the service (T1, OD-2)', () => {
  it('a service account is forwarded with its caller and query; the controller runs no relationship check of its own', async () => {
    const { controller, consultationService } = build({ serviceAccount: { id: SVC_ACCOUNT_ID } });
    const query = { clinicianUserId: NAMED, from: '2026-01-01', to: '2026-10-26' } as any;

    await controller.getPatientHistory(PATIENT, query, SA_REQ);

    expect(consultationService.getPatientHistoryPaginated).toHaveBeenCalledWith(PATIENT, query, {
      caller: { credentialClass: 'service-account', principalId: SVC_ACCOUNT_ID },
    });
    expect(consultationService.doctorHasPatientRelationship).not.toHaveBeenCalled();
  });

  it('a human is forwarded as a jwt caller', async () => {
    const { controller, consultationService } = build({ user: { id: DOCTOR } });

    await controller.getPatientHistory(PATIENT, {} as any, JWT_REQ);

    expect(consultationService.getPatientHistoryPaginated).toHaveBeenCalledWith(
      PATIENT,
      {},
      { caller: { credentialClass: 'jwt', principalId: DOCTOR } },
    );
  });

  it('the service`s refusal (no relationship) propagates unchanged', async () => {
    const { controller, consultationService } = build({ user: { id: DOCTOR } });
    consultationService.getPatientHistoryPaginated.mockRejectedValueOnce(new ForbiddenException('You do not have access to this patient'));

    await expect(controller.getPatientHistory(PATIENT, {} as any, JWT_REQ)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('version reads are bound to the consultation of the route (F-3)', () => {
  it('summary versions name the consultation', async () => {
    const { controller, contextService, verifyConsultationAccess } = build({ serviceAccount: { id: SVC_ACCOUNT_ID } });

    await controller.getSummaryVersions(CONSULT, ITEM);

    expect(verifyConsultationAccess).toHaveBeenCalledWith(CONSULT);
    expect(contextService.getVersionHistory).toHaveBeenCalledWith(ITEM, CONSULT);
  });

  it('context versions name the consultation', async () => {
    const { controller, contextService } = build({ serviceAccount: { id: SVC_ACCOUNT_ID } });

    await controller.getContextVersions(CONSULT, ITEM);

    expect(contextService.getVersionHistory).toHaveBeenCalledWith(ITEM, CONSULT);
  });

  it('one context version names the consultation', async () => {
    const { controller, contextService } = build({ serviceAccount: { id: SVC_ACCOUNT_ID } });

    await controller.getContextVersion(CONSULT, ITEM, '3');

    expect(contextService.getVersion).toHaveBeenCalledWith(ITEM, 3, CONSULT);
  });

  it('the summary diff names the consultation', async () => {
    const { controller, contextService } = build({ serviceAccount: { id: SVC_ACCOUNT_ID } });

    await controller.diffSummaryVersions(CONSULT, ITEM, '1', '2');

    expect(contextService.diffVersions).toHaveBeenCalledWith(ITEM, 1, 2, CONSULT);
  });

  it('a read the access check refuses never reaches the version store', async () => {
    const { controller, contextService, verifyConsultationAccess } = build({ user: { id: DOCTOR } });
    verifyConsultationAccess.mockRejectedValueOnce(new ForbiddenException());

    await expect(controller.getSummaryVersions(CONSULT, ITEM)).rejects.toBeInstanceOf(ForbiddenException);
    expect(contextService.getVersionHistory).not.toHaveBeenCalled();
  });
});

describe('PUT consultations/:id/summary/:contextItemId/versions/:versionNumber/external-sync (AC-6)', () => {
  const body = { target: 'behive', status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z', externalRef: 'CN-778812' } as any;

  it('checks WRITE access on the consultation, then records the status with the caller', async () => {
    const { controller, externalSyncService, verifyConsultationOwnership } = build({ serviceAccount: { id: SVC_ACCOUNT_ID } });

    const response = await controller.setExternalSync(CONSULT, ITEM, 3, body, SA_REQ);

    expect(verifyConsultationOwnership).toHaveBeenCalledWith(CONSULT);
    expect(externalSyncService.setExternalSync).toHaveBeenCalledWith(CONSULT, ITEM, 3, body, {
      caller: { credentialClass: 'service-account', principalId: SVC_ACCOUNT_ID },
    });
    expect(response.versionNumber).toBe(3);
  });

  it('a caller without write access records nothing', async () => {
    const { controller, externalSyncService, verifyConsultationOwnership } = build({ user: { id: DOCTOR } });
    verifyConsultationOwnership.mockRejectedValueOnce(new ForbiddenException('Only the assigned doctor can modify this consultation'));

    await expect(controller.setExternalSync(CONSULT, ITEM, 3, body, JWT_REQ)).rejects.toBeInstanceOf(ForbiddenException);
    expect(externalSyncService.setExternalSync).not.toHaveBeenCalled();
  });

  it('is a PUT on the documented path', () => {
    const handler = ConsultationController.prototype.setExternalSync;
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.PUT);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/summary/:contextItemId/versions/:versionNumber/external-sync');
  });
});

describe('service-account scopes on the AC-1 routes (T2)', () => {
  const svcScopesOf = (method: keyof ConsultationController) =>
    Reflect.getMetadata(SERVICE_ACCOUNT_REQUIRED_SCOPES, (ConsultationController.prototype as any)[method]);
  const keyScopesOf = (method: keyof ConsultationController) =>
    Reflect.getMetadata(API_KEY_REQUIRED_SCOPES, (ConsultationController.prototype as any)[method]);

  it.each([
    ['list', 'svc:consultation:session:read'],
    ['getPatientHistory', 'svc:consultation:session:read'],
    ['getContextVersions', 'svc:consultation:session:read'],
    ['getContextVersion', 'svc:consultation:session:read'],
    ['getSummaryVersions', 'svc:consultation:report:read'],
    ['diffSummaryVersions', 'svc:consultation:report:read'],
    ['getSummaryTags', 'svc:consultation:report:read'],
  ] as const)('%s declares %s', (method, scope) => {
    expect(svcScopesOf(method)).toEqual([scope]);
  });

  it('the read routes keep the API-key scope they had (the class default), so no issued key loses reach', () => {
    for (const method of [
      'list',
      'getPatientHistory',
      'getContextVersions',
      'getContextVersion',
      'getSummaryVersions',
      'diffSummaryVersions',
      'getSummaryTags',
    ] as const) {
      expect(keyScopesOf(method)).toBeUndefined();
    }
    expect(Reflect.getMetadata(API_KEY_REQUIRED_SCOPES, ConsultationController)).toEqual(['consultation:session:write']);
  });

  it('the EMR-sync write declares the report-write scope for both machine classes', () => {
    expect(svcScopesOf('setExternalSync')).toEqual(['svc:consultation:report:write']);
    expect(keyScopesOf('setExternalSync')).toEqual(['consultation:report:write']);
  });
});
