/**
 * TASK-1005 §13 L-RUI — wire types for the catalogue-first model-residency
 * screen.
 *
 * `ModelResidencyCatalogueResponse` mirrors
 * `tests/contracts/model-residency-catalogue.fixture.json`
 * (`GET admin/model-residency/catalogue`) — the gateway lane (L-RCAT) builds
 * that route against the SAME pinned fixture, so this file tracks it rather
 * than the other way around.
 *
 * Actions (load, unload, keep-policy create/update) still go through the
 * routes in `tests/contracts/model-residency-admin.fixture.json`. The
 * async-load request/response shapes, the LM Studio options type, the house
 * error-body decoder and the operation-poll types are declared ONCE in
 * `@/shared/residency` — `features/inference-engines`'s LM Studio drawer
 * starts a load through the SAME gateway endpoint — and consumed here
 * directly (features never import each other — rule 07).
 */

export type ModelResidencyMode = 'shadow' | 'enforce';

/** `AiModel.servedBy`, normalised. Fixed rendering order: stt, stt-worker, lm-studio, nlp, tts (TASK-1055 wave 3). */
export type ResidencyServiceId = 'stt' | 'stt-worker' | 'lm-studio' | 'nlp' | 'tts';

export type ResidencyRunsOn = 'gpu' | 'cpu';

/** `unknown` (TASK-1094 M13) = the service's host agent did not answer — nothing is known, which is not "not loaded". */
export type ResidencyModelStatus = 'loaded' | 'loading' | 'unloading' | 'not_loaded' | 'failed' | 'unknown';

/** Why a load failed (TASK-1019) — present while `status` is `failed`. `at` is null when the source carries no time. */
export interface ResidencyLoadError {
  code: string;
  message: string;
  at: string | null;
}

/** `measured` is a live NVML/allocator or agent-reported figure; `catalogue` is the registry
 *  estimate; `unknown` means neither is available. Never present an estimate as an observation. */
export type ResidencySizeSource = 'measured' | 'catalogue' | 'unknown';

export type ResidencyUseRole = 'primary' | 'fallback' | 'routing' | 'pipeline_stage' | 'workflow_node';

/** TASK-1051 — `remote` (cloud API) and `builtin` (compiled into a library) hold no memory; render "Not applicable", never "failed". */
export type ResidencyModelKind = 'resident' | 'remote' | 'builtin';

/** TASK-1051 — a device's per-model bytes: `estimated` is the catalogue size or a split model's per-card share. */
export type ResidencyDeviceBytesSource = 'measured' | 'estimated' | 'unknown';

export type ResidencyKeepPolicyKind = 'always' | 'warm' | 'on_demand';

/** Which tier decided the keep policy — an explicit `ModelResidencyPolicy` row, the implicit
 *  "this backs the live consultation path" rule, or the service default (rule 00 §Configuration Principles). */
export type ResidencyKeepPolicySource = 'policy' | 'implicit-live-path' | 'default';

export type ResidencyAction = 'load' | 'unload' | 'reload' | 'edit_policy';

export interface ResidencyFreshness {
  /** Age of the OLDEST service report, measured from `oldestReportAt` (TASK-1051 — the agent's clock, not the fetch). */
  maxAgeSeconds: number;
  /** Services whose last agent report is older than `maxAgeSeconds`. */
  staleServices: string[];
  /** TASK-1051 — null when no service has reported yet. */
  oldestReportAt: string | null;
}

/** One model's slice of a device (the GPU summary card's "models on this card" list). */
export interface ResidencyDeviceModelRef {
  service: string;
  modelRef: string;
  name: string;
  bytes: number | null;
  bytesSource: ResidencyDeviceBytesSource;
}

/** One GPU (or CPU budget) the controller places models on. */
export interface ResidencyDevice {
  id: string;
  kind: ResidencyRunsOn;
  label: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  /** TASK-1051 — null when DCGM reports nothing usable: render "n/a", never 0. */
  utilisationPercent: number | null;
  headroomPercent: number;
  /** TASK-1051 — `totalBytes × headroomPercent / 100`. */
  headroomBytes: number;
  /** TASK-1051 — `freeBytes < headroomBytes`. */
  overHeadroom: boolean;
  /** TASK-1051 — sum of `models[].bytes`. */
  attributedBytes: number;
  /** TASK-1051 — `usedBytes − attributedBytes` (CUDA contexts, other pods on the card). */
  unattributedBytes: number;
  models: ResidencyDeviceModelRef[];
}

export interface ResidencySize {
  bytes: number | null;
  source: ResidencySizeSource;
}

/** Live footprint of a LOADED model instance — null while `status !== 'loaded'`. */
export interface ResidencyLiveState {
  device: string;
  instance: string;
  bytes: number | null;
  bytesSource: ResidencySizeSource;
  inFlight: number;
  /** From Prometheus; may be null while unresolved. */
  requestsPerMin: number | null;
  p50LatencyMs: number | null;
  loadedAt: string | null;
  lastUsedAt: string | null;
  /** TASK-1084 — an OPERATOR pin is held on the running service (distinct from a keep-policy `always`). Absent from a gateway that predates TASK-1084. */
  adminPinned?: boolean;
  /** TASK-1084 — when the service says that pin lapses (ISO); null = it has no expiry (held until released or the model unloads). */
  pinExpiresAt?: string | null;
  /** TASK-1055 — bytes per card as the service measured them (LM Studio splits a model). */
  deviceBytes?: Array<{ device: string; bytes: number }>;
  /** TASK-1055 — LM Studio only: the config the instance was actually loaded with. */
  loadConfig?: ResidencyLoadConfig | null;
}

/** TASK-1055 — LM Studio load config as reported by the engine (prefills Reload with options). */
export interface ResidencyLoadConfig {
  contextLength: number | null;
  parallel: number | null;
  flashAttention: boolean | null;
  kvCacheQuantK: string | null;
  kvCacheQuantV: string | null;
  /** `gpu<N>` when pinned to one card, `multi` when split. */
  device: string | null;
}

/**
 * One consumer of the model — an agent (primary/fallback) or an
 * `AiRoutingPolicy` candidate (role `routing`, e.g. guardrail/NLP/judge).
 * `agentSlug`/`agentName` are null for a routing-policy consumer: there is no
 * agent, only the policy's task — render the task and the role label
 * ("Routing policy"), never a blank or literal "null".
 */
export interface ResidencyUse {
  tenantId: string;
  tenantName: string;
  agentSlug: string | null;
  agentName: string | null;
  task: string;
  role: ResidencyUseRole;
  liveConsultation: boolean;
}

/** TASK-1051 — every kind of consumer, counted (the drawer's "why it is pinned" tiles). */
export interface ResidencyConsumerCounts {
  agents: number;
  fallbacks: number;
  routingPolicies: number;
  pipelineStages: number;
  workflowNodes: number;
}

export interface ResidencyUsage {
  agentCount: number;
  tenantCount: number;
  liveConsultation: boolean;
  uses: ResidencyUse[];
  consumers: ResidencyConsumerCounts;
}

/** TASK-1051 — a catalogue row an unmatched runtime instance could be. */
export interface ResidencyRuntimeKeyCandidate {
  aiModelId: string;
  name: string;
  slug: string;
  strength: 'strong' | 'weak';
  reason: string;
}

/** TASK-1051 — how the row is tied to what the service reports. */
export interface ResidencyIdentity {
  matched: boolean;
  runtimeKeys: string[];
  /** The key the service reported for the resident instance; null when not resident. */
  reportedKey: string | null;
  /** Only on an unmatched resident row, best first. */
  candidates: ResidencyRuntimeKeyCandidate[];
}

export interface ResidencyKeepPolicy {
  kind: ResidencyKeepPolicyKind;
  /** Plain-language label, e.g. "Always loaded" — render this, never `kind`. */
  label: string;
  reason: string;
  source: ResidencyKeepPolicySource;
  policyId: string | null;
  policyVersion: number | null;
  idleTtlSeconds: number | null;
}

/**
 * One row of a service section. A model that is RESIDENT but not in the
 * `AiModel` catalogue (started outside the platform's own bookkeeping, or a
 * stale pod) carries `aiModelId`/`slug`/`format: null` — it has no usage, no
 * keep policy to edit and no drawer to open; the row falls back to showing
 * `modelRef` as its name (see `service-section.tsx`).
 */
export interface ResidencyCatalogueModel {
  aiModelId: string | null;
  name: string;
  /** TASK-1051 */
  kind: ResidencyModelKind;
  slug: string | null;
  modelRef: string;
  format: string | null;
  status: ResidencyModelStatus;
  /** Set only while `status` is `failed`; absent from a gateway that predates TASK-1019. */
  error?: ResidencyLoadError | null;
  size: ResidencySize;
  /** TASK-1051 — what a load reserves (measured, else catalogue × 1.2); null = no size, a load needs force. */
  budgetBytes: number | null;
  /** TASK-1051 */
  identity: ResidencyIdentity;
  /** Estimated (or measured) seconds to load, when known. */
  loadSeconds: number | null;
  residency: ResidencyLiveState | null;
  usage: ResidencyUsage;
  keepPolicy: ResidencyKeepPolicy;
  /** What the UI may offer for this row right now (empty while loading/unloading). */
  actions: ResidencyAction[];
  /**
   * TASK-1055 — present only while `actions` offers `load` and the catalogue row alone says the load
   * cannot succeed (an stt stage model, an unpublished or uncalibrated entailment scorer, a guard
   * runtime nlp does not have). The gateway's own refusal words; render them, never re-derive.
   */
  loadBlockedReason?: string | null;
}

export interface ResidencyServiceGroup {
  service: string;
  /** Plain-language section title, e.g. "Speech-to-text — live sessions" — render this, never `service`. */
  label: string;
  runsOn: ResidencyRunsOn;
  /** False for a service with no control API (e.g. `stt-worker`, which only exposes Prometheus
   *  metrics) — its rows carry no `load`/`unload`/`reload` in `actions`; hide the action buttons
   *  rather than rendering ones that would 404. */
  controllable: boolean;
  /** Whether the LAST probe of this service succeeded — for `stt-worker` that means Prometheus
   *  answered, since it has no control API of its own to probe. */
  reachable: boolean;
  loadedCount: number;
  models: ResidencyCatalogueModel[];
}

/** A shadow-mode suggestion, already rewritten server-side as one plain sentence. */
export interface ResidencySuggestion {
  /** Stable for the standing recommendation — what dismiss takes. */
  id: string;
  /** Last confirmed. */
  at: string;
  /** TASK-1051 */
  firstSeenAt: string;
  /** TASK-1051 — ticks that re-confirmed it. */
  repeats: number;
  /** TASK-1051 — `idle_ttl_expired | promotion_rate | live_path_pin | make_room | admission_rejected`. */
  reason: string;
  text: string;
  action: string;
  service: string;
  modelRef: string;
  applied: boolean;
}

/** TASK-1060 — CPU workload names: the residency services plus the gateway and the "everything else" remainder. */
export type ResidencyCpuServiceName = ResidencyServiceId | 'gateway' | 'other';

/** TASK-1060 — the host node's memory and CPU. */
export interface ResidencyCpuNode {
  label: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  headroomPercent: number;
  headroomBytes: number;
  overHeadroom: boolean;
  cpuCores: number | null;
  /** 0..100; null = not reported. */
  utilisationPercent: number | null;
}

/** TASK-1060 — one service's slice of host memory and CPU. */
export interface ResidencyCpuService {
  service: ResidencyCpuServiceName;
  label: string;
  memoryBytes: number | null;
  memoryLimitBytes: number | null;
  cpuCores: number | null;
  cpuRequestCores: number | null;
  cpuLimitCores: number | null;
  models: ResidencyDeviceModelRef[];
  attributedBytes: number;
  unattributedBytes: number;
}

/** TASK-1060 — CPU & host memory summary (null on the catalogue when no host metrics are reported). */
export interface ResidencyCpuSummary {
  source: 'prometheus' | 'agents';
  node: ResidencyCpuNode;
  services: ResidencyCpuService[];
  /** Kernel/system remainder of `node.usedBytes`. */
  unattributedBytes: number;
}

/** GET admin/model-residency/catalogue */
export interface ModelResidencyCatalogueResponse {
  mode: ModelResidencyMode;
  reportedAt: string;
  freshness: ResidencyFreshness;
  devices: ResidencyDevice[];
  /** TASK-1060 — host CPU & memory; null when no host metrics are reported. */
  cpu: ResidencyCpuSummary | null;
  services: ResidencyServiceGroup[];
  suggestions: ResidencySuggestion[];
}

/** TASK-1051 — POST admin/model-residency/load/preview (body = the load request): a dry run, changes nothing. */
export interface ResidencyPreviewModel {
  service: string;
  modelRef: string;
  name: string;
  bytes: number | null;
  reason: string;
}

export interface ModelResidencyLoadPreview {
  service: string;
  modelRef: string;
  device: string | null;
  needBytes: number | null;
  needSource: ResidencySizeSource;
  freeBytes: number | null;
  headroomBytes: number | null;
  unattributedBytes: number | null;
  shortfallBytes: number;
  fits: boolean;
  refusal: 'NO_SIZE' | 'OVER_BUDGET' | 'ALREADY_LOADED' | 'LOAD_IN_PROGRESS' | 'IN_FLIGHT' | null;
  /** ON_DEMAND resident models on the same device, largest first. */
  evictable: ResidencyPreviewModel[];
  /** Pinned resident models on the same device — shown, never offered. */
  pinned: ResidencyPreviewModel[];
  /** TASK-1055 — every device the model could go to, best first (empty for a single-device service). */
  candidates: ResidencyPlacementCandidate[];
  /** TASK-1055 — the most suitable device (fits with most room; else smallest shortfall). */
  suggestedDevice: string | null;
  suggestionReason: string | null;
}

/** TASK-1055 — one device judged with the same admission arithmetic as the chosen one. */
export interface ResidencyPlacementCandidate {
  device: string;
  label: string;
  totalBytes: number | null;
  freeBytes: number | null;
  headroomBytes: number | null;
  /** Free minus headroom minus the need; negative = short. */
  remainingBytes: number | null;
  shortfallBytes: number;
  fits: boolean;
  /** Need > free memory: refused even with force (OD-5). */
  exceedsDevice: boolean;
  livePathModels: number;
  evictable: ResidencyPreviewModel[];
}

/** TASK-1051 — POST admin/model-residency/links */
export interface LinkRuntimeKeyRequest {
  service: string;
  runtimeKey: string;
  aiModelId: string;
}

export interface LinkRuntimeKeyResponse {
  aiModelId: string;
  service: string;
  runtimeKeys: string[];
}

/** TASK-1051 — POST admin/model-residency/suggestions/:id/dismiss */
export interface DismissSuggestionResponse {
  id: string;
  dismissed: boolean;
}

/** PUT admin/model-residency/pins (TASK-1005; first console caller TASK-1051) */
export interface PinModelRequest {
  service: string;
  modelRef: string;
  pinned: boolean;
  ttlSeconds?: number | null;
}

/** TASK-1051 — GET admin/model-residency/readiness */
export type ReadinessCheckId =
  | 'shadow_review_recorded'
  | 'instances_matched'
  | 'gpus_inside_headroom'
  | 'shared_decision_state'
  | 'shadow_days'
  | 'usage_complete'
  | 'unmeasured_budgeted'
  | 'actions_audited';

export interface ModelResidencyReadiness {
  mode: ModelResidencyMode;
  passed: number;
  total: number;
  checks: Array<{ id: ReadinessCheckId; title: string; passed: boolean; detail: string }>;
  shadow: { since: string; loads: number; unloads: number; refusedOverBudget: number; duplicateLoads: number };
}

/** POST admin/model-residency/unload */
export interface UnloadModelRequest {
  service: string;
  modelRef: string;
  force?: boolean;
  /** TASK-1055 (OD-2) — required for a live-path model. */
  reason?: string | null;
  /** TASK-1055 — unload only the copy on this device. */
  device?: string | null;
}

export interface UnloadModelResponse {
  outcome: 'unloaded';
  service: string;
  modelRef: string;
}

/** Keep-policy write plane (`ModelResidencyPolicy` row). Scoped to what the drawer's plain-radio
 *  editor edits — class + idle TTL; priority/maxInstances/preferredDevice keep their server defaults. */
export type ResidencyPolicyClass = 'PINNED' | 'WARM' | 'ON_DEMAND';

export interface CreatePolicyRequest {
  aiModelId: string;
  service: string;
  class: ResidencyPolicyClass;
  idleTtlSeconds?: number | null;
}

export type UpdatePolicyRequest = Partial<Pick<CreatePolicyRequest, 'class' | 'idleTtlSeconds'>>;

/** `ModelResidencyPolicy` row (`POST/PATCH admin/model-residency/policies`). */
export interface ResidencyPolicy {
  id: string;
  aiModelId: string;
  service: string;
  class: ResidencyPolicyClass;
  idleTtlSeconds: number | null;
  priority: number;
  maxInstances: number;
  preferredDevice: string | null;
  _version: number;
  updatedAt: string;
  updatedBy: string | null;
}

export {
  asModelResidencyConflict,
  residencyErrorMessage,
  type LmStudioResidencyLoadOptions,
  type LoadModelResidencyRequest,
  type LoadModelResidencyResponse,
  type ModelResidencyConflict,
  type ModelResidencyErrorCode,
  type ModelResidencyOperation,
  type ModelResidencyOperationError,
  type ModelResidencyOperationStatus,
  type ResidencyConflictCandidate,
} from '@/shared/residency';

// ── TASK-1084 — GET admin/model-residency/history ──────────────────────────

export type ResidencyHistoryActorKind = 'user' | 'service_account' | 'system';

export interface ResidencyHistoryActor {
  kind: ResidencyHistoryActorKind;
  id: string | null;
  displayName: string | null;
}

/** One audited residency action; `reason` is the operator's text, verbatim. */
export interface ResidencyHistoryEntry {
  id: string;
  at: string;
  actor: ResidencyHistoryActor;
  /** The audit record's action, e.g. `model-residency.load.succeeded`. */
  action: string;
  service: string | null;
  modelKey: string | null;
  device: string | null;
  reason: string | null;
  /** `accepted | succeeded | failed | unloaded | not_loaded | applied | linked | already_linked | dismissed`. */
  outcome: string;
  /** Why it failed, in the engine's words. */
  detail: string | null;
  durationMs: number | null;
  operationId: string | null;
}

export interface ResidencyHistoryPage {
  data: ResidencyHistoryEntry[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

export interface ResidencyHistoryQuery {
  service: string;
  modelKey: string;
  cursor?: string;
  limit?: number;
}

// ── TASK-1164 lane C — vLLM residency (`admin/model-residency/vllm*`) ───────
// Mirrors `packages/applications/src/services/model-residency/dto/vllm-residency.dto.ts`.
// DECLARATIVE: load / pin / unload write the pool's `pins` / `evict`; replicas converge on
// their next heartbeat (≤ 10 s) and report it through `GET vllm`.

/** Where one model stands on one replica, from its last heartbeat. `reloading` = re-warming to a new shape (TASK-1165). */
export type VllmReplicaStatus = 'loaded' | 'loading' | 'unloading' | 'reloading' | 'absent';

/** `unavailable` = Redis could not be read: replica state is UNKNOWN, never "absent". */
export type VllmHeartbeat = 'live' | 'unavailable';

/** TASK-1165 C-3 — an engine's size. `null` fields are left to the engine default. */
export interface VllmEngineShape {
  vramGiB: number;
  maxNumSeqs: number | null;
  enforceEager: boolean | null;
}

export interface VllmLoadedEngine {
  runtimeKey: string;
  slug: string;
  kind: string;
  vramGiB: number;
  pinned: boolean;
  inFlight: number;
  loadSeconds: number;
  /** The shape the engine was BUILT with; null on heartbeat v1. */
  shape: VllmEngineShape | null;
}

/** TASK-1165 C-3 — the card a replica runs on (NVML). */
export interface VllmReplicaGpu {
  index: number;
  uuid: string;
  name: string;
  totalMiB: number;
  usedMiB: number;
  freeMiB: number;
}

/** TASK-1165 C-3 — an engine being re-warmed (drain, rebuild, swap). */
export interface VllmReloadingEngine {
  runtimeKey: string;
  slug: string;
  fromShape: VllmEngineShape;
  toShape: VllmEngineShape;
}

export interface VllmReplica {
  pod: string;
  /** Heartbeat schema: 1 (TASK-1164) or 2 (TASK-1165). */
  schemaVersion: number;
  acceptedKinds: string[];
  maxResident: number;
  vramBudgetGiB: number;
  /** GiB the replica holds or is about to hold (resident + releasing + loading). */
  residentGiB: number;
  loaded: VllmLoadedEngine[];
  loading: string[];
  unloading: string[];
  /** The card this replica runs on; null on heartbeat v1 or without NVML. */
  gpu: VllmReplicaGpu | null;
  reloading: VllmReloadingEngine[];
}

export interface VllmReplicaModelStatus {
  pod: string;
  status: VllmReplicaStatus;
}

/** TASK-1165 AC-4 — a model on one replica: its status plus the shape that replica BUILT it with. */
export interface VllmPoolModelReplicaStatus extends VllmReplicaModelStatus {
  /** null when not resident or the replica runs heartbeat v1. */
  builtShape: VllmEngineShape | null;
  /** Whether the built shape is the desired one; null when unknown. */
  shapeCurrent: boolean | null;
}

export interface VllmPoolModel {
  modelRef: string;
  aiModelId: string | null;
  pinned: boolean;
  evicted: boolean;
  /** The shape the catalogue row asks for; null when the row is missing or not servable. */
  desiredShape: VllmEngineShape | null;
  replicas: VllmPoolModelReplicaStatus[];
}

export interface VllmPoolResidency {
  pool: string;
  acceptedKinds: string[];
  vramBudgetGiB: number;
  maxResidentEngines: number;
  pins: string[];
  evict: string[];
  /** Every replica with a live heartbeat. */
  replicas: VllmReplica[];
  /** Every pinned, evicted or resident model of the pool, per replica. */
  models: VllmPoolModel[];
}

export interface VllmCardPool {
  pool: string;
  /** Replicas `vllm.placement` puts on the card. */
  replicas: number;
  vramBudgetGiB: number;
}

export interface VllmCardReplica {
  pool: string;
  pod: string;
  residentGiB: number;
}

/** TASK-1165 AC-1 — one GPU: DCGM's reading joined with the vllm replicas whose heartbeat names it. */
export interface VllmGpuCard {
  /** Physical index, the one `vllm.placement` pins by. */
  index: number;
  uuid: string | null;
  name: string;
  /** `heartbeat` = only a replica reports this card; other use is unknown. */
  source: 'dcgm' | 'heartbeat';
  totalMiB: number;
  usedMiB: number;
  freeMiB: number;
  pools: VllmCardPool[];
  replicas: VllmCardReplica[];
  vllmResidentMiB: number;
  /** Current use by non-vLLM workloads; null without DCGM. */
  otherWorkloadsMiB: number | null;
  /** Observed 24 h peak of non-vLLM workloads; null without DCGM. */
  otherWorkloadsPeakMiB24h: number | null;
}

export interface VllmResidencyView {
  heartbeat: VllmHeartbeat;
  heartbeatTtlSeconds: number;
  /** TASK-1165 — whether DCGM per-card readings were available. */
  dcgm: 'live' | 'unavailable';
  /** TASK-1165 — the GiB kept free per card in capacity checks. */
  headroomGiB: number;
  /** TASK-1165 — every GPU with its vLLM pools and replicas and its other workloads. */
  cards: VllmGpuCard[];
  pools: VllmPoolResidency[];
}

export interface VllmResidencyLoadRequest {
  modelRef: string;
  /** Absent = the one pool that accepts the model's kind (400 `POOL_REQUIRED` if several do). */
  pool?: string;
  reason?: string;
}

export interface VllmResidencyUnloadRequest {
  modelRef: string;
  pool?: string;
  /** Unload a PINNED model (409 `ENGINE_PINNED` otherwise); the pin is removed in the same write. */
  force?: boolean;
  reason?: string;
}

export interface VllmResidencyPinRequest {
  modelRef: string;
  pool?: string;
  /** `true` = load and keep resident; `false` = drop the pin only (the engine stays until LRU evicts it). */
  pinned: boolean;
}

export type VllmResidencyOutcome = 'pinned' | 'already_pinned' | 'unpinned' | 'not_pinned' | 'evicted' | 'already_evicted';

export interface VllmResidencyChangeResponse {
  outcome: VllmResidencyOutcome;
  /** The pool the write landed on (resolved by the gateway when the request named none). */
  pool: string;
  modelRef: string;
  pins: string[];
  evict: string[];
  heartbeat: VllmHeartbeat;
  replicas: VllmReplicaModelStatus[];
}

// ── TASK-1165 lane C — pools, capacity and placement ─────────────────────────
// Mirrors `dto/vllm-pools.dto.ts`, `dto/vllm-capacity.dto.ts` and `vllm-placement/dto/vllm-placement.dto.ts`.

export interface VllmPoolUpsertRequest {
  acceptedKinds: string[];
  vramBudgetGiB: number;
  maxResidentEngines: number;
  /** Apply even when a placed card cannot be measured (audited); never waives GPU_CAPACITY_EXCEEDED. */
  force?: boolean;
  reason?: string;
}

export type VllmCapacityCheck = 'checked' | 'not_required' | 'forced';

export interface VllmPoolChangeResponse {
  outcome: 'created' | 'updated' | 'deleted';
  pool: string;
  config: {
    acceptedKinds: string[];
    vramBudgetGiB: number;
    maxResidentEngines: number;
    pins: string[];
    evict: string[];
    inflightFactor: number | null;
  } | null;
  capacity: VllmCapacityCheck;
  checkedGpus: number[];
  unavailableGpus: number[];
}

/** One card of a 409 `GPU_CAPACITY_EXCEEDED` body (`cards[]`). */
export interface VllmGpuCapacityOverrun {
  gpu: number;
  uuid: string | null;
  name: string;
  totalGiB: number;
  poolsGiB: number;
  pools: VllmCardPool[];
  otherWorkloadsPeakGiB: number;
  headroomGiB: number;
  requiredGiB: number;
  overByGiB: number;
}

export interface VllmPlacementInstance {
  gpu: number;
  replicas: number;
}

/** `{<pool>: {instances: [{gpu, replicas}]}}` (C-4). */
export type VllmPlacementConfig = Record<string, { instances: VllmPlacementInstance[] }>;

export type VllmPlacementStatusValue = 'requested' | 'committed' | 'merged' | 'synced' | 'running' | 'failed';

export interface VllmPlacementRequest {
  requestId: string;
  status: VllmPlacementStatusValue;
  requestedAt: string;
  requestedBy: string | null;
  updatedAt: string | null;
  reason: string | null;
  env: string | null;
  branch: string | null;
  commitSha: string | null;
  mergeRequestIid: number | null;
  mergeRequestUrl: string | null;
  autoMergeSet: boolean;
  mergeCommitSha: string | null;
  placement: VllmPlacementConfig | null;
  failureReason: string | null;
}

/**
 * TASK-1165 lane T — the SYSTEM `deployment/gitlab` provider connection the placement commits
 * through: token stored, enabled, and where it points. The token itself is never returned.
 */
export interface VllmPlacementCredential {
  configured: boolean;
  enabled: boolean;
  baseUrl: string | null;
  project: string | null;
  env: string | null;
}

export interface VllmPlacementView {
  placement: VllmPlacementConfig;
  /** Only these pools may be placed (each has a Service in the repo base). */
  servicePools: string[];
  /** The deployment-repo connection (Platform credentials → Deployment repository (GitLab)). */
  credential: VllmPlacementCredential;
  /** The last placement request, its status refreshed on read. */
  request: VllmPlacementRequest | null;
  statusSource: 'heartbeats';
}

export interface VllmPlacementUpdateRequest {
  placement: VllmPlacementConfig;
  force?: boolean;
  reason?: string;
}

export interface VllmPlacementApplyResponse {
  /** `unchanged` = the repo already holds this placement; nothing committed. */
  outcome: 'requested' | 'unchanged';
  request: VllmPlacementRequest | null;
  capacity: VllmCapacityCheck;
  checkedGpus: number[];
  unavailableGpus: number[];
  actions: { action: 'create' | 'update' | 'delete'; filePath: string }[];
  keptFiles: string[];
}
