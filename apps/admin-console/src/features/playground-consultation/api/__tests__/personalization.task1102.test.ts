/**
 * TASK-1102 — the clinician's personalization reads and the department / template writes on the
 * consultation plane. fetch is stubbed at the network boundary; every call is asserted as an exact
 * METHOD + path (+ If-Match + body).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewayError } from '@/shared/api';
import { generateSummaryAsync } from '../client';
import { playgroundConsultationKeys } from '../keys';
import {
  changeConsultationDepartment,
  getConsultationDetail,
  getConsultationDocumentTemplate,
  getConsultationWritingStyle,
  listSelectableDocumentTemplates,
  listSelectableWorkflows,
  personalizationErrorCode,
} from '../personalization';

interface Call {
  url: string;
  method: string;
  ifMatch: string | null;
  body: unknown;
}

function installFetchMock(response: () => Response = () => Response.json({})): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        ifMatch: new Headers(init?.headers).get('if-match'),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return response();
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('personalization reads', () => {
  it('lists the selectable workflows for a department, and unscoped without one', async () => {
    const calls = installFetchMock(() => Response.json({ data: [{ slug: 'a', name: 'A', tier: 'department', isDefault: true, isTenantDefault: false }] }));
    const scoped = await listSelectableWorkflows('dept-1');
    await listSelectableWorkflows();
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(['GET /api/hope/consultations/workflows?departmentId=dept-1', 'GET /api/hope/consultations/workflows']);
    expect(scoped[0]?.tier).toBe('department');
  });

  it('reads the resolved template, the selectable templates and the writing-style provenance of a consultation', async () => {
    const calls = installFetchMock();
    await getConsultationDocumentTemplate('c-1');
    await listSelectableDocumentTemplates('c-1');
    await getConsultationWritingStyle('c-1');
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/hope/consultations/c-1/document-template',
      'GET /api/hope/consultations/c-1/document-templates/selectable',
      'GET /api/hope/consultations/c-1/writing-style',
    ]);
  });
});

describe('department change while OPEN', () => {
  it('keeps the ETag of the consultation read', async () => {
    installFetchMock(() => Response.json({ id: 'c-1', departmentId: 'd-1', status: 'OPEN' }, { headers: { etag: '"5"' } }));
    const detail = await getConsultationDetail('c-1');
    expect(detail.etag).toBe('"5"');
    expect(detail.data.departmentId).toBe('d-1');
  });

  it('PATCHes consultations/:id with the department and If-Match', async () => {
    const calls = installFetchMock();
    await changeConsultationDepartment('c-1', 'd-2', '"5"');
    expect(calls[0]).toMatchObject({ method: 'PATCH', url: '/api/hope/consultations/c-1', ifMatch: '"5"', body: { departmentId: 'd-2' } });
  });
});

describe('summary/async template choice', () => {
  it('sends documentTemplateSlug, including an explicit null that clears the sticky choice', async () => {
    const calls = installFetchMock();
    await generateSummaryAsync('c-1', { documentTemplateSlug: 'surg_soap' });
    await generateSummaryAsync('c-1', { documentTemplateSlug: null });
    await generateSummaryAsync('c-1', {});
    expect(calls.map((call) => call.body)).toEqual([{ documentTemplateSlug: 'surg_soap' }, { documentTemplateSlug: null }, {}]);
  });
});

describe('personalizationErrorCode', () => {
  it('reads the code from the gateway error body', () => {
    expect(personalizationErrorCode(new GatewayError(409, 'x', 'Conflict', { code: 'DEPARTMENT_FIXED_AT_OPEN' }))).toBe('DEPARTMENT_FIXED_AT_OPEN');
  });

  it('reads the code from an SDK-style error and falls back to the message', () => {
    expect(personalizationErrorCode(Object.assign(new Error('Bad'), { code: 'WORKFLOW_NOT_IN_DEPARTMENT' }))).toBe('WORKFLOW_NOT_IN_DEPARTMENT');
    expect(personalizationErrorCode(new Error('400 DEPARTMENT_REQUIRED: pick one'))).toBe('DEPARTMENT_REQUIRED');
    expect(personalizationErrorCode(new Error('plain'))).toBeNull();
    expect(personalizationErrorCode('nope')).toBeNull();
  });
});

describe('keys', () => {
  it('scopes the personalization reads per consultation', () => {
    expect(playgroundConsultationKeys.personalization('c-1')).toEqual([...playgroundConsultationKeys.root, 'personalization', 'c-1']);
    expect(playgroundConsultationKeys.selectableWorkflows('d-1')[0]).toBe('playground-consultation');
  });
});
