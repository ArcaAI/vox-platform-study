/**
 * TASK-1166 — what a provider IS, in the Providers screens' own words (the vocabulary of the AI
 * Platform redesign contract: Provider · Built-in · Tenant endpoint / Your endpoint · Self-hosted ·
 * Cloud · LLM · Speech-to-text · Text-to-speech · Embeddings).
 *
 * The self-hosted provider TYPES and their behaviour flags come from `@arcaai/types`
 * (`PROVIDER_TYPES`, AC-A6) and nowhere else: this module only adds the words a person reads. The
 * label table is a `Record<ProviderTypeId, …>`, so a type added there fails the typecheck here until
 * it has a label. The cloud vendors are the `CLOUD_BYO_PROVIDERS` ids the gateway already declares.
 */

import {
  PROVIDER_TYPE_IDS,
  PROVIDER_TYPES,
  isProviderTypeId,
  providerTypeOfLegacyProvider,
  type ProviderTypeId,
} from '@arcaai/types';
import type { StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import { CLOUD_VENDOR_COPY, CLOUD_VENDOR_IDS, PROVIDER_TYPE_COPY, type CloudVendorId } from '@/shared/ai-platform/provider-types';
import { CLOUD_BYO_PROVIDERS, TENANT_SELF_HOST_PROVIDER_ID, connectionSlugOf, type ProviderConnection, type ProviderHealthStatus, type ProviderService } from '../api/types';

// ── Provider types (self-hosted) ─────────────────────────────────────────────

export { PROVIDER_TYPE_COPY, type ProviderTypeCopy } from '@/shared/ai-platform/provider-types';

/** Every self-hosted type, in the order `@arcaai/types` declares them. */
export const SELF_HOSTED_TYPES: readonly ProviderTypeId[] = PROVIDER_TYPE_IDS;

export function providerTypeLabel(type: ProviderTypeId): string {
  return PROVIDER_TYPE_COPY[type].label;
}

export function hasRuntimeTab(type: ProviderTypeId | null): boolean {
  return type !== null && PROVIDER_TYPES[type].hasRuntime;
}

export function requiresContextLength(type: ProviderTypeId | null): boolean {
  return type !== null && PROVIDER_TYPES[type].requiresContextLength;
}

// ── Cloud vendors ────────────────────────────────────────────────────────────

export { CLOUD_VENDOR_COPY, CLOUD_VENDOR_IDS, type CloudVendorId } from '@/shared/ai-platform/provider-types';

export function isCloudVendor(provider: string): provider is CloudVendorId {
  return (CLOUD_VENDOR_IDS as readonly string[]).includes(provider);
}

/** The capabilities a vendor account can serve — exactly the services whose BYO list names it. */
export function cloudVendorServices(vendor: CloudVendorId): ProviderService[] {
  return INFERENCE_CAPABILITIES.filter((service) => CLOUD_BYO_PROVIDERS[service].includes(vendor));
}

// ── Capabilities ─────────────────────────────────────────────────────────────

export const INFERENCE_CAPABILITIES = ['llm', 'stt', 'tts', 'embeddings'] as const satisfies readonly ProviderService[];
export type InferenceCapability = (typeof INFERENCE_CAPABILITIES)[number];

export const CAPABILITY_LABELS: Readonly<Record<InferenceCapability, string>> = {
  llm: 'LLM',
  stt: 'Speech-to-text',
  tts: 'Text-to-speech',
  embeddings: 'Embeddings',
};

/** The capabilities an OpenAI-compatible provider may serve. Embeddings stay platform engines (AC-A5). */
export const SELF_HOSTED_CAPABILITIES = ['llm', 'stt', 'tts'] as const satisfies readonly InferenceCapability[];

export function capabilityLabel(service: ProviderService): string {
  return (CAPABILITY_LABELS as Record<string, string>)[service] ?? service;
}

// ── One row → its type, kind and label ───────────────────────────────────────

import { providerKindOf, type ProviderKind } from '@/shared/ai-platform/provider-types';

export { providerKindOf, type ProviderKind };

/** The provider type a row is presented as: stored, or derived from a legacy engine id; `null` for anything else. */
export function providerTypeOf(row: Pick<ProviderConnection, 'provider' | 'providerType'>): ProviderTypeId | null {
  if (row.providerType && isProviderTypeId(row.providerType)) return row.providerType;
  if (row.provider === TENANT_SELF_HOST_PROVIDER_ID) return 'custom';
  return providerTypeOfLegacyProvider(row.provider);
}

/** Platform-run providers that are neither a type nor a vendor (in-process TTS, the embeddings server). */
const OTHER_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  'tei-embed': 'TEI embeddings',
  kokoro: 'Kokoro',
  indic_parler: 'Indic Parler',
  indic_f5: 'Indic F5',
  'azure-speech': 'Azure Speech',
  sarvam: 'Sarvam',
  'azure-foundry': 'Azure AI Foundry',
};

/** The type word shown under a provider's name ("LM Studio", "Azure OpenAI", …). */
export function providerTypeLabelOf(row: Pick<ProviderConnection, 'provider' | 'providerType'>): string {
  const type = providerTypeOf(row);
  if (type) return providerTypeLabel(type);
  if (isCloudVendor(row.provider)) return CLOUD_VENDOR_COPY[row.provider].label;
  return OTHER_PROVIDER_LABELS[row.provider] ?? row.provider;
}

// ── Status words ─────────────────────────────────────────────────────────────

export type ProviderStatusKey = 'healthy' | 'degraded' | 'unreachable' | 'not-tested' | 'off' | 'suspended';

export const PROVIDER_STATUS: Readonly<Record<ProviderStatusKey, { label: string; role: StatusColorRole }>> = {
  healthy: { label: 'Healthy', role: 'success' },
  degraded: { label: 'Degraded', role: 'warning' },
  unreachable: { label: 'Unreachable', role: 'destructive' },
  'not-tested': { label: 'Not tested', role: 'neutral' },
  off: { label: 'Off', role: 'neutral' },
  suspended: { label: 'Suspended', role: 'destructive' },
};

const HEALTH_TO_STATUS: Readonly<Record<ProviderHealthStatus, ProviderStatusKey>> = {
  HEALTHY: 'healthy',
  DEGRADED: 'degraded',
  UNREACHABLE: 'unreachable',
  NOT_TESTED: 'not-tested',
};

/** Suspended beats Off beats the measured health: a stopped provider is not "Healthy". */
export function providerStatusOf(row: Pick<ProviderConnection, 'enabled' | 'healthStatus' | 'governance'>): ProviderStatusKey {
  if (row.governance?.state === 'SUSPENDED') return 'suspended';
  if (!row.enabled) return 'off';
  return HEALTH_TO_STATUS[row.healthStatus ?? 'NOT_TESTED'] ?? 'not-tested';
}

const STATUS_SEVERITY: readonly ProviderStatusKey[] = ['suspended', 'unreachable', 'degraded', 'not-tested', 'healthy', 'off'];

// ── Rows → providers ─────────────────────────────────────────────────────────

/**
 * One provider as a person sees it. The gateway stores ONE connection row per capability, all
 * sharing a slug (an endpoint serving LLM and Speech-to-text is two rows, `llm/<slug>` and
 * `stt/<slug>`), so the screens group rows by slug.
 */
export interface ProviderGroup {
  /** The route id: the slug the rows share. */
  id: string;
  slug: string;
  name: string;
  provider: string;
  providerType: ProviderTypeId | null;
  typeLabel: string;
  kind: ProviderKind;
  capabilities: ProviderService[];
  rows: ProviderConnection[];
  status: ProviderStatusKey;
  /**
   * Set when the capabilities of one provider disagree (one unreachable, another healthy): the status is
   * then Degraded and this says why, per capability, without naming a host ("LLM unreachable, Speech-to-text healthy").
   */
  capabilityDetail: string | null;
  healthCheckedAt: string | null;
  baseUrl: string | null;
  hasKey: boolean;
  keyVersion: number | null;
  enabled: boolean;
  /** Platform-managed (shown read-only to a tenant). */
  managedBy?: 'platform';
  modelCount: number | null;
  tenantId: string;
}

function latest(a: string | null, b: string | null | undefined): string | null {
  if (!b) return a;
  if (!a) return b;
  return a > b ? a : b;
}

export function groupProviders(rows: readonly ProviderConnection[]): ProviderGroup[] {
  const groups = new Map<string, ProviderConnection[]>();
  for (const row of rows) {
    if (row.provider === 'built-in') continue; // a classification row with no address: nothing to show
    const key = `${row.tenantId}\u0000${connectionSlugOf(row)}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return [...groups.values()].map((list) => {
    const order = (service: ProviderService) => {
      const index = (INFERENCE_CAPABILITIES as readonly string[]).indexOf(service);
      return index === -1 ? 99 : index;
    };
    const sorted = [...list].sort((a, b) => order(a.service) - order(b.service));
    const first = sorted[0]!;
    const statuses = sorted.map(providerStatusOf);
    const anyEnabled = sorted.some((row) => row.enabled);
    const live = sorted.filter((row) => row.enabled && providerStatusOf(row) !== 'suspended');
    const liveStatuses = live.map(providerStatusOf);
    // One capability down while another answers is not "Unreachable": the provider is partly working.
    const mixed = liveStatuses.includes('unreachable') && liveStatuses.includes('healthy');
    const capabilityDetail = mixed ? live.map((row) => `${capabilityLabel(row.service)} ${PROVIDER_STATUS[providerStatusOf(row)].label.toLowerCase()}`).join(', ') : null;
    const status: ProviderStatusKey = mixed
      ? 'degraded'
      : anyEnabled
        ? (STATUS_SEVERITY.find((key) => key !== 'off' && statuses.includes(key)) ?? 'off')
        : statuses.includes('suspended')
          ? 'suspended'
          : 'off';
    const counts = sorted.map((row) => row.modelCount).filter((count): count is number => typeof count === 'number');
    return {
      id: connectionSlugOf(first),
      slug: connectionSlugOf(first),
      name: sorted.find((row) => row.name)?.name ?? providerTypeLabelOf(first),
      provider: first.provider,
      providerType: providerTypeOf(first),
      typeLabel: providerTypeLabelOf(first),
      kind: providerKindOf(first),
      capabilities: sorted.map((row) => row.service),
      rows: sorted,
      status,
      capabilityDetail,
      healthCheckedAt: sorted.reduce<string | null>((acc, row) => latest(acc, row.healthCheckedAt), null),
      baseUrl: sorted.find((row) => row.baseUrl)?.baseUrl ?? null,
      hasKey: sorted.some((row) => row.hasKey),
      keyVersion: sorted.find((row) => row.keyVersion !== null)?.keyVersion ?? null,
      enabled: anyEnabled,
      managedBy: first.managedBy,
      modelCount: counts.length > 0 ? counts.reduce((sum, count) => sum + count, 0) : null,
      tenantId: first.tenantId,
    } satisfies ProviderGroup;
  });
}

/** The fields of a shared provider-directory entry the merge needs (Overview reads the directory, not the connection rows). */
export interface DirectoryEntryLike {
  id: string;
  service: string;
  slug: string;
  provider: string;
  providerType: string | null;
  name: string;
  healthStatus: string;
  healthCheckedAt: string | null;
  enabled: boolean;
  suspended: boolean;
  tenantId: string;
  modelCount: number | null;
}

/** The same one-row-per-provider merge as `groupProviders`, for directory entries — never a second derivation. */
export function groupDirectoryEntries(entries: readonly DirectoryEntryLike[]): ProviderGroup[] {
  return groupProviders(
    entries.map(
      (entry) =>
        ({
          id: entry.id,
          tenantId: entry.tenantId,
          service: entry.service,
          provider: entry.provider,
          providerType: entry.providerType,
          slug: entry.slug,
          name: entry.name,
          baseUrl: null,
          hasKey: false,
          keyVersion: null,
          enabled: entry.enabled,
          healthStatus: entry.healthStatus,
          healthCheckedAt: entry.healthCheckedAt,
          governance: entry.suspended ? { state: 'SUSPENDED' } : null,
          modelCount: entry.modelCount,
        }) as unknown as ProviderConnection,
    ),
  );
}

/**
 * Find the provider a route id names. The id is a slug or one of its connection ids; a legacy engine route (`lm-studio` from
 * `/ai-services/lm-studio`) also matches the engine row presented as that type, whatever spelling
 * the row was stored under (`lmstudio`).
 */
export function findProviderGroup(groups: readonly ProviderGroup[], id: string): ProviderGroup | undefined {
  const direct = groups.find((group) => group.id === id);
  if (direct) return direct;
  // Other AI Platform screens (Overview, Inference activity) link with a connection id.
  const byConnection = groups.find((group) => group.rows.some((row) => row.id === id));
  if (byConnection) return byConnection;
  const type = providerTypeOfLegacyProvider(id);
  if (!type) return undefined;
  return groups.find((group) => (PROVIDER_TYPES[type].legacyProviderIds as readonly string[]).includes(group.provider));
}

/** The host of a base URL, for a list cell ("vllm.hope.example"). */
export function hostOf(baseUrl: string | null): string | null {
  if (!baseUrl) return null;
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** A provider detail route. A tenant endpoint opened by the platform carries its tenant. */
export function providerHref(id: string, tenantId?: string): string {
  const path = `/ai-providers/${encodeURIComponent(id)}`;
  return tenantId ? `${path}?tenantId=${encodeURIComponent(tenantId)}` : path;
}

/** The masked key, as every screen shows it: never a value. */
export function maskedKey(hasKey: boolean, keyVersion: number | null): string {
  if (!hasKey) return 'No key';
  return keyVersion !== null ? `Stored · version ${keyVersion}` : 'Stored';
}
