import type { BaseResource, VersionedResource } from '@/shared/api';

/** Commercial plan (TenantPlan enum on the gateway). */
export type TenantPlan = 'ENTERPRISE' | 'PRO' | 'STARTER';

/** GET /admin/tenants[...] rows (TenantResponse). */
export interface Tenant extends VersionedResource {
  name: string;
  key: string;
  description?: string;
  plan: TenantPlan | null;
  tags: string[];
}

export interface CreateTenantRequest {
  name: string;
  /** Optional — auto-generated from `name` when omitted. */
  key?: string;
  description?: string;
  plan?: TenantPlan;
  tags?: string[];
}

/** The tenant's initial TENANT_ADMIN, for POST /admin/tenants/provision. */
export type ProvisionTenantAdmin = { mode: 'existing'; userId: string } | { mode: 'new-local'; email: string; username?: string; password: string };

export interface ProvisionTenantRequest {
  tenantName: string;
  /** Optional — auto-generated from `tenantName` when omitted. */
  tenantKey?: string;
  plan?: TenantPlan;
  admin: ProvisionTenantAdmin;
}

/** POST /admin/tenants/provision response (TenantProvisionResponse). */
export interface TenantProvisionResult {
  tenant: Tenant;
  adminUserId: string;
  tenantKey: string;
}

/** PATCH /admin/tenants/:id body (expectedVersion is added by the client). */
export interface UpdateTenantRequest {
  name?: string;
  key?: string;
  description?: string;
  resourceStatus?: 'ENABLED' | 'DISABLED';
  plan?: TenantPlan;
}

/** GET /admin/tenants/:id/usage (TenantUsageResponse). */
export interface TenantUsage {
  totalUsers: number;
  totalDepartments: number;
  totalPromptTemplates: number;
  storageUsedBytes: number;
  storageQuotaBytes: number | null;
  transcriptionMinutes: number;
  summaries24h: number;
  totalConsultations: number;
}

/**
 * TASK-959 — the per-class storage split, read off `GET admin/usage/summary`
 * (`UsageSummaryResponse.storage`). A LOCAL, narrower mirror (rule 13 —
 * features never import one another; `features/consumption-cost` declares
 * the same shape for its own screen) since this tab reads only the storage
 * block and nothing else off that response.
 */
export interface TenantStorageSnapshot {
  mediaGb: string;
  textGb: string;
  claimCheckGb: string;
  totalGb: string;
  /** When the snapshot was taken (end of the UTC day it measured), ISO-8601. */
  asOf: string;
}

/** GET /admin/tenants/configs/:identifier rows (TenantConfigResponse). */
export interface TenantConfig extends BaseResource {
  name: string;
  description?: string | null;
  key: string;
  defaultValue?: string | null;
  value: string;
  dataType: string;
  namespace?: string | null;
  tenantId: string;
  tenantCode?: string | null;
  /** Locked platform-owned default — super-admin-only write. */
  locked?: boolean;
  version: number;
}

/** One row of the bulk PATCH /admin/tenants/configs/:identifier body. */
export interface UpdateTenantConfigItem {
  id: string;
  value: string;
  description?: string;
  /** Per-row OCC token — the bulk update is all-or-nothing on drift (412). */
  expectedVersion: number;
}

/**
 * GET/PUT /admin/tenant-frontend-config (TenantFrontendConfigResponse).
 *
 * Capture policy only: TASK-883 retired the client-AI switches (`asrModel` /
 * `noiseCancel` / `vad` / `voiceEnrollment` / `diarization`) — the browser
 * never runs a model.
 */
export interface TenantFrontendConfig {
  id: string;
  tenantId: string;
  captureRawAudio: boolean;
  /** Server-computed platform capability; disables the toggle when false. */
  platformRawCaptureCapable: boolean;
  transcriptionMode: 'LOCAL' | 'BACKEND';
  transcriptionModeLocked: boolean;
  captureMode?: 'RAW' | 'PROCESSED' | null;
  configJson?: Record<string, unknown> | null;
  resourceStatus?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** PUT /admin/tenant-frontend-config body (upsert; all fields optional). */
export interface UpsertTenantFrontendConfigRequest {
  captureRawAudio?: boolean;
  transcriptionMode?: 'LOCAL' | 'BACKEND';
  transcriptionModeLocked?: boolean;
  captureMode?: 'RAW' | 'PROCESSED' | null;
  configJson?: Record<string, unknown> | null;
  /** OCC token for updates of an existing row (omit on first upsert). */
  expectedVersion?: number;
}

// ── Reference-set sync (TASK-890 §3.4; TASK-1188 J4) ──────────────────────────────────────────────

export type ReferenceSetSyncMode = 'missing-only' | 'refresh-locked';

export interface ReferenceSetKindOutcome {
  added: number;
  skipped: number;
  failed: number;
}

/** TASK-1188 J4 — one copied agent bound (selected model or fallback) to a model the tenant may not use. */
export interface ReferenceSetModelFlag {
  agentSlug: string;
  modelSlug: string;
  binding: 'primary' | 'fallback';
  /** The gate reason, e.g. `NOT_PUBLISHED`, `NOT_IN_PLAN`. */
  reason: string;
}

/** `POST admin/tenants/:id/reference-set/sync` → what the run did, per kind. */
export interface ReferenceSetSummary {
  tenantId: string;
  mode: ReferenceSetSyncMode;
  kinds: Record<string, ReferenceSetKindOutcome>;
  warnings: string[];
  /** Absent from a gateway older than TASK-1188 J4: read as none. */
  modelFlags?: ReferenceSetModelFlag[];
}
