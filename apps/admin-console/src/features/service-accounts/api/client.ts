/** Machine-identity administration. Every write is SUPER_ADMIN-only at the gateway. */

import { deleteJson, getJson, getWithEtag, patchWithEtag, postJson } from '@/shared/api';
import type { WithEtag } from '@/shared/api';
import type { CreateServiceAccountRequest, ServiceAccount, ServiceAccountScope, ServiceAccountSecret, UpdateServiceAccountRequest } from './types';

const BASE = 'admin/service-accounts';

export function getServiceAccountScopes(): Promise<ServiceAccountScope[]> {
  return getJson(`${BASE}/scopes`);
}

/** Accounts of the working tenant (SYSTEM when none is selected). */
export function listServiceAccounts(): Promise<ServiceAccount[]> {
  return getJson(BASE);
}

/** Keeps the ETag — the PATCH route requires If-Match. */
export function getServiceAccount(id: string): Promise<WithEtag<ServiceAccount>> {
  return getWithEtag(`${BASE}/${encodeURIComponent(id)}`);
}

/** The clientSecret in the result is displayed exactly once — never stored. */
export function createServiceAccount(body: CreateServiceAccountRequest): Promise<ServiceAccountSecret> {
  return postJson(BASE, body);
}

export function updateServiceAccount(id: string, body: UpdateServiceAccountRequest, etag: string): Promise<WithEtag<ServiceAccount>> {
  return patchWithEtag(`${BASE}/${encodeURIComponent(id)}`, body, etag);
}

/** Two-slot rotation: the old secret keeps exchanging for the overlap window. */
export function rotateServiceAccount(id: string): Promise<ServiceAccountSecret> {
  return postJson(`${BASE}/${encodeURIComponent(id)}/rotate`);
}

/** Soft-deletes and purges live tokens immediately. */
export function revokeServiceAccount(id: string): Promise<void> {
  return deleteJson(`${BASE}/${encodeURIComponent(id)}`);
}
