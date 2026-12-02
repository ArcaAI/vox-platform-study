import type { ListParams } from '@/shared/api';

export const aiModelKeys = {
  root: ['ai-models'] as const,
  /** Un-paginated GET /admin/ai-models (all rows). */
  all: () => [...aiModelKeys.root, 'all'] as const,
  list: (params?: ListParams) => [...aiModelKeys.root, 'list', params ?? {}] as const,
  detail: (id: string) => [...aiModelKeys.root, 'detail', id] as const,
  bySlug: (slug: string) => [...aiModelKeys.root, 'slug', slug] as const,
  /** Live merge view, keyed per provider filter. */
  discovery: (provider?: string) => [...aiModelKeys.root, 'discovery', provider ?? 'all'] as const,
  /** Download job state, per model. */
  download: (id: string) => [...aiModelKeys.root, 'download', id] as const,
  /** Hugging Face Hub preview for a repo id (+ revision). */
  hubPreview: (repoId: string, revision?: string) => [...aiModelKeys.root, 'hub-preview', repoId, revision ?? ''] as const,
  /** Who still references a model — read by the Unregister dialog. */
  usage: (id: string) => [...aiModelKeys.root, 'usage', id] as const,
  /** Live lifecycle of ONE model (the drawer's Status section) — its own key so polling never touches the OCC read. */
  lifecycle: (id: string) => [...aiModelKeys.root, 'lifecycle', id] as const,
  /** Read-only status of the SYSTEM `model-registry`/`s3` provider connection. */
  modelRegistryConnection: () => [...aiModelKeys.root, 'model-registry-connection'] as const,
  /** Read-only SYSTEM connections of one capability (the Cloud provider tab's "is there a platform key" check). */
  platformConnections: (service: string) => [...aiModelKeys.root, 'platform-connections', service] as const,
  /** `GET admin/ai-models/access` — what the caller may do; shared by every consumer. */
  access: () => [...aiModelKeys.root, 'access'] as const,
  /** Read-only registry view (non-managers). */
  registry: (params?: ListParams) => [...aiModelKeys.root, 'registry', params ?? {}] as const,
  /** Publisher jobs (the Download jobs drawer). */
  jobs: () => [...aiModelKeys.root, 'jobs'] as const,
  /** Bucket-path preview for the Local tab. */
  localPreview: (path: string) => [...aiModelKeys.root, 'local-preview', path] as const,
  /** The most recent inventory report (written by the run mutation, read by the unregistered panel). */
  inventory: () => [...aiModelKeys.root, 'inventory'] as const,
  /** TASK-1166 — a platform provider's `/v1/models` listing (the register drawer). */
  providerDiscovery: (service: string, slug: string) => [...aiModelKeys.root, 'provider-discovery', service, slug] as const,
  /** TASK-1166 — the caller tenant's switched-off built-in models and providers. */
  optOuts: () => [...aiModelKeys.root, 'opt-outs'] as const,
  /** TASK-1166 — one model's availability impact for a candidate plan set (dry run). */
  availabilityImpact: (id: string, plans: readonly string[], tenants?: readonly string[]) =>
    [...aiModelKeys.root, 'availability-impact', id, [...plans].sort().join(','), tenants === undefined ? '*' : [...tenants].sort().join(',')] as const,
  /** TASK-1166 — one model's last-7-days usage (inference activity summary). */
  usage7d: (model: string) => [...aiModelKeys.root, 'usage-7d', model] as const,
};
