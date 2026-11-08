/**
 * TASK-1166 W5-C2 — the registry's provider-plane calls: discover and register from a provider (W1),
 * limit availability to plans (W2), and the tenant's per-model switch-off (W2). Wire shapes mirror the
 * merged API DTOs (`register-from-provider.request.ts`, `model-availability-change.response.ts`,
 * `tenant-ai-opt-out.response.ts`, `discover-provider-models.response.ts`).
 */

import { getJson, getWithEtag, patchWithEtag, postJson, putJson, versionFromEtag } from '@/shared/api';
import type { WithEtag } from '@/shared/api';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import type { AiModel } from './types';

/** The plans a built-in model can be limited to (OD-3: no Trial). */
export const AI_PLANS = ['STARTER', 'PRO', 'ENTERPRISE'] as const;
export type AiPlan = (typeof AI_PLANS)[number];

export const AI_PLAN_LABEL: Record<AiPlan, string> = { STARTER: 'Starter', PRO: 'Clinical Pro', ENTERPRISE: 'Enterprise' };

export function planLabel(plan: string): string {
  return AI_PLAN_LABEL[plan as AiPlan] ?? plan;
}

/** "All tenants" or "Clinical Pro, Enterprise" — the board's wording for `limitedToPlans`. */
export function availabilityLabel(limitedToPlans: readonly string[] | null | undefined): string {
  if (!limitedToPlans) return 'Not reported';
  return limitedToPlans.length === 0 ? 'All tenants' : AI_PLANS.filter((plan) => limitedToPlans.includes(plan)).map(planLabel).join(', ');
}

// ── Discover + register from a provider ─────────────────────────────────────────────────────────────

export interface DiscoveredProviderModel {
  id: string;
  status: 'registered' | 'discovered';
  /** False = registered, but the provider no longer lists it. */
  listed: boolean;
  modelId?: string;
}

export interface DiscoverProviderModelsResponse {
  ok: boolean;
  message: string;
  connectionId: string;
  service: string;
  slug: string;
  provider: string;
  providerType: string | null;
  models: DiscoveredProviderModel[];
}

export interface RegisterProviderModelEntry {
  wireModelId: string;
  name?: string;
  slug?: string;
  taskType?: string;
  contextLength?: number;
  capabilities?: { supportsStreaming?: boolean; supportsTools?: boolean; structuredOutput?: string; supportsVision?: boolean };
  limitedToPlans?: AiPlan[];
}

export interface RegisterFromProviderRequest {
  connectionId: string;
  models: RegisterProviderModelEntry[];
}

export interface RegisterFromProviderResponse {
  connectionId: string;
  models: AiModel[];
}

/** One id of a `409 MODEL_ALREADY_REGISTERED` — it lists EVERY clashing id, not just the first. */
export interface RegisterConflict {
  wireModelId: string;
  reason: 'already-registered' | 'slug-taken';
  modelId?: string;
  suggestedSlug?: string;
}

/** The provider's `/v1/models` listing, each id flagged registered or discovered. Pinned to the SYSTEM tier. */
export function discoverProviderModels(service: string, slug: string): Promise<DiscoverProviderModelsResponse> {
  return getJson(`admin/providers/${encodeURIComponent(service)}/${encodeURIComponent(slug)}/discover`, { tenantId: SYSTEM_TENANT_ID });
}

/** All rows or none (201). 400 `MODEL_CONTEXT_LENGTH_REQUIRED` · 409 `MODEL_ALREADY_REGISTERED` with `conflicts`. */
export function registerFromProvider(body: RegisterFromProviderRequest): Promise<RegisterFromProviderResponse> {
  return postJson('admin/ai-models/register-from-provider', body);
}

// ── Availability by plan (D-3) ───────────────────────────────────────────────────────────────────────

export interface AvailabilityImpact {
  /** Tenants whose plan loses the model. */
  tenantCount: number;
  /** Agents in those tenants bound to the model (selected or fallback). */
  agentCount: number;
  tenants: { id: string; name: string | null; plan: string }[];
  agents: { tenantId: string; id: string; name: string }[];
}

export interface ModelAvailabilityChange {
  modelId: string;
  slug: string;
  limitedToPlans: string[];
  previousLimitedToPlans: string[];
  /** Plans that could use the model before and cannot after. */
  losingPlans: string[];
  applied: boolean;
  version: number;
  impact: AvailabilityImpact;
}

/** The row's ETag, then `PATCH :id/availability` (If-Match required, 412 on drift). `dryRun` writes nothing. */
export async function changeModelAvailability(id: string, limitedToPlans: AiPlan[], dryRun: boolean): Promise<ModelAvailabilityChange> {
  const row: WithEtag<AiModel | null> = await getWithEtag(`admin/ai-models/${encodeURIComponent(id)}`);
  const etag = row.etag;
  if (!etag) throw new Error('The model could not be read, so its availability was not changed.');
  const { data } = await patchWithEtag<ModelAvailabilityChange>(
    `admin/ai-models/${encodeURIComponent(id)}/availability`,
    { limitedToPlans, dryRun, expectedVersion: versionFromEtag(etag) },
    etag,
  );
  return data;
}

// ── A tenant's switch-off of a built-in model (D-3) ──────────────────────────────────────────────────

export interface TenantAiOptOut {
  id: string | null;
  tenantId: string;
  modelId: string | null;
  connectionId: string | null;
  optedOut: boolean;
  updatedAt: string | null;
}

export function listTenantOptOuts(): Promise<TenantAiOptOut[]> {
  return getJson('admin/ai-models/opt-outs');
}

/** Exactly one of `modelId` / `connectionId`. 400 for a cloud provider; 403 for a platform admin acting for a tenant. */
export function setTenantOptOut(target: { modelId: string } | { connectionId: string }, optedOut: boolean): Promise<TenantAiOptOut> {
  return putJson('admin/ai-models/opt-outs', { ...target, optedOut });
}
