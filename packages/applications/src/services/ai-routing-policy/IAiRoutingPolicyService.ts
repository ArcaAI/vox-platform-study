import type { AiModelEntity, AiRoutingPolicyEntity } from '@arcaai/domains';
import {
  AiRoutingPolicyResponse,
  CreateAiRoutingPolicyRequest,
  EffectiveRoutingPolicyResponse,
  PlatformTaskDefaultsResponse,
  ReplaceTaskDefaultsRequest,
  TaskDefaultOverrideCountResponse,
  PlatformDefaultsOffResponse,
  TaskDefaultsResponse,
  TaskDefaultTier,
  UpdateAiRoutingPolicyRequest,
} from './dto';
import type { ModelGateCheck } from '../ai-model/model-availability';
import { RoutingRequestContext } from './routing-policy.contract';
import { ProviderConfigurationExport } from './provider-configuration';

/** What a caller may tell the resolver about the request it is routing. */
export interface ResolveRoutingOptions extends RoutingRequestContext {
  /**
   * A provider the CALLER named explicitly. Under the default
   * `explicitProvider.mode = STRICT` this closes the fallback chain outright:
   * if the named provider cannot serve, the answer is a `provider_unavailable`
   * rejection, never a substitution
   */
  explicitProvider?: string | null;
  /**
   * Per-request opt-in to fallbacks, honoured ONLY under
   * `STRICT_UNLESS_OPTED_IN`. It can never widen the three hard gates.
   */
  allowFallbacks?: boolean;
  /**
   * The router's live circuit view — providers it has ejected ( Health
   * is MEASURED where the calls are made, so it is supplied here rather than
   * re-derived; without it a candidate is judged available whenever its
   * credential resolves.
   */
  unhealthyProviders?: string[];
}

/**
 * finding F-32 — a workflow node's `providerConfigRef`, as the routing plane sees it.
 *
 * Exactly one field is meaningful, which is the node schema's own rule (`agenticNodeConfigProblems`
 * enforces it at authoring time). Both are optional here because this type describes what a caller
 * READ off a graph, and a graph that failed that rule must still get an answer rather than a throw.
 */
export interface GenerationCapabilitySelector {
  readonly routingPolicyId?: string | null;
  readonly taskKey?: string | null;
}

/** What the resolved provider configuration says about generation tuning. */
export interface ResolvedGenerationCapabilities {
  /**
   * How to NAME the configuration in an author-facing message — the display name, else
   * `taskKey (revision N)`, with the resolved model slug appended. Falls back to naming the
   * unresolved reference itself, so a message is always actionable.
   */
  readonly label: string;
  /**
   * The declared set, or `undefined` when nothing declared one.
   *
   * `undefined` is UNKNOWN and NOT "supports nothing" — the distinction is the whole severity
   * split in `hyperparameterCapabilityProblems`, and collapsing it would turn every unprofiled
   * configuration into a publish-blocking error.
   */
  readonly supportedGenerationParams?: readonly string[];
}

/** How `resolveDefault` reads the two tiers. Both default to the ordinary cascade. */
export interface ResolveDefaultOptions {
  /**
   * Read the SYSTEM tier only — for the SUPER_ADMIN-only task keys (`nlp.*`,
   * `harness.*`, `guardrail.*`) whose tenant rows never win at runtime. The
   * tenant tier is not consulted, so it also cannot VETO.
   */
  systemOnly?: boolean;
  /**
   * Read the target tenant's OWN rows only, never widening — the "raw editable
   * row" read behind `getRow`. A parked election still vetoes here: the tenant
   * tier IS the answer under this option, so a refusal must surface as one.
   */
  noWiden?: boolean;
}

/** TASK-1166 OD-5 — the per-tier cap on ordered task defaults. */
export const TASK_DEFAULTS_PER_TIER = 3;

/** TASK-1166 OD-5 — which tier `resolveOrderedDefaults` reads, and how many models at most. */
export interface ResolveOrderedDefaultsOptions {
  tier: 'tenant' | 'system';
  /** At most this many models; capped at {@link TASK_DEFAULTS_PER_TIER}. */
  limit?: number;
}

/** TASK-1166 OD-5 — one tier's live task defaults, in serving order. */
export interface OrderedTaskDefaults {
  source: 'tenant' | 'system' | null;
  models: AiModelEntity[];
}

/**
 * TASK-862 — the answer to "which provider configuration serves NON-AGENT task
 * X for tenant T right now": the ELECTED default (`isDefault`) of the winning
 * tier, and the catalogue model its FK names.
 *
 * This is the ONE resolution every non-agent caller and every
 * former `AiTaskDefault` reader stand on. `source` names the tier that won;
 * `policy` is null when neither tier holds a live configuration; `model` is
 * null when the row names no ENABLED catalogue model.
 */
export interface ResolvedTaskDefault {
  tenantId: string;
  taskKey: string;
  source: 'tenant' | 'system' | null;
  policy: AiRoutingPolicyEntity | null;
  model: AiModelEntity | null;
}

/**
 * The provider ROUTING POLICY plane
 *
 * WHICH candidates serve a task, in what order, which one is the elected
 * default, and what may happen when the first one fails.
 *
 * ## — this plane ABSORBED `AiTaskDefault`
 *
 * One row is ONE PROVIDER CONFIGURATION for one `(tenant, taskKey)`: a real FK
 * to `AiProviderConnection` (where a provider lives + how to authenticate) and
 * a real FK to `AiModel` (the catalogue). Many rows may exist per selection;
 * they form the ordered chain, and EXACTLY ONE may carry `isDefault` — enforced
 * by a partial unique index in the database, keyed on `taskKey` and NOT
 * `taskKind` (F-26). (`AiRuntimeProfile` was retired by TASK-862: connection
 * ceilings moved to `AiProviderConnection`, hyper-parameters to the Agent.)
 *
 * OD-3 explicitly reverses ruling that `AiTaskDefault` survives.
 *
 * ## Two audiences, two rules
 *
 * WRITES are SUPER-ADMIN-ONLY, enforced imperatively (403). The owner
 * requirement is that "default routing and failover policies MUST be managed by
 * the platform super admin"; a tenant expresses itself through its own
 * `AiProviderConnection` rows (BYO keys) and through a tenant-scoped policy row
 * a super admin authors on its behalf.
 *
 * READS resolve tenant → SYSTEM, TWO tiers. `50000000-…` ("Global") is a
 * CUSTOMER tenant — the platform-admin playground — and never appears in the
 * cascade at any point.
 */
export interface IAiRoutingPolicyService {
  /** Every revision owned by one tenant, newest authored revision first. */
  list(tenantId: string, taskKey?: string): Promise<AiRoutingPolicyResponse[]>;

  /**
   * ELECT this configuration as the default for its
   * `(tenant, taskKey)`.
   *
   * ATOMIC: the incumbent is unset and the successor set inside ONE
   * transaction, so the selection is never left without a default — which
   * matters because selection is `failMode: closed`, so that window would be an
   * outage rather than a degraded state. The partial unique index is what makes
   * concurrent elections safe: one commits, the other is refused by the
   * database.
   *
   * Idempotent — re-electing the current default returns 200 and writes nothing.
   */
  setDefault(id: string, tenantId: string, expectedVersion?: number): Promise<AiRoutingPolicyResponse>;

  /**
   * COPY a configuration from one tenant to another the actor also
   * administers.
   *
   * **No credential is copied.** The copy re-points at the TARGET tenant's own
   * connection for the same `(service, provider)` through the standard cascade;
   * a target with no such row lands with a NULL connection and must supply one
   * (or inherit SYSTEM's). It always lands DRAFT and NOT default, because
   * promotion offers a configuration — it does not switch a tenant's traffic.
   */
  promote(id: string, sourceTenantId: string, targetTenantId: string): Promise<AiRoutingPolicyResponse>;

  /**
   * EXPORT configurations as portable JSON.
   *
   * The artifact carries NO credential material and no characters of any key —
   * only a `credentialRef` LOCATOR naming which secret an importing operator
   * must supply. Enforced at runtime by `assertNoSecretMaterial` over the
   * finished structure, and asserted by test.
   */
  exportConfigurations(tenantId: string, taskKeys?: string[]): Promise<ProviderConfigurationExport>;

  /**
   * IMPORT an artifact into a tenant.
   *
   * Rows land DRAFT and NOT default. Models are matched by SLUG on the two-tier
   * cascade (a slug that resolves to nothing is SKIPPED, never guessed);
   * connections are matched by `(service, provider)` against the target's own
   * rows. `requiresCredential` reports the locators the operator still has to
   * supply, so a missing key is stated at import time rather than discovered as
   * a 503.
   */
  importConfigurations(
    tenantId: string,
    artifact: ProviderConfigurationExport,
  ): Promise<{ imported: number; skipped: number; requiresCredential: string[] }>;

  /** One revision by id. A row outside `tenantId` is a 404, never a 403. */
  getById(id: string, tenantId: string): Promise<AiRoutingPolicyResponse>;

  /**
   * TASK-862 — the elected default for a NON-AGENT task on the house cascade
   * (tenant → SYSTEM, widening only on absence). Replaced the retired
   * `AiTaskDefaultService.getEffective` (TASK-881) as the one "default model for task X"
   * resolution; agents (TASK-863) bind a model directly and never come here.
   *
   * TASK-872 — widening on ABSENCE means exactly that. A tenant whose own
   * elected row is PARKED (`resourceStatus: DISABLED`, or `enabled: false`) has
   * expressed the third state of the platform's three-state rule — a VETO — and
   * this method throws {@link TaskSelectionVetoedError} instead of falling
   * through to SYSTEM. Callers fail closed on it; none should catch it to
   * substitute a value.
   *
   * @throws TaskSelectionVetoedError when the tenant has disabled its own
   * elected configuration for `taskKey`.
   */
  resolveDefault(tenantId: string, taskKey: string, options?: ResolveDefaultOptions): Promise<ResolvedTaskDefault>;

  /**
   * TASK-1188 C-5 — the `platform-task` gate a SYSTEM-only election's resolver holds: engine
   * registration and health only, its reads pinned to the SYSTEM scope. Optional so a fake that
   * predates it keeps its shape; the production service always implements it. A fake WITHOUT it, or
   * an unwired engine registry, FAILS CLOSED: `platformTaskVerdicts` answers 503
   * `ELIGIBILITY_GATE_UNAVAILABLE` (TASK-1188 Phase 2 follow-up), never "admit everything".
   */
  openPlatformTaskGate?(): Promise<ModelGateCheck | null>;

  /**
   * TASK-1166 OD-5 — EVERY live row of ONE tier for `taskKey`, as the inference chain's task
   * defaults: the elected default first, then by `priority` (ascending), one entry per model, only
   * ENABLED models, at most {@link TASK_DEFAULTS_PER_TIER}. The tenant tier never widens, and a
   * parked election with nothing live is a veto ({@link TaskSelectionVetoedError}), exactly as
   * `resolveDefault(…, { noWiden: true })`.
   */
  resolveOrderedDefaults(tenantId: string, taskKey: string, options: ResolveOrderedDefaultsOptions): Promise<OrderedTaskDefaults>;

  /**
   * Resolve what actually serves `(tenantId, taskKey)` right now: the winning
   * policy, its primary candidate, the ALREADY-GATED fallback chain, every
   * candidate the gates refused with its reason, and a machine-readable
   * rejection when nothing may serve.
   */
  getEffective(tenantId: string, taskKey: string, options?: ResolveRoutingOptions): Promise<EffectiveRoutingPolicyResponse>;

  /**
   * finding F-32 — which generation hyper-parameters the configuration a node binds to
   * accepts, for the workflow publish gate.
   *
   * Resolves through the SAME two-tier cascade as everything else on this plane, and never
   * throws: an unresolvable reference answers `supportedGenerationParams: undefined` (UNKNOWN),
   * because a capability question must not be what fails a publish.
   */
  resolveGenerationCapabilities(tenantId: string, selector: GenerationCapabilitySelector): Promise<ResolvedGenerationCapabilities>;

  /** Author a new DRAFT revision. SUPER_ADMIN only. */
  create(tenantId: string, dto: CreateAiRoutingPolicyRequest): Promise<AiRoutingPolicyResponse>;

  /**
   * Compare-and-set an existing revision. SUPER_ADMIN only. A DRAFT is fully
   * editable; an ACTIVE or ARCHIVED revision accepts `killSwitch` alone, so a
   * rollback target can never be rewritten under the auditor's feet
   */
  update(id: string, tenantId: string, dto: UpdateAiRoutingPolicyRequest): Promise<AiRoutingPolicyResponse>;

  /**
   * Promote a DRAFT to ACTIVE, archiving the revision it supersedes and
   * stamping `supersedesVersion` + `activatedAt`. SUPER_ADMIN only. This is the
   * moment PHI may start reaching a different vendor, so it is a transition of
   * its own rather than a `status` field on an update body.
   */
  activate(id: string, tenantId: string, expectedVersion?: number): Promise<AiRoutingPolicyResponse>;

  /** Soft-delete a revision. SUPER_ADMIN only. */
  deleteById(id: string, tenantId: string): Promise<AiRoutingPolicyResponse>;

  /**
   * TASK-1166 — one tier's live task defaults for `taskKey`, in serving order, with the tier
   * `version` the replace takes as `If-Match`. `tier: 'system'` reads the platform default and is
   * platform-admin only; `tier: 'tenant'` reads `tenantId` under the same rule as `list`.
   */
  getTaskDefaults(tenantId: string, taskKey: string, tier: TaskDefaultTier): Promise<TaskDefaultsResponse>;

  /**
   * TASK-1166 — REPLACE one tier's ordered task defaults in ONE transaction: every live ACTIVE row of
   * the tier is archived and the candidates are written as ACTIVE rows, `priority` = position, the
   * first elected. A failure anywhere rolls the whole replace back. `dto.expectedVersion` must equal
   * the tier version (412 otherwise). The SYSTEM tier is platform-admin only.
   */
  replaceTaskDefaults(tenantId: string, taskKey: string, dto: ReplaceTaskDefaultsRequest): Promise<TaskDefaultsResponse>;

  /**
   * TASK-1166 — the platform defaults of the tenant-electable task keys as a tenant may see them:
   * model and provider NAMES in serving order, never a connection id, URL or credential. Read-only;
   * it grants nothing on the SYSTEM rows themselves.
   */
  getPlatformTaskDefaults(): Promise<PlatformTaskDefaultsResponse[]>;

  /**
   * TASK-1166 — per task key, how many customer tenants hold a live default of their own. ONE
   * grouped query across tenants; platform-admin only.
   */
  countTenantOverrides(): Promise<TaskDefaultOverrideCountResponse[]>;

  /**
   * TASK-1168 (AC-10) — per task, the customer tenants whose effective "follow platform defaults" is
   * off. Two reads across all tenants; platform-admin only.
   */
  listPlatformDefaultsOff(): Promise<PlatformDefaultsOffResponse[]>;
}

export const IAiRoutingPolicyService = Symbol('IAiRoutingPolicyService');
