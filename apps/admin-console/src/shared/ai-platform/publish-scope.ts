/**
 * TASK-1188 C-3 / J5 — the publish scope of a SYSTEM row (`limitedToTenants`: empty = every tenant) and the
 * dry-run impact the API reports before it is narrowed. Shared because two features write it: the model
 * registry (one built-in model) and the platform provider detail (one SYSTEM connection, and so every
 * built-in model served on it). Wire shapes mirror `model-availability-change.response.ts`.
 */

import { patchWithEtag } from '@/shared/api';

export interface PublishImpactTenant {
  id: string;
  name: string | null;
  plan: string;
}

export interface PublishImpactItem {
  tenantId: string;
  id: string;
  name: string;
}

/** Who loses the row: tenants allowed before and not after, and their agents and workflows bound to it. */
export interface PublishImpact {
  tenantCount: number;
  agentCount: number;
  /** Absent from a gateway older than TASK-1188 J5; read as 0. */
  workflowCount?: number;
  tenants: PublishImpactTenant[];
  agents: PublishImpactItem[];
  workflows?: PublishImpactItem[];
}

export interface ConnectionAvailabilityChange {
  connectionId: string;
  service: string;
  provider: string;
  slug: string;
  limitedToTenants: string[];
  previousLimitedToTenants: string[];
  /** The built-in models served on the connection, which the change applies to. */
  models: { id: string; slug: string }[];
  applied: boolean;
  version: number;
  impact: PublishImpact;
}

/** The strong If-Match token for a row version (`"7"`), as the gateway mints it. */
export function etagOfVersion(version: number): string {
  return `"${version}"`;
}

/**
 * `PATCH admin/ai-models/connections/:connectionId/availability`. `version` is the row version the caller read
 * (If-Match, 412 when it moved). `dryRun` writes nothing and returns the impact. Platform admins with no working
 * tenant only (403 otherwise).
 */
export async function changeConnectionAvailability(
  connectionId: string,
  limitedToTenants: readonly string[],
  dryRun: boolean,
  version: number,
): Promise<ConnectionAvailabilityChange> {
  const { data } = await patchWithEtag<ConnectionAvailabilityChange>(
    `admin/ai-models/connections/${encodeURIComponent(connectionId)}/availability`,
    { limitedToTenants: [...limitedToTenants], dryRun, expectedVersion: version },
    etagOfVersion(version),
  );
  return data;
}

/** "Publish to every tenant" or "Only chosen tenants" — the form's reading of `limitedToTenants`. */
export interface PublishChoice {
  mode: 'all' | 'chosen';
  tenantIds: string[];
}

export const EVERY_TENANT: PublishChoice = { mode: 'all', tenantIds: [] };

export function publishChoiceFromTenants(ids: readonly string[] | null | undefined): PublishChoice {
  return !ids || ids.length === 0 ? EVERY_TENANT : { mode: 'chosen', tenantIds: [...ids] };
}

/** The `limitedToTenants` the API takes: empty = every tenant. */
export function tenantsOfPublishChoice(choice: PublishChoice): string[] {
  return choice.mode === 'all' ? [] : choice.tenantIds;
}

/** `Only chosen tenants` with none ticked would silently mean "everyone"; the form blocks it instead. */
export function publishChoiceError(choice: PublishChoice): string | null {
  return choice.mode === 'chosen' && choice.tenantIds.length === 0 ? 'Choose at least one tenant, or publish to every tenant.' : null;
}

export function sameTenantSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** "Every tenant" or "3 tenants" — the publish scope in a few words. */
export function publishScopeLabel(limitedToTenants: readonly string[] | null | undefined): string {
  if (!limitedToTenants) return 'Not reported';
  if (limitedToTenants.length === 0) return 'every tenant';
  return limitedToTenants.length === 1 ? '1 tenant' : `${limitedToTenants.length} tenants`;
}

/**
 * The header phrase for a provider's capabilities: "Built-in for all tenants", "Published to 2 tenants", or — when
 * the capabilities differ — "Published to chosen tenants for some capabilities". `null` when a row does not carry
 * the list (not a platform admin's SYSTEM read, or an older gateway): the scope is then unknown, not "everyone".
 */
export function publishScopeOfRows(rows: ReadonlyArray<{ limitedToTenants?: string[] }>): string | null {
  if (rows.length === 0 || rows.some((row) => row.limitedToTenants === undefined)) return null;
  const lists = rows.map((row) => row.limitedToTenants ?? []);
  if (lists.every((list) => list.length === 0)) return 'Built-in for all tenants';
  const first = lists[0]!;
  if (lists.every((list) => sameTenantSet(list, first))) return `Published to ${publishScopeLabel(first)}`;
  return 'Published to chosen tenants for some capabilities';
}
