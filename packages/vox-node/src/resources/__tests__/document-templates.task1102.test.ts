/**
 * TASK-1102 W3 — `hope.documentTemplates`: the tenant picker and a clinician's own bindings.
 * Pins method, path, query, body and If-Match, the service-account `clinicianUserId` rule, and
 * that no `X-Tenant-Id` travels with a service-account token.
 */

import { describe, expect, it, vi } from 'vitest';

import { HopeClient } from '../../client';
import { ClinicianRequiredError, NotFoundError, PreconditionRequiredError, VersionConflictError } from '../../core/errors';
import { Transport } from '../../core/transport';
import { DocumentTemplatesResource } from '../document-templates';

const BASE = 'http://localhost:8868';
const CLINICIAN = '0199aaaa-0000-7000-8000-000000000001';
const DEPARTMENT = '0199aaaa-0000-7000-8000-000000000002';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ROW = {
  id: 'a1',
  clinicianUserId: CLINICIAN,
  departmentId: null,
  visitTypeKey: 'new-visit',
  documentTemplateSlug: 'surg_soap_new_visit',
  version: 4,
  createdAt: 't',
  updatedAt: 't',
};

function apiKeyResource(impl: typeof fetch) {
  const fetchImpl = vi.fn<typeof fetch>(impl);
  const transport = new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, maxRetries: 0 });
  return { resource: new DocumentTemplatesResource(transport, false), fetchImpl };
}

function serviceAccountResource(impl: typeof fetch) {
  const fetchImpl = vi.fn<typeof fetch>(impl);
  const transport = new Transport({ baseUrl: BASE, getServiceAccountToken: () => 'sa-token', fetch: fetchImpl, maxRetries: 0 });
  return { resource: new DocumentTemplatesResource(transport, true), fetchImpl };
}

const urlOf = (fetchImpl: ReturnType<typeof vi.fn>, n = 0): string => String(fetchImpl.mock.calls[n]?.[0]);
const initOf = (fetchImpl: ReturnType<typeof vi.fn>, n = 0): RequestInit => (fetchImpl.mock.calls[n]?.[1] ?? {}) as RequestInit;

describe('hope.documentTemplates.listSelectable', () => {
  it('GETs tenants/me/document-templates and returns the allowed set', async () => {
    const list = {
      data: [{ slug: 'soap', name: 'SOAP', tier: 'default', visitTypeKeys: [], isTenantDefault: false }],
      departmentId: null,
      overrideSlug: null,
    };
    const { resource, fetchImpl } = apiKeyResource(async () => json(200, list));
    await expect(resource.listSelectable()).resolves.toEqual(list);
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/tenants/me/document-templates`);
    expect(initOf(fetchImpl).method ?? 'GET').toBe('GET');
  });
});

describe('hope.documentTemplates.preferences (api key / user)', () => {
  it('list: GET users/me/document-template-assignments with departmentId', async () => {
    const { resource, fetchImpl } = apiKeyResource(async () => json(200, [ROW]));
    await resource.preferences.list({ departmentId: DEPARTMENT });
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/users/me/document-template-assignments?departmentId=${DEPARTMENT}`);
  });

  it('get: spells the any-visit-type binding as `any`', async () => {
    const { resource, fetchImpl } = apiKeyResource(async () => json(200, ROW));
    await resource.preferences.get({ visitTypeKey: '' });
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/users/me/document-template-assignments/any`);
    await resource.preferences.get({ visitTypeKey: 'revisit', departmentId: DEPARTMENT });
    expect(urlOf(fetchImpl, 1)).toBe(`${BASE}/api/v1/users/me/document-template-assignments/revisit?departmentId=${DEPARTMENT}`);
  });

  it('set: updates an existing binding with If-Match from its current version', async () => {
    const calls: Array<{ method: string; url: string }> = [];
    const { resource, fetchImpl } = apiKeyResource(async (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input) });
      return json(200, init?.method === 'PUT' ? { ...ROW, version: 5, documentTemplateSlug: 'x_template' } : ROW);
    });
    const saved = await resource.preferences.set({ visitTypeKey: 'new-visit', documentTemplateSlug: 'x_template' });
    expect(saved.version).toBe(5);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
    const put = initOf(fetchImpl, 1);
    expect(new Headers(put.headers).get('if-match')).toBe('"4"');
    expect(JSON.parse(put.body as string)).toEqual({ documentTemplateSlug: 'x_template' });
  });

  it('set: creates with If-Match "0" when no binding exists', async () => {
    const { resource, fetchImpl } = apiKeyResource(async (_input, init) =>
      init?.method === 'PUT' ? json(200, ROW) : json(404, { message: 'No such binding', code: 'NOT_FOUND' }),
    );
    await resource.preferences.set({ visitTypeKey: 'new-visit', documentTemplateSlug: 'surg_soap_new_visit' });
    expect(new Headers(initOf(fetchImpl, 1).headers).get('if-match')).toBe('"0"');
  });

  it('set: an explicit ifMatch skips the read', async () => {
    const { resource, fetchImpl } = apiKeyResource(async () => json(200, ROW));
    await resource.preferences.set({ visitTypeKey: 'new-visit', documentTemplateSlug: 'surg_soap_new_visit', ifMatch: 7 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(initOf(fetchImpl).method).toBe('PUT');
    expect(new Headers(initOf(fetchImpl).headers).get('if-match')).toBe('"7"');
  });

  it('set: a stale version surfaces as VersionConflictError (412)', async () => {
    const { resource } = apiKeyResource(async () =>
      json(412, { message: 'stale', code: 'PERSISTENCE.CONCURRENCY_CONFLICT', metadata: { currentVersion: 9 } }),
    );
    await expect(
      resource.preferences.set({ visitTypeKey: 'new-visit', documentTemplateSlug: 'surg_soap_new_visit', ifMatch: 1 }),
    ).rejects.toBeInstanceOf(VersionConflictError);
  });

  it('clear: DELETEs with If-Match from the current version, and 428 is typed', async () => {
    const { resource, fetchImpl } = apiKeyResource(async (_input, init) => json(200, init?.method === 'DELETE' ? { ...ROW, version: 5 } : ROW));
    await resource.preferences.clear({ visitTypeKey: 'new-visit', departmentId: DEPARTMENT });
    expect(urlOf(fetchImpl, 1)).toBe(`${BASE}/api/v1/users/me/document-template-assignments/new-visit?departmentId=${DEPARTMENT}`);
    expect(initOf(fetchImpl, 1).method).toBe('DELETE');
    expect(new Headers(initOf(fetchImpl, 1).headers).get('if-match')).toBe('"4"');

    const { resource: r2 } = apiKeyResource(async () => json(428, { message: 'If-Match required' }));
    await expect(r2.preferences.clear({ visitTypeKey: 'new-visit', ifMatch: 1 })).rejects.toBeInstanceOf(PreconditionRequiredError);
  });

  it('clear: a missing binding is a NotFoundError, not a silent success', async () => {
    const { resource } = apiKeyResource(async () => json(404, { message: 'none' }));
    await expect(resource.preferences.clear({ visitTypeKey: 'new-visit' })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('hope.documentTemplates.preferences (service account)', () => {
  it.each([
    ['list', (r: DocumentTemplatesResource) => r.preferences.list()],
    ['get', (r: DocumentTemplatesResource) => r.preferences.get({ visitTypeKey: 'new-visit' })],
    ['set', (r: DocumentTemplatesResource) => r.preferences.set({ visitTypeKey: 'new-visit', documentTemplateSlug: 'surg_soap_new_visit' })],
    ['clear', (r: DocumentTemplatesResource) => r.preferences.clear({ visitTypeKey: 'new-visit' })],
  ])('%s without clinicianUserId throws ClinicianRequiredError and issues no request', async (_name, call) => {
    const { resource, fetchImpl } = serviceAccountResource(async () => json(200, ROW));
    const error = await call(resource).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClinicianRequiredError);
    expect((error as ClinicianRequiredError).code).toBe('CLINICIAN_REQUIRED');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends clinicianUserId and the service-account token, never X-Tenant-Id', async () => {
    const { resource, fetchImpl } = serviceAccountResource(async () => json(200, [ROW]));
    await resource.preferences.list({ clinicianUserId: CLINICIAN });
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/users/me/document-template-assignments?clinicianUserId=${CLINICIAN}`);
    const headers = new Headers(initOf(fetchImpl).headers);
    expect(headers.get('x-service-account-token')).toBe('sa-token');
    expect(headers.get('x-tenant-id')).toBeNull();
  });

  it('an api-key client may omit clinicianUserId (it acts for its bound user)', async () => {
    const { resource, fetchImpl } = apiKeyResource(async () => json(200, []));
    await resource.preferences.list();
    expect(urlOf(fetchImpl)).not.toContain('clinicianUserId');
  });
});

describe('HopeClient wiring', () => {
  it('exposes hope.documentTemplates', () => {
    const hope = new HopeClient({ baseUrl: BASE, apiKey: 'k', fetch: vi.fn<typeof fetch>() });
    expect(hope.documentTemplates).toBeInstanceOf(DocumentTemplatesResource);
  });
});
