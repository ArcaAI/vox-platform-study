/**
 * TASK-1166 — the Register provider wizard's pure rules: what was chosen, the slug, how a test
 * result reads, and the requests a finished wizard sends. No React here, so each rule is tested on
 * its own.
 */

import type { ProviderTypeId } from '@arcaai/types';
import { DEFAULT_TASK_TYPE_BY_SERVICE, type RegisterProviderModelEntry, type TenantPlanValue } from '../api/provider-plane';
import {
  CONNECTION_SLUG_PATTERN,
  TENANT_SELF_HOST_PROVIDER_ID,
  isReservedConnectionSlug,
  type ProviderAuthMode,
  type ProviderService,
  type TestProviderConnectionRequest,
  type TestProviderConnectionResult,
  type UpsertProviderConnectionRequest,
} from '../api/types';
import { requiresContextLength, type CloudVendorId } from './provider-catalogue';

export type ProviderChoice = { kind: 'self-hosted'; type: ProviderTypeId } | { kind: 'cloud'; vendor: CloudVendorId };

/** Everything the Connect step collects. Kept whole when the person goes back (WCAG 3.3.7). */
export interface ConnectForm {
  name: string;
  slug: string;
  /** Set once the person edits the slug, so typing the name stops rewriting it. */
  slugTouched: boolean;
  baseUrl: string;
  authMode: ProviderAuthMode;
  apiKey: string;
  capabilities: ProviderService[];
  /** Cloud vendor fields that have a column (`region`, `apiVersion`, `deploymentName`) or live in `extraJson`. */
  fields: Record<string, string>;
  maxConcurrent: string;
  rpmLimit: string;
  tpmLimit: string;
  timeoutS: string;
}

export function emptyConnectForm(capabilities: ProviderService[]): ConnectForm {
  return {
    name: '',
    slug: '',
    slugTouched: false,
    baseUrl: '',
    authMode: 'bearer',
    apiKey: '',
    capabilities,
    fields: {},
    maxConcurrent: '',
    rpmLimit: '',
    tpmLimit: '',
    timeoutS: '',
  };
}

/** A slug from a display name: lowercase, dashes, the gateway's pattern (`^[a-z0-9][a-z0-9-]{1,62}$`). */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
}

/** Why a self-hosted slug cannot be saved, in words; `null` when it can. */
export function slugProblem(slug: string): string | null {
  if (!slug) return 'Enter a slug.';
  if (!CONNECTION_SLUG_PATTERN.test(slug)) return 'Use 2 to 63 lowercase letters, numbers and dashes, starting with a letter or number.';
  if (isReservedConnectionSlug(slug)) return `“${slug}” is reserved. Choose another slug.`;
  return null;
}

/** Why a base URL cannot be saved; `null` when it can. Built-in providers may use an in-cluster http address. */
export function baseUrlProblem(baseUrl: string): string | null {
  if (!baseUrl.trim()) return 'Enter the base URL.';
  try {
    const url = new URL(baseUrl.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Use an http:// or https:// address.';
    return null;
  } catch {
    return 'Enter a full address, for example https://lmstudio.hope.example:1234/v1.';
  }
}

/** How a test reads, in the states the boards draw. */
export type ProbeVerdict =
  | { state: 'connected'; models: string[]; message: string }
  | { state: 'no-model-list'; message: string }
  | { state: 'key-rejected'; message: string }
  | { state: 'unreachable'; message: string };

export function classifyProbe(result: TestProviderConnectionResult): ProbeVerdict {
  if (result.ok) {
    return result.discoveredModels && result.discoveredModels.length > 0
      ? { state: 'connected', models: result.discoveredModels, message: result.message }
      : { state: 'no-model-list', message: result.message };
  }
  if (/^Rejected/i.test(result.message) || /\b40[13]\b/.test(result.message)) return { state: 'key-rejected', message: result.message };
  return { state: 'unreachable', message: result.message };
}

/** The provider id a row is saved under: `openai-compatible` for every self-hosted type, the vendor otherwise. */
export function providerIdOf(choice: ProviderChoice): string {
  return choice.kind === 'self-hosted' ? TENANT_SELF_HOST_PROVIDER_ID : choice.vendor;
}

/** The slug a row is saved under: the chosen one for a self-hosted type; the vendor id for a cloud account (one row each). */
export function slugOf(choice: ProviderChoice, form: ConnectForm): string {
  return choice.kind === 'self-hosted' ? form.slug : choice.vendor;
}

const COLUMN_FIELDS = new Set(['region', 'apiVersion', 'deploymentName', 'baseUrl']);

function ceiling(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
}

/** The test probe's body: the entered values, never a stored one. */
export function testBodyOf(choice: ProviderChoice, form: ConnectForm): TestProviderConnectionRequest {
  const body: TestProviderConnectionRequest = { provider: providerIdOf(choice) };
  if (form.baseUrl.trim()) body.baseUrl = form.baseUrl.trim();
  if (form.apiKey && (choice.kind === 'cloud' || form.authMode === 'bearer')) body.apiKey = form.apiKey;
  if (choice.kind === 'self-hosted') body.authMode = form.authMode;
  for (const name of ['region', 'apiVersion', 'deploymentName'] as const) {
    const value = form.fields[name]?.trim();
    if (value) body[name] = value;
  }
  return body;
}

/** The PUT body of each capability row. */
export function upsertBodyOf(choice: ProviderChoice, form: ConnectForm): Omit<UpsertProviderConnectionRequest, 'expectedVersion'> {
  const extra: Record<string, unknown> = {};
  const body: Omit<UpsertProviderConnectionRequest, 'expectedVersion'> = {
    provider: providerIdOf(choice),
    name: form.name.trim() || null,
    enabled: true,
    maxConcurrent: ceiling(form.maxConcurrent),
    rpmLimit: ceiling(form.rpmLimit),
    tpmLimit: ceiling(form.tpmLimit),
    timeoutS: ceiling(form.timeoutS),
  };
  if (form.baseUrl.trim()) body.baseUrl = form.baseUrl.trim();
  if (choice.kind === 'self-hosted') {
    body.providerType = choice.type;
    extra.authMode = form.authMode;
    if (form.authMode === 'bearer' && form.apiKey) body.apiKey = form.apiKey;
  } else if (form.apiKey) {
    body.apiKey = form.apiKey;
  }
  for (const [name, value] of Object.entries(form.fields)) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (COLUMN_FIELDS.has(name)) (body as Record<string, unknown>)[name] = trimmed;
    else extra[name] = trimmed;
  }
  if (Object.keys(extra).length > 0) body.extraJson = extra;
  return body;
}

/** One model the person picked on the Register models step. */
export interface ModelPick {
  wireModelId: string;
  selected: boolean;
  service: ProviderService;
  contextLength: string;
}

/**
 * What a discovered id is, judged from the id alone (F-8). `malformed` ids (whitespace, or the `@?`
 * a server prints for a build it cannot name) are not offered; `embeddings` ids are shown for what they
 * are but not registered here (embeddings are provided by HOPE); everything else is a normal model.
 */
export function modelIdKind(id: string): 'malformed' | 'embeddings' | 'model' {
  if (/\s/.test(id) || id.includes('@?')) return 'malformed';
  if (/embed/i.test(id)) return 'embeddings';
  return 'model';
}

/** Why the picks cannot be registered; `null` when they can. */
export function picksProblem(type: ProviderTypeId | null, picks: readonly ModelPick[]): string | null {
  const selected = picks.filter((pick) => pick.selected);
  if (requiresContextLength(type)) {
    const missing = selected.find((pick) => !(Number(pick.contextLength) > 0));
    if (missing) return `Type the context length for ${missing.wireModelId}: this provider does not report it.`;
  }
  return null;
}

/** The register-from-provider entries, per capability (each capability is its own connection). */
export function registerEntriesByService(picks: readonly ModelPick[], plans: readonly TenantPlanValue[]): Map<ProviderService, RegisterProviderModelEntry[]> {
  const byService = new Map<ProviderService, RegisterProviderModelEntry[]>();
  for (const pick of picks) {
    if (!pick.selected) continue;
    const entry: RegisterProviderModelEntry = { wireModelId: pick.wireModelId };
    const taskType = DEFAULT_TASK_TYPE_BY_SERVICE[pick.service];
    if (taskType) entry.taskType = taskType;
    const contextLength = Number(pick.contextLength);
    if (contextLength > 0) entry.contextLength = Math.floor(contextLength);
    if (plans.length > 0) entry.limitedToPlans = [...plans];
    const list = byService.get(pick.service) ?? [];
    list.push(entry);
    byService.set(pick.service, list);
  }
  return byService;
}
