/**
 * TASK-1102 T11 (L-AUTHZ) — `users/me/document-template-assignments` and
 * `tenants/me/document-templates`: decorators read back the way the guards read them, and the
 * credential class taken off the REQUEST (never CLS — an API key is invisible there).
 */
import 'reflect-metadata';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { Reflector } from '@nestjs/core';
import { PATH_METADATA } from '@nestjs/common/constants';
import { API_KEY_REQUIRED_SCOPES, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { DocumentTemplatePreferenceController } from '../document-template-preference.controller';
import { MyTenantDocumentTemplatesController } from '../../document-template/document-template.controller';

const reflector = new Reflector();
type Handler = keyof DocumentTemplatePreferenceController;

function meta<T>(key: string, Controller: object, handler: string): T | undefined {
  const method = (Controller as { prototype: Record<string, unknown> }).prototype[handler] as () => unknown;
  return reflector.getAllAndOverride<T>(key, [method, Controller as never]);
}

describe('decorators (read via Reflector.getAllAndOverride, as UnifiedAuthGuard reads them)', () => {
  it('is mounted at users/me/document-template-assignments', () => {
    expect(Reflect.getMetadata(PATH_METADATA, DocumentTemplatePreferenceController)).toBe('users/me/document-template-assignments');
  });

  it.each<[Handler, string, string]>([
    ['list', 'document-template:preference:read', 'svc:document-template:preference:read'],
    ['get', 'document-template:preference:read', 'svc:document-template:preference:read'],
    ['put', 'document-template:preference:write', 'svc:document-template:preference:write'],
    ['remove', 'document-template:preference:write', 'svc:document-template:preference:write'],
  ])('%s: read:DocumentTemplate (self-service), API-key %s, service-account %s', (handler, apiKeyScope, svcScope) => {
    expect(meta(REQUIRED_PERMISSIONS_KEY, DocumentTemplatePreferenceController, handler)).toEqual([{ action: 'read', subject: 'DocumentTemplate' }]);
    expect(meta(API_KEY_REQUIRED_SCOPES, DocumentTemplatePreferenceController, handler)).toEqual([apiKeyScope]);
    expect(meta(SERVICE_ACCOUNT_REQUIRED_SCOPES, DocumentTemplatePreferenceController, handler)).toEqual([svcScope]);
  });

  it('tenants/me/document-templates: any authenticated caller, all three credential classes', () => {
    expect(Reflect.getMetadata(PATH_METADATA, MyTenantDocumentTemplatesController)).toBe('tenants/me/document-templates');
    expect(meta(REQUIRED_PERMISSIONS_KEY, MyTenantDocumentTemplatesController, 'list')).toEqual([]);
    expect(meta(API_KEY_REQUIRED_SCOPES, MyTenantDocumentTemplatesController, 'list')).toEqual(['tenant:document-template:read']);
    expect(meta(SERVICE_ACCOUNT_REQUIRED_SCOPES, MyTenantDocumentTemplatesController, 'list')).toEqual(['svc:tenant:document-template:read']);
  });
});

describe('the caller is read off the request', () => {
  const service = { list: vi.fn(), get: vi.fn(), put: vi.fn(), remove: vi.fn() };
  const controller = new DocumentTemplatePreferenceController(service as never);
  beforeEach(() => vi.clearAllMocks());

  it('service account → service-account caller, named clinician forwarded', async () => {
    await controller.list({ clinicianUserId: 'c-1' }, { serviceAccount: { id: 'sa-1' } } as never);
    expect(service.list).toHaveBeenCalledWith({ credentialClass: 'service-account', principalId: 'sa-1' }, { clinicianUserId: 'c-1' });
  });

  it('API key → api-key caller with its bound human (null when unbound)', async () => {
    await controller.get('new-visit', {}, { apiKey: { id: 'k-1', userId: 'u-1' }, user: { id: 'u-1' } } as never);
    expect(service.get).toHaveBeenCalledWith({ credentialClass: 'api-key', principalId: 'k-1', boundUserId: 'u-1' }, 'new-visit', {});
    await controller.get('any', {}, { apiKey: { id: 'k-2' } } as never);
    expect(service.get).toHaveBeenLastCalledWith({ credentialClass: 'api-key', principalId: 'k-2', boundUserId: null }, 'any', {});
  });

  it('JWT → the human; If-Match version forwarded to put/remove', async () => {
    await controller.put('revisit', {}, { documentTemplateSlug: 'gen_soap' }, { user: { id: 'u-9' } } as never, 4);
    expect(service.put).toHaveBeenCalledWith({ credentialClass: 'jwt', principalId: 'u-9' }, 'revisit', {}, { documentTemplateSlug: 'gen_soap' }, 4);
    await controller.remove('revisit', {}, { user: { id: 'u-9' } } as never, undefined);
    expect(service.remove).toHaveBeenCalledWith({ credentialClass: 'jwt', principalId: 'u-9' }, 'revisit', {}, undefined);
  });
});
