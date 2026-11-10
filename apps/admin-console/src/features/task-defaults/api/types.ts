/**
 * TASK-1166 (OD-4, OD-5, OD-6) — wire types for the Task defaults screen.
 *
 * Hand-declared at the BFF boundary (features never import server code or each other). They
 * mirror `AiRoutingPolicyResponse` (`packages/applications/src/services/ai-routing-policy/dto`).
 */

/** The three task keys a chain falls back to (OD-4). Embeddings is a read-only platform row. */
export const TASK_KEYS = ['text.generation', 'stt.transcribe', 'tts.synthesize'] as const;
export type TaskKey = (typeof TASK_KEYS)[number];

export interface TaskInfo {
  key: TaskKey;
  label: string;
  /** What the task is, in the words a tenant uses. */
  capability: string;
  /** `AiModel.taskType` a model must carry to serve the task (mirrors the gateway's own check). */
  modelType: string;
  /** The agent task whose agents use this default. */
  agentTask: 'TEXT_GENERATION' | 'SPEECH_TO_TEXT' | 'TEXT_TO_SPEECH';
}

export const TASKS: readonly TaskInfo[] = [
  { key: 'text.generation', label: 'Text generation', capability: 'LLM', modelType: 'TEXT_GENERATION', agentTask: 'TEXT_GENERATION' },
  { key: 'stt.transcribe', label: 'Speech-to-text', capability: 'Speech-to-text', modelType: 'AUTOMATIC_SPEECH_RECOGNITION', agentTask: 'SPEECH_TO_TEXT' },
  { key: 'tts.synthesize', label: 'Text-to-speech', capability: 'Text-to-speech', modelType: 'TEXT_TO_SPEECH', agentTask: 'TEXT_TO_SPEECH' },
];

export function taskInfo(key: string): TaskInfo | undefined {
  return TASKS.find((task) => task.key === key);
}

/** OD-5: a tier holds at most this many ordered defaults. */
export const MAX_TIER_CANDIDATES = 3;

/** The subset of an `AiRoutingPolicy` row this screen reads. */
export interface RoutingRow {
  id: string;
  tenantId: string;
  taskKey: string;
  displayName: string | null;
  providerConnectionId: string | null;
  modelId: string | null;
  isDefault: boolean;
  enabled: boolean;
  /** `DRAFT | ACTIVE | ARCHIVED`. */
  status: string;
  /** Lower serves first. */
  priority: number;
  policyVersion: number;
  /** OCC version; the `If-Match` token for activate and elect. */
  version: number;
  resourceStatus?: string;
}

/** One model a default may name, resolved from the model catalogue. */
export interface CandidateOption {
  modelId: string;
  providerConnectionId: string | null;
  /** "model · provider", what the row is named when authored. */
  label: string;
  modelName?: string;
  providerName?: string;
}

export type OrderedCandidate = CandidateOption;

/** The value a model `<select>` carries for one option. */
export function optionValue(option: Pick<CandidateOption, 'modelId' | 'providerConnectionId'>): string {
  return `${option.modelId}|${option.providerConnectionId ?? ''}`;
}

// ---- Ordered defaults of one tier (`admin/routing-policies/tasks/:taskKey/defaults`) -------------

/** `tenant` = the working tenant's own defaults; `system` = the platform defaults. */
export type DefaultsTier = 'tenant' | 'system';

/** `GET …/tasks/:taskKey/defaults` — one tier's live rows in serving order, plus its version. */
export interface TaskDefaults {
  tenantId: string;
  taskKey: string;
  tier: DefaultsTier;
  /** The tier version, sent back as `If-Match` on the replace. */
  version: number;
  candidates: RoutingRow[];
}

/** `PUT …/tasks/:taskKey/defaults` — the whole ordered list, replaced in one transaction. */
export interface ReplaceTaskDefaultsBody {
  tier: DefaultsTier;
  candidates: { modelId: string; providerConnectionId?: string; displayName?: string }[];
}

/** `GET admin/routing-policies/platform-defaults` — one platform default as a tenant may see it. */
export interface PlatformDefaultModel {
  position: number;
  modelId: string;
  modelSlug: string;
  modelName: string;
  provider: string | null;
  providerName: string | null;
}

export interface PlatformTaskDefaults {
  taskKey: string;
  models: PlatformDefaultModel[];
}

/** `GET admin/routing-policies/tenant-overrides` — customer tenants with a default of their own. */
export interface TenantOverrideCount {
  taskKey: string;
  tenantCount: number;
  tenantIds: string[];
}

/** `GET admin/routing-policies/platform-defaults-off` — tenants whose effective "follow platform defaults" is off. */
export interface PlatformDefaultsOff {
  taskKey: string;
  count: number;
  tenants: { id: string; name: string }[];
}

// ---- Retry budget (OD-6): `inference.retry.*`, tenant → platform --------------------------------

export const RETRY_KEYS = {
  batchRetries: 'inference.retry.maxRetries',
  liveRetries: 'inference.retry.live.maxRetries',
  batchBudgetMs: 'inference.retry.totalBudgetMs',
  liveBudgetMs: 'inference.retry.live.totalBudgetMs',
} as const;

export type RetryField = keyof typeof RETRY_KEYS;

export interface RetryBudget {
  batchRetries: number;
  liveRetries: number;
  batchBudgetMs: number;
  liveBudgetMs: number;
}

/** Defaults the settings registry declares, used only when a read returns nothing. */
export const RETRY_FALLBACK: RetryBudget = { batchRetries: 3, liveRetries: 1, batchBudgetMs: 600_000, liveBudgetMs: 8000 };

/** `GET admin/settings/registry/:key` — the fields this screen reads. */
export interface RegistrySettingValue {
  key: string;
  value: unknown;
  sourceScope: string;
  version?: number;
}

/** An agent as the "fallback off" count needs it. */
export interface AgentLite {
  id: string;
  slug: string;
  name: string;
  task: string;
  status: string;
  parameters: Record<string, unknown> | null;
}

// ---- Follow platform defaults (TASK-1168 OD-2): `inference.platformDefaults.*`, tenant → platform

/** The tenant-wide switch: may the platform default serve this tenant when its own choices fail. */
export const FOLLOW_PLATFORM_DEFAULTS_KEY = 'inference.platformDefaults.follow';

/** The per-task override of the tenant-wide switch. */
export const FOLLOW_OVERRIDE_KEYS: Record<TaskKey, string> = {
  'text.generation': 'inference.platformDefaults.followTextGeneration',
  'stt.transcribe': 'inference.platformDefaults.followSpeechToText',
  'tts.synthesize': 'inference.platformDefaults.followTextToSpeech',
};

/** `inherit` = the task follows the tenant-wide switch. */
export type FollowOverride = 'inherit' | 'on' | 'off';

export function isFollowOverride(value: unknown): value is FollowOverride {
  return value === 'inherit' || value === 'on' || value === 'off';
}

/** The effective value for one task: an `on`/`off` override wins, otherwise the tenant-wide switch. */
export function followsPlatformDefaults(follow: boolean, override: FollowOverride): boolean {
  return override === 'inherit' ? follow : override === 'on';
}
