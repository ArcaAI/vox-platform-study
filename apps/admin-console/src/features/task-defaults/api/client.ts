/**
 * Task defaults client. Gateway-relative paths under the /api/hope BFF proxy.
 *
 * A task default is a set of `AiRoutingPolicy` rows (`admin/routing-policies`): the gateway splits
 * "author", "activate" and "elect" on purpose (see `04-application-services` and the routing
 * controller), each versioned step carrying the version the previous one returned as `If-Match`.
 */
import { deleteJson, getJson, getWithEtag, putWithEtag, request, versionFromEtag } from '@/shared/api';
import type { WithEtag } from '@/shared/api';
import { planOrderChange, type OrderPlan } from './order';
import type { AgentLite, CreateRoutingRowRequest, RegistrySettingValue, RoutingRow } from './types';

const ROUTING = 'admin/routing-policies';

/** Every revision a tenant (or the SYSTEM tenant) owns, all task keys. */
export function listRoutingRows(tenantId: string): Promise<RoutingRow[]> {
  return getJson(ROUTING, { tenantId });
}

export async function createRoutingRow(body: CreateRoutingRowRequest, tenantId: string): Promise<RoutingRow> {
  const { data } = await request<RoutingRow>(ROUTING, { method: 'POST', body, params: { tenantId } });
  return data;
}

export async function activateRoutingRow(id: string, version: number, tenantId: string): Promise<RoutingRow> {
  const { data } = await request<RoutingRow>(`${ROUTING}/${encodeURIComponent(id)}/activate`, { method: 'POST', etag: `"${version}"`, params: { tenantId } });
  return data;
}

export async function electRoutingRow(id: string, version: number, tenantId: string): Promise<RoutingRow> {
  const { data } = await request<RoutingRow>(`${ROUTING}/${encodeURIComponent(id)}/default`, { method: 'POST', etag: `"${version}"`, params: { tenantId } });
  return data;
}

export function deleteRoutingRow(id: string, tenantId: string): Promise<RoutingRow> {
  return deleteJson(`${ROUTING}/${encodeURIComponent(id)}`, undefined, { tenantId });
}

/** The step of `applyOrderChange` that failed, so the screen can say what is and is not saved. */
export class ApplyOrderError extends Error {
  readonly step: 'create' | 'activate' | 'elect' | 'delete';
  readonly cause: unknown;
  constructor(step: ApplyOrderError['step'], cause: unknown) {
    super(cause instanceof Error ? cause.message : 'The request failed.');
    this.name = 'ApplyOrderError';
    this.step = step;
    this.cause = cause;
  }
}

/**
 * Carry out an `OrderPlan`: new rows first (so there is never a window with no default), then the
 * election, then the removals.
 */
export async function applyOrderChange(args: {
  tenantId: string;
  taskKey: string;
  chain: readonly RoutingRow[];
  plan: OrderPlan;
}): Promise<void> {
  const { tenantId, taskKey, chain, plan } = args;
  const live: { id: string; version: number }[] = [];
  for (const { candidate, priority } of plan.creates) {
    let created: RoutingRow;
    try {
      created = await createRoutingRow(
        {
          taskKey,
          displayName: candidate.label,
          ...(candidate.providerConnectionId ? { providerConnectionId: candidate.providerConnectionId } : {}),
          modelId: candidate.modelId,
          enabled: true,
          priority,
        },
        tenantId,
      );
    } catch (error) {
      throw new ApplyOrderError('create', error);
    }
    try {
      const active = await activateRoutingRow(created.id, created.version ?? 1, tenantId);
      live.push({ id: active.id, version: active.version ?? created.version ?? 1 });
    } catch (error) {
      throw new ApplyOrderError('activate', error);
    }
  }
  if (plan.elect) {
    const target = 'rowId' in plan.elect ? undefined : live[plan.elect.createdIndex];
    const existing = 'rowId' in plan.elect ? chain.find((row) => row.id === (plan.elect as { rowId: string }).rowId) : undefined;
    const id = target?.id ?? existing?.id;
    const version = target?.version ?? existing?.version;
    if (id && version !== undefined) {
      try {
        await electRoutingRow(id, version, tenantId);
      } catch (error) {
        throw new ApplyOrderError('elect', error);
      }
    }
  }
  for (const id of plan.deletes) {
    try {
      await deleteRoutingRow(id, tenantId);
    } catch (error) {
      throw new ApplyOrderError('delete', error);
    }
  }
}

export { planOrderChange };

// ---- Retry budget -------------------------------------------------------------------------------

export type RetryScope = 'system' | 'tenant';

export function getRetrySetting(key: string, scope: RetryScope): Promise<WithEtag<RegistrySettingValue>> {
  return getWithEtag(`admin/settings/registry/${encodeURIComponent(key)}`, { scope });
}

export function putRetrySetting(key: string, value: number, scope: RetryScope, etag: string | null): Promise<WithEtag<unknown>> {
  const path = `admin/settings/registry/${encodeURIComponent(key)}`;
  const body = { value, scope };
  const usable = etag && versionFromEtag(etag) > 0 ? etag : null;
  return usable ? putWithEtag(path, body, usable) : request(path, { method: 'PUT', body });
}

// ---- Agents with fallback off -------------------------------------------------------------------

export function listAgentsOfTask(task: string): Promise<AgentLite[]> {
  return getJson('admin/agents', { task });
}
