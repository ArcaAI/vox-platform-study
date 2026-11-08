/**
 * TASK-1166 — the redesigned Providers screens' wire contract: discovery, registration from a
 * provider, the platform's governance actions on tenant endpoints, per-provider activity, and the
 * tenant's per-provider opt-out.
 *
 * Hand-declared mirrors of the gateway DTOs (BFF boundary, no server import):
 *   - `DiscoverProviderModelsResponse`  — packages/applications/.../ai-provider-connection/dto
 *   - `RegisterFromProviderRequest`     — packages/applications/.../ai-model/dto/register-from-provider.request.ts
 *   - `AiProviderConnectionActionResponse`, `AiProviderConnectionGovernanceResponse`
 *                                       — packages/applications/.../ai-provider-connection/governance/dto
 *   - `InferenceActivityProviderResponse`, `InferenceActivitySummaryResponse`
 *                                       — packages/applications/.../ai-inference-attempt/dto/inference-activity.dto.ts
 *   - opt-outs — `GET/PUT admin/ai-models/opt-outs` (`TenantAiOptOutResponse[]`, `SetTenantAiOptOutRequest`
 *     `{ modelId | connectionId, optedOut }`); the list is read in ONE place, `normaliseOptOuts`.
 */

import type { ProviderTypeId } from '@arcaai/types';
import { getJson, postJson, request } from '@/shared/api';
import type { ConnectionActionKind, ProviderService } from './types';

// ── Discovery (AC-B1) ─────────────────────────────────────────────────────────

export interface DiscoveredProviderModel {
  id: string;
  /** `registered` — a platform model already names this id on this connection. */
  status: 'registered' | 'discovered';
  /** Whether the provider listed the id in THIS probe (a registered id may no longer be listed). */
  listed: boolean;
  /** The registry model id, when registered. */
  modelId?: string;
}

export interface DiscoverProviderModels {
  ok: boolean;
  message: string;
  connectionId: string;
  service: string;
  slug: string;
  provider: string;
  providerType: ProviderTypeId | null;
  models: DiscoveredProviderModel[];
}

export function discoverProviderModels(service: ProviderService, slug: string, tenantId?: string): Promise<DiscoverProviderModels> {
  return getJson(`admin/providers/${service}/${encodeURIComponent(slug)}/discover`, tenantId ? { tenantId } : undefined);
}

// ── Register from a provider (AC-B2…B4) ──────────────────────────────────────

/** The plans a registered model may be limited to (OD-3: no TRIAL). UI label for PRO is "Clinical Pro". */
export const TENANT_PLANS = [
  { value: 'STARTER', label: 'Starter' },
  { value: 'PRO', label: 'Clinical Pro' },
  { value: 'ENTERPRISE', label: 'Enterprise' },
] as const;
export type TenantPlanValue = (typeof TENANT_PLANS)[number]['value'];

export interface RegisterProviderModelEntry {
  wireModelId: string;
  name?: string;
  slug?: string;
  taskType?: string;
  /** REQUIRED for Ollama and LM Studio (`requiresContextLength`): neither reports a usable one. */
  contextLength?: number;
  /** Empty or absent = every tenant (built-in for all). */
  limitedToPlans?: TenantPlanValue[];
}

export interface RegisterFromProviderRequest {
  connectionId: string;
  models: RegisterProviderModelEntry[];
}

export interface RegisteredModel {
  id: string;
  slug: string;
  name: string;
}

export interface RegisterFromProviderResult {
  connectionId: string;
  models: RegisteredModel[];
}

export function registerModelsFromProvider(body: RegisterFromProviderRequest): Promise<RegisterFromProviderResult> {
  return postJson('admin/ai-models/register-from-provider', body);
}

/** The main model task of each capability a provider registers under (mirrors the gateway default). */
export const DEFAULT_TASK_TYPE_BY_SERVICE: Partial<Record<ProviderService, string>> = {
  llm: 'TEXT_GENERATION',
  stt: 'AUTOMATIC_SPEECH_RECOGNITION',
  tts: 'TEXT_TO_SPEECH',
};

// ── Governance on a tenant endpoint (D-2, AC-E1…E6) ───────────────────────────

/** The reason bounds the gateway enforces (`GOVERNANCE_REASON_MIN_LENGTH` / `_MAX_LENGTH`). */
export const GOVERNANCE_REASON_MIN = 10;
export const GOVERNANCE_REASON_MAX = 500;

export interface ConnectionAction {
  id: string;
  tenantId: string;
  connectionId: string;
  connectionSlug: string;
  service: string;
  action: ConnectionActionKind;
  reason: string;
  actorName: string;
  changedFields: string[];
  createdAt: string;
}

export interface ConnectionGovernanceResult {
  service: string;
  slug: string;
  tenantId: string;
  status: 'SUSPENDED' | 'ENABLED';
  /** `false` when the endpoint was already in that state: nothing was written, nobody was notified. */
  changed: boolean;
  action: ConnectionAction | null;
}

export function suspendProviderConnection(service: ProviderService, slug: string, tenantId: string, reason: string): Promise<ConnectionGovernanceResult> {
  return postJson(`admin/providers/${service}/${encodeURIComponent(slug)}/suspend`, { reason }, { tenantId });
}

export function restoreProviderConnection(service: ProviderService, slug: string, tenantId: string, reason: string): Promise<ConnectionGovernanceResult> {
  return postJson(`admin/providers/${service}/${encodeURIComponent(slug)}/restore`, { reason }, { tenantId });
}

/** Newest first. Platform admins pass the endpoint's tenant; a tenant reads its own. */
export function listConnectionActions(service: ProviderService, slug: string, tenantId?: string): Promise<ConnectionAction[]> {
  return getJson(`admin/providers/${service}/${encodeURIComponent(slug)}/actions`, tenantId ? { tenantId } : undefined);
}

/**
 * DELETE with the governance reason on the QUERY string (a DELETE carries no body). The gateway
 * requires it only for a platform admin acting outside their own tenant.
 */
export async function deleteProviderConnectionWithReason(service: ProviderService, slug: string, tenantId?: string, reason?: string): Promise<void> {
  const params: Record<string, string> = {};
  if (tenantId) params.tenantId = tenantId;
  if (reason) params.reason = reason;
  await request<void>(`admin/providers/${service}/${encodeURIComponent(slug)}`, { method: 'DELETE', params });
}

// ── Activity (W3-M1) ─────────────────────────────────────────────────────────

export interface ActivityWindow {
  from: string;
  to: string;
  /** Platform: omit for every tenant; a working tenant or `?tenantId` narrows. */
  tenantId?: string;
}

export interface ProviderActivity {
  connectionId: string | null;
  provider: string;
  service: string | null;
  slug: string | null;
  name: string | null;
  kind: 'built-in' | 'tenant';
  tenantId: string | null;
  tenantName: string | null;
  attempts: number;
  errors: number;
  errorRatePct: number;
  p95LatencyMs: number | null;
}

export interface ProviderActivityPage {
  from: string;
  to: string;
  data: ProviderActivity[];
  truncated: boolean;
}

export function getProviderActivity(window: ActivityWindow): Promise<ProviderActivityPage> {
  return getJson('admin/inference-activity/providers', { ...window });
}

export interface ActivityBucket {
  bucketStart: string;
  requests: number;
  attempts: number;
  failedRequests: number;
  fallbackServed: number;
}

export interface ActivitySummary {
  from: string;
  to: string;
  bucketSeconds: number;
  requests: number;
  attempts: number;
  failedRequests: number;
  failurePct: number | null;
  fallbackServedPct: number | null;
  p95LatencyMs: number | null;
  buckets: ActivityBucket[];
}

export function getActivitySummary(window: ActivityWindow & { connectionId?: string; provider?: string }): Promise<ActivitySummary> {
  return getJson('admin/inference-activity/summary', { ...window });
}

// ── Tenant opt-outs (OD-11, W2 contract) ─────────────────────────────────────

export interface OptOuts {
  modelIds: ReadonlySet<string>;
  connectionIds: ReadonlySet<string>;
}

type OptOutRow = { modelId?: string | null; connectionId?: string | null; optedOut?: boolean };

/**
 * The ONE place the opt-out list shape is read. Accepts an array of `{ modelId | connectionId }`
 * rows, or an object holding such an array under `data` / `items`.
 */
export function normaliseOptOuts(raw: unknown): OptOuts {
  const rows: OptOutRow[] = Array.isArray(raw)
    ? (raw as OptOutRow[])
    : Array.isArray((raw as { data?: unknown })?.data)
      ? ((raw as { data: OptOutRow[] }).data)
      : Array.isArray((raw as { items?: unknown })?.items)
        ? ((raw as { items: OptOutRow[] }).items)
        : [];
  // W2 keeps a row for a target switched off and back on (`optedOut: false`): only `true` is Off.
  const off = rows.filter((row) => row.optedOut !== false);
  return {
    modelIds: new Set(off.flatMap((row) => (row.modelId ? [row.modelId] : []))),
    connectionIds: new Set(off.flatMap((row) => (row.connectionId ? [row.connectionId] : []))),
  };
}

export async function getOptOuts(tenantId?: string): Promise<OptOuts> {
  return normaliseOptOuts(await getJson<unknown>('admin/ai-models/opt-outs', tenantId ? { tenantId } : undefined));
}

export type OptOutChange = ({ connectionId: string; modelId?: never } | { modelId: string; connectionId?: never }) & { optedOut: boolean };

export async function putOptOut(change: OptOutChange, tenantId?: string): Promise<void> {
  await request<void>('admin/ai-models/opt-outs', { method: 'PUT', body: change, params: tenantId ? { tenantId } : undefined });
}
