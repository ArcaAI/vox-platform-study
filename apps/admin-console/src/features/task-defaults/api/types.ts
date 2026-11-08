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

/** `POST admin/routing-policies` — the subset this screen authors. */
export interface CreateRoutingRowRequest {
  taskKey: string;
  displayName?: string;
  providerConnectionId?: string;
  modelId: string;
  enabled: boolean;
  priority: number;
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
