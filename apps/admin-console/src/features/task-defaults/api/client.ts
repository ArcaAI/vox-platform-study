/**
 * Task defaults client. Gateway-relative paths under the /api/hope BFF proxy.
 *
 * A task default is a set of `AiRoutingPolicy` rows (`admin/routing-policies`). The screen reads
 * them as rows and saves an edited order through the atomic replace route, never row by row.
 */
import { getJson, getWithEtag, putWithEtag, request, versionFromEtag } from '@/shared/api';
import type { WithEtag } from '@/shared/api';
import type {
  AgentLite,
  DefaultsTier,
  PlatformTaskDefaults,
  RegistrySettingValue,
  ReplaceTaskDefaultsBody,
  RoutingRow,
  TaskDefaults,
  PlatformDefaultsOff,
  TenantOverrideCount,
} from './types';

const ROUTING = 'admin/routing-policies';

/** Every revision a tenant (or the SYSTEM tenant) owns, all task keys. */
export function listRoutingRows(tenantId: string): Promise<RoutingRow[]> {
  return getJson(ROUTING, { tenantId });
}

function tierPath(taskKey: string): string {
  return `${ROUTING}/tasks/${encodeURIComponent(taskKey)}/defaults`;
}

/** One tier's live defaults for a task, with the version the replace needs as `If-Match`. */
export function getTaskDefaults(taskKey: string, tier: DefaultsTier, tenantId: string): Promise<TaskDefaults> {
  return getJson(tierPath(taskKey), tier === 'system' ? { tier } : { tier, tenantId });
}

/**
 * Replace a tier's ordered defaults in ONE gateway transaction: either the whole new order is live
 * or nothing changed. A stale `version` is refused with 412.
 */
export async function replaceTaskDefaults(taskKey: string, body: ReplaceTaskDefaultsBody, version: number, tenantId: string): Promise<TaskDefaults> {
  const { data } = await request<TaskDefaults>(tierPath(taskKey), {
    method: 'PUT',
    body,
    etag: `"${version}"`,
    params: body.tier === 'system' ? undefined : { tenantId },
  });
  return data;
}

/** The platform defaults by name (model and provider), readable by a tenant admin. */
export function getPlatformDefaults(): Promise<PlatformTaskDefaults[]> {
  return getJson(`${ROUTING}/platform-defaults`);
}

/** Per task, the customer tenants that hold a default of their own (platform admins). */
export function getTenantOverrides(): Promise<TenantOverrideCount[]> {
  return getJson(`${ROUTING}/tenant-overrides`);
}

/** Per task, the customer tenants that turned platform defaults off (platform admins). */
export function getPlatformDefaultsOff(): Promise<PlatformDefaultsOff[]> {
  return getJson(`${ROUTING}/platform-defaults-off`);
}

// ---- Retry budget -------------------------------------------------------------------------------

export type RetryScope = 'system' | 'tenant';

export function getRetrySetting(key: string, scope: RetryScope): Promise<WithEtag<RegistrySettingValue>> {
  return getWithEtag(`admin/settings/registry/${encodeURIComponent(key)}`, { scope });
}

export function putRetrySetting(key: string, value: number, scope: RetryScope, etag: string | null): Promise<WithEtag<unknown>> {
  return putRegistrySetting(key, value, scope, etag);
}

/** Any registry key (the retry budget, `inference.platformDefaults.*`): the read's ETag becomes `If-Match`. */
export function putRegistrySetting(key: string, value: unknown, scope: RetryScope, etag: string | null): Promise<WithEtag<unknown>> {
  const path = `admin/settings/registry/${encodeURIComponent(key)}`;
  const body = { value, scope };
  const usable = etag && versionFromEtag(etag) > 0 ? etag : null;
  return usable ? putWithEtag(path, body, usable) : request(path, { method: 'PUT', body });
}

// ---- Agents with fallback off -------------------------------------------------------------------

export function listAgentsOfTask(task: string): Promise<AgentLite[]> {
  return getJson('admin/agents', { task });
}
