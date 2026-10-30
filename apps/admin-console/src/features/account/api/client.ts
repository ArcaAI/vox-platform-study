/** Self-service client (capabilities-matrix rows 16–17 + tenant/me). */

import { getJson, patchJson, request } from '@/shared/api';
import type { Tenant } from '@/features/tenants/api/types';
import type { EntitlementCapabilities } from '@/features/entitlements/api/types';
import type { UpdateUserSettingRequest, UserDepartment, UserSetting } from '@/features/users/api/types';
import type { MyNoteTemplateBinding, NoteTemplateVisitType, SelectableDocumentTemplateList, UpdateUserPreferencesRequest, UserPreferences } from './types';

export function getMyTenant(): Promise<Tenant> {
  return getJson('tenants/me');
}

// `tenants/me/config` is no longer read or written by the console (TASK-956):
// the tenant's settings rows are edited on /settings and /settings-registry.
// The gateway route stays — the browser SDK reads it for `audio.captureRawAudio`.

export function getMyEntitlements(): Promise<EntitlementCapabilities> {
  return getJson('tenants/me/entitlements');
}

export function listMySettings(): Promise<UserSetting[]> {
  return getJson('users/me/settings');
}

export function updateMySetting(namespace: string, key: string, body: UpdateUserSettingRequest): Promise<UserSetting> {
  return patchJson(`users/me/settings/${encodeURIComponent(namespace)}/${encodeURIComponent(key)}`, body);
}

export function getMyPreferences(): Promise<UserPreferences> {
  return getJson('users/me/preferences');
}

/** The caller's own department(s), incl. while impersonated. */
export function getMyDepartments(): Promise<UserDepartment[]> {
  return getJson('users/me/departments');
}

export function updateMyPreferences(body: UpdateUserPreferencesRequest): Promise<UserPreferences> {
  return patchJson('users/me/preferences', body);
}

// ─── TASK-1102 — my note-template bindings ───

const NOTE_TEMPLATE_BASE = 'users/me/document-template-assignments';

/** The path spells the any-visit-type key (`''`) as `any`. */
function bindingPath(visitTypeKey: NoteTemplateVisitType): string {
  return `${NOTE_TEMPLATE_BASE}/${visitTypeKey === '' ? 'any' : visitTypeKey}`;
}

export function listMyNoteTemplateBindings(): Promise<MyNoteTemplateBinding[]> {
  return getJson(NOTE_TEMPLATE_BASE);
}

/** The templates a clinician may bind: the servable catalog of the tenant. */
export function listTenantDocumentTemplates(): Promise<SelectableDocumentTemplateList> {
  return getJson('tenants/me/document-templates');
}

export interface BindingTarget {
  visitTypeKey: NoteTemplateVisitType;
  /** null = the general binding. */
  departmentId: string | null;
}

/**
 * PUT creates (If-Match `"0"`) or replaces (If-Match `"<version>"`) one binding. `version: null` means
 * the cell has no row yet.
 */
export async function setMyNoteTemplateBinding(
  input: BindingTarget & { documentTemplateSlug: string; version: number | null },
): Promise<MyNoteTemplateBinding> {
  const { data } = await request<MyNoteTemplateBinding>(bindingPath(input.visitTypeKey), {
    method: 'PUT',
    body: { documentTemplateSlug: input.documentTemplateSlug },
    params: { departmentId: input.departmentId },
    etag: `"${input.version ?? 0}"`,
  });
  return data;
}

/** DELETE soft-deletes the binding; resolution then falls through to the next tier. */
export async function clearMyNoteTemplateBinding(input: BindingTarget & { version: number }): Promise<MyNoteTemplateBinding> {
  const { data } = await request<MyNoteTemplateBinding>(bindingPath(input.visitTypeKey), {
    method: 'DELETE',
    params: { departmentId: input.departmentId },
    etag: `"${input.version}"`,
  });
  return data;
}
