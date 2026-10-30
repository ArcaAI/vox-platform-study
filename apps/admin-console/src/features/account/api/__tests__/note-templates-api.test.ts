/**
 * TASK-1102 (AC-13, OD-4 a) — the clinician's own document-template bindings over
 * `users/me/document-template-assignments`. fetch is stubbed at the network boundary and every call is
 * asserted as an exact METHOD + path + If-Match.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearMyNoteTemplateBinding,
  listMyNoteTemplateBindings,
  listTenantDocumentTemplates,
  setMyNoteTemplateBinding,
} from '../client';
import { accountKeys } from '../keys';

interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function installFetchMock(): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Response.json({});
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('my note-template bindings client', () => {
  it('lists the clinician bindings and the tenant picker options', async () => {
    const calls = installFetchMock();
    await listMyNoteTemplateBindings();
    await listTenantDocumentTemplates();
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/hope/users/me/document-template-assignments',
      'GET /api/hope/tenants/me/document-templates',
    ]);
  });

  it('creates a general binding with If-Match "0" and spells the any-visit-type key as `any`', async () => {
    const calls = installFetchMock();
    await setMyNoteTemplateBinding({ visitTypeKey: '', departmentId: null, documentTemplateSlug: 'soap_note', version: null });
    expect(calls[0]).toMatchObject({
      method: 'PUT',
      url: '/api/hope/users/me/document-template-assignments/any',
      body: { documentTemplateSlug: 'soap_note' },
    });
    expect(calls[0]?.headers.get('if-match')).toBe('"0"');
  });

  it('replaces a department binding with the row version as If-Match and the department on the query', async () => {
    const calls = installFetchMock();
    await setMyNoteTemplateBinding({ visitTypeKey: 'new-visit', departmentId: 'dept-1', documentTemplateSlug: 'surg_soap', version: 3 });
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/hope/users/me/document-template-assignments/new-visit?departmentId=dept-1' });
    expect(calls[0]?.headers.get('if-match')).toBe('"3"');
  });

  it('clears a binding with DELETE and If-Match', async () => {
    const calls = installFetchMock();
    await clearMyNoteTemplateBinding({ visitTypeKey: 'revisit', departmentId: 'dept-1', version: 2 });
    expect(calls[0]).toMatchObject({ method: 'DELETE', url: '/api/hope/users/me/document-template-assignments/revisit?departmentId=dept-1' });
    expect(calls[0]?.headers.get('if-match')).toBe('"2"');
  });
});

describe('accountKeys (note templates)', () => {
  it('namespaces the binding and picker keys under account', () => {
    expect(accountKeys.noteTemplateBindings()[0]).toBe('account');
    expect(accountKeys.tenantDocumentTemplates()[0]).toBe('account');
  });
});
