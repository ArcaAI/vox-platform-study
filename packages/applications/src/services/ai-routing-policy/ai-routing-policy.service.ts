import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { fallbackOnNotFound, isNotFoundError, warnAndFallback } from '../../common/swallow-policy';
import { ClsService } from 'nestjs-cls';
import { ArgumentInvalidException, OptimisticConcurrencyException } from '@arcaai/exceptions';
import {
  AiExplicitProviderMode,
  AiModelEntity,
  AiModelRepository,
  AiProviderConnectionRepository,
  AiRoutingPolicyEntity,
  AiRoutingPolicyEntityMapper,
  AiRoutingPolicyFactory,
  AiRoutingPolicyRepository,
  AiRoutingPolicyStatus,
  CoreDatabaseService,
  CoreUnitOfWorkService,
  InferenceEngineRepository,
  JsonValue,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  TenantRepository,
} from '@arcaai/domains';
import { modelAllowedForTier, modelTierForPlan } from '../entitlements/model-access';
import { BaseService } from '../../common';
import { isSuperAdmin } from '../../common/tenant-guards';
import { IActiveUserContext } from '../../interfaces';
import {
  AI_TASK_KEYS,
  AI_TASK_KIND_BY_TASK_KEY,
  AI_TASK_MODEL_TASK_TYPES,
  AiTaskKey,
  GUARDRAIL_CONTROL_MANAGED_BY,
  GUARDRAIL_CONTROL_TASK_PREFIX,
  TENANT_ELECTABLE_TASK_KEYS,
  isTenantElectableTaskKey,
} from './constants';
import { assertRoutingModelServesJudgeLane } from './judge-lane-capability';
import { EligibilityGateUnavailableException, EngineServingReader, TenantModelGate, type ModelGateCheck } from '../ai-model/model-availability';
import { IProviderConnectionService, ProviderService } from '../ai-provider-connection/IProviderConnectionService';
import {
  GenerationCapabilitySelector,
  IAiRoutingPolicyService,
  OrderedTaskDefaults,
  ResolveDefaultOptions,
  ResolveOrderedDefaultsOptions,
  ResolveRoutingOptions,
  TASK_DEFAULTS_PER_TIER,
  ResolvedGenerationCapabilities,
  ResolvedTaskDefault,
} from './IAiRoutingPolicyService';
import { AiRoutingPolicyDtoMapper } from './ai-routing-policy.dto.mapper';
import { PLATFORM_DEFAULTS_KEYS, computePlatformDefaultsOff } from './platform-defaults-off';
import { TaskSelectionVetoedError } from './task-selection-veto';
import {
  AiRoutingPolicyResponse,
  CreateAiRoutingPolicyRequest,
  EffectiveRoutingPolicyResponse,
  PlatformTaskDefaultModel,
  PlatformTaskDefaultsResponse,
  ReplaceTaskDefaultsRequest,
  TaskDefaultOverrideCountResponse,
  PlatformDefaultsOffResponse,
  TaskDefaultsResponse,
  TaskDefaultTier,
  UpdateAiRoutingPolicyRequest,
} from './dto';
import { FundedCandidate, RoutingHopRejection, evaluateHop } from './routing-gates';
import {
  RoutingCandidate,
  RoutingFallbackContract,
  matchSpecificity,
  matchesRequest,
  parseCandidates,
  parseFallback,
  parseMatch,
} from './routing-policy.contract';
import {
  ConfigurationRefs,
  EXPORT_NOTICE,
  ExportedProviderConfiguration,
  ProviderConfigurationExport,
  ProviderConfigurationRow,
  assertNoSecretMaterial,
  rowToCandidate,
  toExportedConfiguration,
} from './provider-configuration';

/** Models a HOPE service runs in-process carry this provider id and no connection. */
const IN_PROCESS_PROVIDER = 'built-in';

/**
 * The capability discriminator a routing candidate's `connectionRef` resolves
 * under. This plane routes LLM traffic (`taskKey` is `text.*`), and `llm` is
 * the `AiProviderConnection.service` value for that capability — a DOMAIN fact
 * fixed by the connection model's own key, not a tunable. The provider name,
 * endpoint, region, model and credential all still come from configuration.
 */
const ROUTING_CONNECTION_SERVICE: ProviderService = 'llm';

/**
 * Is this row SERVABLE? The two ways an administrator parks a configuration —
 * soft-disabling the record (`resourceStatus`) and clearing the candidate's own
 * `enabled` switch — mean the same thing to a resolver, so they are asked once,
 * here, rather than re-spelled at each call site.
 *
 * It mirrors `AiRoutingPolicyRepository.findCandidates`' default WHERE clause on
 * purpose: `resolveDefault` reads with `includeParked` and re-applies the filter
 * in memory, so the two must agree on what "live" means or the veto would fire
 * on rows the database would have served.
 */
function isLiveRow(row: AiRoutingPolicyEntity): boolean {
  return row.resourceStatus === ResourceStatusType.ENABLED && row.enabled === true;
}

/**
 * TASK-1166 — the OCC token of one tier's task defaults: 1 + the sum of `_version` over EVERY row
 * of the (tenant, taskKey), DELETED ones included. Rows are never hard-deleted and every write
 * (create, update, soft-delete, the default clear) raises some row's `_version` or adds a row, so the
 * sum only ever grows: no sequence of writes can bring it back to a value a client already holds.
 * The `1 +` keeps it a positive integer (the ETag interceptor ignores 0) when no row exists yet.
 */
function tierVersion(rows: readonly AiRoutingPolicyEntity[]): number {
  return 1 + rows.reduce((sum, row) => sum + (row.version ?? 0), 0);
}

/** TASK-1166 — a tier's live ACTIVE rows in serving order: the elected default first, then `priority`. */
function liveChain(rows: readonly AiRoutingPolicyEntity[]): AiRoutingPolicyEntity[] {
  return rows
    .filter((row) => row.status === AiRoutingPolicyStatus.ACTIVE && isLiveRow(row))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.priority - b.priority || b.policyVersion - a.policyVersion);
}

/** Machine-readable refusals a caller can branch on */
const REJECTION = {
  providerUnavailable: 'provider_unavailable',
  providerNotInPolicy: 'provider_not_in_policy',
  noPolicy: 'no_policy',
  killSwitchEngaged: 'kill_switch_engaged',
  noEligibleCandidate: 'no_eligible_candidate',
} as const;

/**
 * Provider ROUTING POLICY service
 *
 * ## Resolution is tenant → SYSTEM, and there is no third tier
 *
 * `getEffective` reads the request tenant's ACTIVE policies and widens to the
 * reserved SYSTEM tenant (`00000000-…`) ONLY when the tenant has authored
 * none. `50000000-…` ("Global") is a CUSTOMER tenant — the platform-admin
 * playground for trialling config before promoting it into SYSTEM — and it
 * never appears in the cascade. A resolver that fell back to it would serve one
 * customer's routing configuration, and therefore one customer's vendor choice
 * for PHI, to every other tenant.
 *
 * Two independent things enforce that here:
 *   1. the widening set this service builds is literally `[requestTenant,
 *      SYSTEM_TENANT_ID]` — there is no code path that adds a third id; and
 *   2. `AiRoutingPolicy` is a SYSTEM-shared READ model, so on the extended
 *      client the tenant-scope extension itself pins `tenantId IN [caller,
 *      SYSTEM]` and THROWS on any other pinned value.
 *
 * ## Writes are super-admin-only, imperatively
 *
 * The permission decorators express `action + subject` and cannot express
 * "super admins only", so the controller carries `@CanManage('AiRoutingPolicy')`
 * to keep the deny-by-default boot audit green and the real boundary is
 * enforced here — a `ForbiddenException` (403), because this is a PRIVILEGE
 * rule on a resource the caller is otherwise addressing legitimately, not the
 * 404-over-403 cross-tenant posture. A cross-tenant ID still returns 404.
 * Gated by `SUPER_ADMIN_ONLY_TASK_PREFIXES` (`./constants`).
 *
 * ## Funding is derived, never stamped
 *
 * Which tier supplied a candidate's credential decides `BYOK` vs `CLOUD`, and
 * that answer comes from `IProviderConnectionService.resolveConnection` — the
 * one cascade that already knows it (`row.tenantId === SYSTEM_TENANT_ID`).
 * This service maps its `'tenant' | 'system'` source onto the wire
 * labels and does not re-derive it.
 */
@Injectable()
export class AiRoutingPolicyService extends BaseService implements IAiRoutingPolicyService {
  private readonly logger = new Logger(AiRoutingPolicyService.name);

  constructor(
    private readonly aiRoutingPolicyRepository: AiRoutingPolicyRepository,
    // the two FKs that replaced F-6's string joins are read back
    // through their own repositories. Both reads are by PRIMARY KEY, so neither
    // re-implements a cascade; the tenant → SYSTEM cascade stays in exactly one
    // place per plane (`readCandidateRows` here, `resolveConnection` there).
    private readonly aiProviderConnectionRepository: AiProviderConnectionRepository,
    private readonly aiModelRepository: AiModelRepository,
    @Inject(IProviderConnectionService) private readonly providerConnectionService: IProviderConnectionService,
    // The UNSCOPED base client backs the super-admin cross-tenant lane only —
    // never a tenant-facing read. Same lane as `RbacRoleService`.
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    // The DOMAINS `CoreUnitOfWorkService`, not the identically named unwired
    // class under `services/baseServices`. REQUIRED, not optional: the default
    // election unsets the incumbent and sets the successor, and degrading
    // silently to a non-transactional pair would leave a fail-closed selection
    // with NO default in the window between them.
    private readonly unitOfWork: CoreUnitOfWorkService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // TASK-1150 — reads the plan that bounds which SYSTEM models a task default may elect. Optional
    // and TRAILING, as in `AiModelService`, so positional fixtures keep their arity.
    @Optional() private readonly tenantRepository?: TenantRepository,
    // TASK-1188 C-5 — the engine rows behind a platform-task model's serving connection
    // (`openPlatformTaskGate`). Optional and TRAILING for the same reason; absent ⇒ the gate fails closed (503).
    @Optional() private readonly inferenceEngineRepository?: InferenceEngineRepository,
  ) {
    super(eventEmitter, clsService, ResourceType.AiRoutingPolicy);
  }

  /**
   * TASK-1188 C-5 — the platform-task gate (engine registration and health only). Its reads run in a
   * nested CLS scope pinned to SYSTEM: a platform task may resolve in a service-token or event context
   * with no tenant on the store, and SYSTEM is the tier an engine row and its connection live on. The
   * nested scope starts from a copy of the caller's, so the caller's tenant is untouched.
   * TASK-1188 Phase 2 follow-up — an unwired engine repository FAILS CLOSED (503
   * `ELIGIBILITY_GATE_UNAVAILABLE`); it used to answer `null`, which admitted every model.
   */
  async openPlatformTaskGate(): Promise<ModelGateCheck> {
    if (!this.inferenceEngineRepository) {
      throw new EligibilityGateUnavailableException('AiRoutingPolicyService.openPlatformTaskGate: the engine repository is not wired');
    }
    const cls = this.clsService;
    return TenantModelGate.forPlatformTask(
      new EngineServingReader({
        connections: this.aiProviderConnectionRepository as never,
        engines: this.inferenceEngineRepository,
        runInScope: (fn) =>
          cls.run(async () => {
            cls.set('tenantId', SYSTEM_TENANT_ID);
            return fn();
          }),
      }),
    );
  }

  // ──────────────────────────────── reads ────────────────────────────────

  async list(tenantId: string, taskKey?: string): Promise<AiRoutingPolicyResponse[]> {
    this.assertSameTenantUnlessSuperAdmin('list routing policies', tenantId);
    const filters: Record<string, unknown> = { tenantId };
    if (taskKey !== undefined) {
      this.assertKnownTaskKey(taskKey);
      this.assertMayManage('list routing policies', taskKey, tenantId);
      filters.taskKey = taskKey;
    }
    const rows = await this.readPolicies([tenantId], filters);
    // TASK-1150 AC-38 — a tenant admin that names no key sees the keys it may read, not a 403.
    const visible = isSuperAdmin(this.requestUser) ? rows : rows.filter((row) => isTenantElectableTaskKey(row.taskKey));
    return visible
      .sort((a, b) => (a.taskKey === b.taskKey ? b.policyVersion - a.policyVersion : a.taskKey.localeCompare(b.taskKey)))
      .map((row) => ({
        ...AiRoutingPolicyDtoMapper.toResponse(row),
        // TASK-1050 (OD-39) — `/guardrails/control` is the authoritative editor of every `guardrail.*` selection.
        managedBy: row.taskKey.startsWith(GUARDRAIL_CONTROL_TASK_PREFIX) ? GUARDRAIL_CONTROL_MANAGED_BY : null,
      }));
  }

  async getById(id: string, tenantId: string): Promise<AiRoutingPolicyResponse> {
    return AiRoutingPolicyDtoMapper.toResponse(await this.loadManageableRow('read a routing policy', id, tenantId));
  }

  /**
   * TASK-862 — see the interface. The SAME tier rule as `getEffective` steps
   * 1-3b (tenant on presence, SYSTEM on absence, `isDefault` outranks
   * ordering) without the match predicate, the funding derivation or the
   * fallback chain: a non-agent consumer (guardrail, NER defaults, the harness
   * judge, embeddings) asks "which one", not "in what order".
   *
   * Not behind the super-admin gate: a tenant resolving what serves ITSELF is
   * ordinary runtime work; the controllers that let one tenant address
   * another already gate that (`resolveScopedTenantId`).
   */
  async resolveDefault(tenantId: string, taskKey: string, options: ResolveDefaultOptions = {}): Promise<ResolvedTaskDefault> {
    this.assertKnownTaskKey(taskKey);
    const tenantIds = options.systemOnly
      ? [SYSTEM_TENANT_ID]
      : options.noWiden || tenantId === SYSTEM_TENANT_ID
        ? [tenantId]
        : [tenantId, SYSTEM_TENANT_ID];
    // TASK-872 — read PARKED rows too, so the three states stay distinguishable
    // (see `isLiveRow` and `assertNotVetoed`). Rows that are not live are
    // filtered out immediately below; nothing parked can ever be SELECTED here.
    const rows = await this.readCandidateRows(tenantIds, taskKey, { includeParked: true });
    const liveRows = rows.filter((row) => isLiveRow(row));
    const tenantRows = tenantId === SYSTEM_TENANT_ID ? [] : liveRows.filter((row) => row.tenantId === tenantId);
    const systemRows = liveRows.filter((row) => row.tenantId === SYSTEM_TENANT_ID);

    // THE VETO. An EMPTY live tenant tier has two very different causes, and
    // before this they were indistinguishable: the tenant never configured the
    // task (absence ⇒ widen), or it configured the task and then switched its
    // own election OFF (a veto ⇒ refuse). Only the parked ELECTED row separates
    // them, which is why the read above had to see it.
    if (tenantId !== SYSTEM_TENANT_ID && !options.systemOnly && tenantRows.length === 0) {
      const vetoed = rows.some((row) => row.tenantId === tenantId && row.isDefault && !isLiveRow(row));
      if (vetoed) throw new TaskSelectionVetoedError(tenantId, taskKey);
    }

    const tier = tenantRows.length > 0 ? tenantRows : systemRows;
    const source: ResolvedTaskDefault['source'] = tenantRows.length > 0 ? 'tenant' : systemRows.length > 0 ? 'system' : null;
    const policy = tier.find((row) => row.isDefault) ?? tier[0] ?? null;

    // The FK names the catalogue row; a model the caller may not read, or one
    // that is not ENABLED, is "no model" — the caller fails closed on null,
    // exactly as it did on an unresolvable `AiTaskDefault.modelSlug`.
    const model = policy?.modelId
      ? await this.aiModelRepository.findById(policy.modelId).catch(
          fallbackOnNotFound(null, {
            logger: this.logger,
            message: 'Routing policy model lookup failed',
            meta: { modelId: policy.modelId, tenantId, taskKey },
          }),
        )
      : null;
    return { tenantId, taskKey, source, policy, model: model && model.resourceStatus === ResourceStatusType.ENABLED ? model : null };
  }

  async resolveOrderedDefaults(tenantId: string, taskKey: string, options: ResolveOrderedDefaultsOptions): Promise<OrderedTaskDefaults> {
    this.assertKnownTaskKey(taskKey);
    const tierTenantId = options.tier === 'system' ? SYSTEM_TENANT_ID : tenantId;
    const limit = Math.max(0, Math.min(options.limit ?? TASK_DEFAULTS_PER_TIER, TASK_DEFAULTS_PER_TIER));
    // Parked rows are read for the same reason `resolveDefault` reads them: the veto.
    const rows = await this.readCandidateRows([tierTenantId], taskKey, { includeParked: true });
    const live = rows.filter((row) => row.tenantId === tierTenantId && isLiveRow(row));
    if (options.tier === 'tenant' && tenantId !== SYSTEM_TENANT_ID && live.length === 0) {
      if (rows.some((row) => row.tenantId === tenantId && row.isDefault && !isLiveRow(row))) throw new TaskSelectionVetoedError(tenantId, taskKey);
      return { source: null, models: [] };
    }
    if (live.length === 0) return { source: null, models: [] };

    // The elected default leads (what `resolveDefault` has always served first), then `priority`.
    const ordered = [...live].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.priority - b.priority || b.policyVersion - a.policyVersion);
    const modelIds = [...new Set(ordered.map((row) => row.modelId).filter((id): id is string => !!id))];
    const found = modelIds.length > 0 ? await this.aiModelRepository.findAll({ filters: { id: { in: modelIds } } as never }) : [];
    const byId = new Map(found.filter((model) => model.resourceStatus === ResourceStatusType.ENABLED).map((model) => [model.id, model]));
    const models = modelIds.map((id) => byId.get(id)).filter((model): model is AiModelEntity => !!model).slice(0, limit);
    return { source: options.tier === 'system' ? 'system' : 'tenant', models };
  }

  /**
   * The resolution the router consumes.
   *
   * Order of operations, each step observable in the response:
   *   1. read `[tenant, SYSTEM]` ACTIVE policies for the task;
   *   2. pick the winning TIER — tenant on presence, SYSTEM only on absence;
   *   3. within that tier pick the most-specific `match`, ties by `priority`
   *      then by authored `policyVersion`;
   * 4. honour an explicitly named provider under 's STRICT ruling;
   *   5. derive each candidate's funding from its connection row;
   *   6. run the three hard gates on every hop and bound the chain by
   *      `fallback.maxDepth`.
   */
  async getEffective(tenantId: string, taskKey: string, options: ResolveRoutingOptions = {}): Promise<EffectiveRoutingPolicyResponse> {
    this.assertKnownTaskKey(taskKey);
    // Resolution is the RUNTIME path — a tenant resolving what serves ITSELF is
    // ordinary work, so this is deliberately not behind the unconditional
    // super-admin gate the writes carry. Resolving for ANOTHER tenant is not
    // ordinary: it is a platform-governance read, and it needs the privilege.
    if (tenantId !== this.tenantId) {
      this.assertSuperAdmin(`resolve routing for tenant '${tenantId}'`);
    }

    // STEP 1-2 — the two-tier cascade. `readCandidateRows` is handed exactly
    // two ids and can never be handed a third.
    const rows = await this.readCandidateRows([tenantId, SYSTEM_TENANT_ID], taskKey);
    const tenantRows = tenantId === SYSTEM_TENANT_ID ? [] : rows.filter((row) => row.tenantId === tenantId);
    const systemRows = rows.filter((row) => row.tenantId === SYSTEM_TENANT_ID);
    // A tenant with ANY live configuration for this task has expressed an
    // opinion, so SYSTEM is not consulted — widening happens on ABSENCE, never
    // on a miss inside a tier the tenant does own.
    const tier = tenantRows.length > 0 ? tenantRows : systemRows;
    const source = tenantRows.length > 0 ? 'tenant' : systemRows.length > 0 ? 'system' : null;

    // STEP 3 — per-ROW match. At the grain each row carries its own
    // `matchJson`, so a narrowing predicate drops that CANDIDATE rather than
    // the whole policy. Order: most-specific first, then `priority` ASC (lower
    // serves first), then the newest authored revision.
    const admitted = tier
      .map((row) => ({ row, specificity: matchSpecificity(parseMatch(row.matchJson)) }))
      .filter((entry) => matchesRequest(parseMatch(entry.row.matchJson), options))
      .sort((a, b) => b.specificity - a.specificity || a.row.priority - b.row.priority || b.row.policyVersion - a.row.policyVersion)
      .map((entry) => entry.row);

    if (admitted.length === 0 || !source) {
      return this.emptyResolution(tenantId, taskKey, source, {
        code: REJECTION.noPolicy,
        message: `No ACTIVE routing configuration matches task '${taskKey}' for this tenant or the platform default.`,
        retryable: false,
      });
    }

    // STEP 3b — THE ELECTION. `isDefault` outranks ordering: it is the row an
    // administrator deliberately elected, and the partial unique index
    // guarantees at most one of them per (tenant, taskKey). Only when the
    // elected default did not survive the match predicate does the ordering
    // decide, which is the same "most specific wins" rule as before.
    const winner = admitted.find((row) => row.isDefault) ?? admitted[0];

    const base = this.baseResolution(tenantId, taskKey, source, winner);
    if (winner.killSwitch) {
      return {
        ...base,
        rejection: {
          code: REJECTION.killSwitchEngaged,
          message: `Routing configuration '${winner.id}' (revision ${winner.policyVersion}) has its kill switch engaged; it serves nothing.`,
          retryable: false,
        },
      };
    }

    // The primary is anchored FIRST so every hop is measured against what
    // actually serves, then the remaining rows follow in their admitted order.
    const ordered = [winner, ...admitted.filter((row) => row.id !== winner.id)];
    const contract = parseFallback(winner.fallbackJson);
    const unhealthy = new Set(options.unhealthyProviders ?? []);
    const rejected: { candidate: RoutingCandidate; reason: RoutingHopRejection }[] = [];

    // STEP 5 — derive funding once per row, from the connection row its FK
    // names. Never stamped: `resolveConnection` is the one cascade that knows
    // AiProviderConnection's three states, so the DISABLED veto still applies
    // in both tiers and BYOK-vs-CLOUD still comes from which tier answered.
    const funded = await Promise.all(ordered.map((row, index) => this.fundRow(row, tenantId, index)));

    // STEP 4 — an explicitly named provider.
    if (options.explicitProvider) {
      return this.resolveExplicit(base, winner, funded, contract, options, unhealthy);
    }

    const primaryIndex = funded.findIndex((entry) => this.isServable(entry, unhealthy, rejected));
    if (primaryIndex < 0) {
      return {
        ...base,
        rejectedCandidates: rejected.map((r) => AiRoutingPolicyDtoMapper.toRejectedCandidate(r.candidate, r.reason)),
        rejection: {
          code: REJECTION.noEligibleCandidate,
          message: `No candidate for task '${taskKey}' can serve: every configuration was refused (see rejectedCandidates).`,
          // Every remaining reason is either a health ejection (recoverable) or
          // an unresolvable connection (a configuration fix). Neither is a gate
          // crossing, so a retry is not categorically pointless.
          retryable: true,
        },
      };
    }

    const primary = funded[primaryIndex];
    // STEP 6 — gate every hop against the primary, bounded by maxDepth.
    const chain = this.buildFallbackChain(primary, funded.slice(primaryIndex + 1), contract, unhealthy, rejected);

    return {
      ...base,
      primary: AiRoutingPolicyDtoMapper.toResolvedCandidate(primary, 0),
      fallbackChain: chain.map((entry, index) => AiRoutingPolicyDtoMapper.toResolvedCandidate(entry, index + 1)),
      rejectedCandidates: rejected.map((r) => AiRoutingPolicyDtoMapper.toRejectedCandidate(r.candidate, r.reason)),
      relaxedGates: this.relaxedGates(contract),
      rejection: null,
    };
  }

  /**
   * finding F-32 — what GENERATION hyper-parameters the configuration a workflow node
   * binds to actually accepts.
   *
   * Answers the authoring-time question the workflow publish gate asks: *"this node tunes
   * `presencePenalty` — will that reach anything?"* The answer is a property of the RESOLVED
   * configuration, so it is derived here, in the plane that owns the cascade, rather than
   * re-derived by the caller. A second copy of a two-tier cascade is the failure mode
   * `resolveContextSchemaVersionId` names: *"a second, silently-diverging copy of a resolution
   * the platform already has one answer for."*
   *
   * ## Both `providerConfigRef` shapes, each through the resolution that already exists
   *
   * | Selector | Path |
   * |---|---|
   * | `routingPolicyId` | the pinned row, read on the `[tenant, SYSTEM]` lane — a tenant graph may legitimately pin the platform default |
   * | `taskKey` | `getEffective`, whose election (tier, match, `isDefault`) is the runtime's own |
   *
   * Either way the winning row's `modelId` FK names the `AiModel` whose `_metadata` carries the
   * declaration. `50000000-…` ("Global") cannot enter either path: `readCandidateRows` is handed
   * exactly `[tenantId, SYSTEM_TENANT_ID]`, and the pinned read goes through the same two ids.
   *
   * ## Never throws, and `undefined` params is a real answer
   *
   * A capability question must not be the thing that fails a publish. Every miss — no row, a
   * killed row, no `modelId`, a model the caller cannot read, a row that declares nothing —
   * resolves to `supportedGenerationParams: undefined`, which the contract reads as UNKNOWN and
   * reports as a WARNING. That is deliberate and is not the `failMode: closed` rule being
   * relaxed: SELECTION still fails closed at runtime. These are tuning knobs, and refusing every
   * graph bound to an unprofiled configuration would block the platform on data entry.
   */
  async resolveGenerationCapabilities(tenantId: string, selector: GenerationCapabilitySelector): Promise<ResolvedGenerationCapabilities> {
    const row = await this.resolveConfigurationRow(tenantId, selector).catch(
      warnAndFallback(null, {
        logger: this.logger,
        message: 'Routing configuration row lookup failed',
        meta: { tenantId, routingPolicyId: selector.routingPolicyId, taskKey: selector.taskKey },
      }),
    );
    if (!row) {
      // Name what the AUTHOR wrote. A problem that cannot be traced back to the field that
      // caused it is a problem the author cannot act on.
      const unresolved = selector.routingPolicyId ? `routingPolicyId '${selector.routingPolicyId}'` : `taskKey '${selector.taskKey ?? ''}'`;
      return { label: unresolved, supportedGenerationParams: undefined };
    }

    const label = row.displayName ?? `${row.taskKey} (revision ${row.policyVersion})`;
    if (!row.modelId) return { label, supportedGenerationParams: undefined };

    // Mirrors `resolveRefs`: the un-laned read goes through the tenant-scope extension, which
    // pins `tenantId IN [caller, SYSTEM]` itself — so a SYSTEM-owned model stays readable and
    // another customer's does not.
    const model = await this.aiModelRepository.findById(row.modelId).catch(
      warnAndFallback(null, {
        logger: this.logger,
        message: 'Routing configuration model lookup failed',
        meta: { modelId: row.modelId, tenantId },
      }),
    );
    if (!model) return { label, supportedGenerationParams: undefined };

    const declared = (model.metaData as Record<string, unknown> | null | undefined)?.supportedGenerationParams;
    const named = model.slug ? `${label} → ${model.slug}` : label;
    if (!Array.isArray(declared)) return { label: named, supportedGenerationParams: undefined };

    return { label: named, supportedGenerationParams: declared.filter((entry): entry is string => typeof entry === 'string') };
  }

  /** The winning `AiRoutingPolicy` row for a node's `providerConfigRef`, or `null`. */
  private async resolveConfigurationRow(tenantId: string, selector: GenerationCapabilitySelector): Promise<AiRoutingPolicyEntity | null> {
    if (selector.routingPolicyId) {
      return this.readPinnedRow(tenantId, selector.routingPolicyId);
    }
    if (!selector.taskKey || !AI_TASK_KEYS.includes(selector.taskKey as (typeof AI_TASK_KEYS)[number])) return null;

    const effective = await this.getEffective(tenantId, selector.taskKey);
    return effective.policyId ? this.readPinnedRow(tenantId, effective.policyId) : null;
  }

  /**
   * One row BY ID, admissible only if it belongs to the request tenant or to SYSTEM.
   *
   * A pinned id may legitimately name the tenant's OWN row or the SYSTEM default it inherited —
   * `PROVIDER_CONFIG_REF_PROPERTY`'s doc comment contemplates both. Nothing else is reachable, and
   * the ownership test is made HERE rather than left to the tenant-scope extension: `loadOwnedRow`
   * asserts `row.tenantId` for the same reason. An extension is a backstop, not the statement of
   * intent, and a guarantee that lives only in a `$extends` hook is one no test of this method can
   * see. A foreign row answers `null` — the capability set is then UNKNOWN, which is the
   * 404-over-403 posture expressed in the only currency this method has.
   */
  private async readPinnedRow(tenantId: string, id: string): Promise<AiRoutingPolicyEntity | null> {
    const rows = await this.readPolicies([tenantId, SYSTEM_TENANT_ID], { id });
    const row = rows[0];
    if (!row || (row.tenantId !== tenantId && row.tenantId !== SYSTEM_TENANT_ID)) return null;
    return row;
  }

  // ─────────────────────────────── writes ────────────────────────────────

  async create(tenantId: string, dto: CreateAiRoutingPolicyRequest): Promise<AiRoutingPolicyResponse> {
    this.assertKnownTaskKey(dto.taskKey);
    this.assertMayManage('author a routing policy', dto.taskKey, tenantId);
    await this.assertTenantAdminBinding(dto, tenantId);
    // a configuration must name a model. `candidates` is still
    // accepted for a pre-844 chain revision, and validated the old way when it
    // is the only thing supplied, so an existing caller is not broken.
    this.assertBindingUsable(dto);
    await this.assertModelServesTask(dto.taskKey, dto.modelId, tenantId);

    const existing = await this.readPolicies([tenantId], { tenantId, taskKey: dto.taskKey });
    const nextVersion = dto.policyVersion ?? existing.reduce((max, row) => Math.max(max, row.policyVersion), 0) + 1;
    if (existing.some((row) => row.policyVersion === nextVersion)) {
      throw new ArgumentInvalidException(
        `Routing policy revision ${nextVersion} already exists for task '${dto.taskKey}' on this tenant. Revisions are supersede-only — author the next one.`,
      );
    }

    const entity = AiRoutingPolicyFactory.CreateAiRoutingPolicy({
      tenantId,
      taskKey: dto.taskKey,
      // DERIVED, never taken from the request: the mapping is
      // `AI_TASK_KIND_BY_TASK_KEY`, and letting a caller assert a kind that
      // disagrees with its own task key is how the two axes drift apart.
      taskKind: AI_TASK_KIND_BY_TASK_KEY[dto.taskKey as keyof typeof AI_TASK_KIND_BY_TASK_KEY] ?? null,
      displayName: dto.displayName ?? null,
      providerConnectionId: dto.providerConnectionId ?? null,
      modelId: dto.modelId ?? null,
      modelRef: dto.modelRef ?? null,
      // A create never elects. Election is `setDefault`, which unseats the
      // incumbent in one transaction; allowing it here would make every create
      // race the partial unique index.
      isDefault: false,
      enabled: dto.enabled ?? true,
      residency: dto.residency ?? null,
      baaCovered: dto.baaCovered ?? null,
      configJson: (dto.configJson ?? null) as JsonValue,
      candidatesJson: (dto.candidates ?? null) as JsonValue,
      policyVersion: nextVersion,
      // A new revision is always a DRAFT — see CreateAiRoutingPolicyRequest.
      status: AiRoutingPolicyStatus.DRAFT,
      strategy: dto.strategy,
      explicitProviderMode: dto.explicitProviderMode,
      priority: dto.priority,
      killSwitch: dto.killSwitch,
      matchJson: (dto.match ?? null) as JsonValue,
      fallbackJson: (dto.fallback ?? null) as JsonValue,
      healthJson: (dto.health ?? null) as JsonValue,
      affinityJson: (dto.affinity ?? null) as JsonValue,
      maxConcurrentStreams: dto.maxConcurrentStreams ?? null,
      requestsPerMinute: dto.requestsPerMinute ?? null,
      tokensPerMinute: dto.tokensPerMinute ?? null,
      createdBy: this.requestUserId ?? undefined,
    });

    const saved = await this.aiRoutingPolicyRepository.create(entity, this.crossTenantLane(tenantId));
    // a routing-policy change can redirect PHI to a different vendor,
    // so HIPAA audit controls apply. `before` is null on a create;
    // `after` is the full authored revision.
    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      createdAt: saved.createdAt,
      data: {
        taskKey: saved.taskKey,
        policyTenantId: saved.tenantId,
        policyVersion: saved.policyVersion,
        status: saved.status,
        before: null,
        after: AiRoutingPolicyDtoMapper.toResponse(saved),
      },
    });
    return AiRoutingPolicyDtoMapper.toResponse(saved);
  }

  async update(id: string, tenantId: string, dto: UpdateAiRoutingPolicyRequest): Promise<AiRoutingPolicyResponse> {
    const existing = await this.loadManageableRow('change a routing policy', id, tenantId);
    await this.assertTenantAdminBinding(dto, tenantId);
    const before = AiRoutingPolicyDtoMapper.toResponse(existing);
    // The task key is the ROW's, never the body's — `update` cannot re-task a
    // revision, so a re-binding is always checked against the task it serves.
    await this.assertModelServesTask(existing.taskKey, dto.modelId, tenantId);

    const changes = this.buildUpdateChanges(existing, dto);
    await this.updateEntity(existing, changes);
    // RFC 7232 evaluates preconditions independently of the payload, so a
    // stale client must see 412 even when its body would change nothing.
    this.assertExpectedVersion(existing, dto.expectedVersion);
    if (dto.expectedVersion === undefined) {
      // A compare-and-set with no token cannot be verified. `@RequiresIfMatch()`
      // 428s at the HTTP layer before this, so reaching here means a non-HTTP
      // caller skipped the precondition — surface it as a concurrency error
      // rather than writing unguarded (the same posture as `AiProviderConnectionService`).
      throw new OptimisticConcurrencyException(String(ResourceType.AiRoutingPolicy), existing.id, {
        expectedVersion: dto.expectedVersion,
        currentVersion: existing.version,
      });
    }

    const previousVersion = existing.version;
    const updated = await this.aiRoutingPolicyRepository.updateWithVersion(
      existing.id,
      existing,
      dto.expectedVersion,
      this.crossTenantLane(tenantId),
    );
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: {
        taskKey: updated.taskKey,
        policyTenantId: updated.tenantId,
        policyVersion: updated.policyVersion,
        previousVersion,
        newVersion: updated.version,
        before,
        after: AiRoutingPolicyDtoMapper.toResponse(updated),
      },
    });
    return AiRoutingPolicyDtoMapper.toResponse(updated);
  }

  async activate(id: string, tenantId: string, expectedVersion?: number): Promise<AiRoutingPolicyResponse> {
    const draft = await this.loadManageableRow('activate a routing policy', id, tenantId);
    if (draft.status !== AiRoutingPolicyStatus.DRAFT) {
      throw new ArgumentInvalidException(`Routing policy '${id}' is ${draft.status}; only a DRAFT revision can be activated.`);
    }
    // a revision is activatable when it names something to route TO.
    // Before the re-grain this asserted the `candidatesJson` chain; at this
    // grain the row IS the candidate, so the binding is what must be present.
    this.assertBindingUsable({ modelId: draft.modelId, modelRef: draft.modelRef, candidates: draft.candidatesJson ?? undefined });
    const before = AiRoutingPolicyDtoMapper.toResponse(draft);

    const tx = this.crossTenantLane(tenantId);
    // The revision being superseded: the newest ACTIVE one for the same
    // (tenant, taskKey). It is ARCHIVED, never deleted — requires the
    // previous version to stay addressable for a one-click rollback.
    const superseded = (await this.readPolicies([tenantId], { tenantId, taskKey: draft.taskKey, status: AiRoutingPolicyStatus.ACTIVE })).sort(
      (a, b) => b.policyVersion - a.policyVersion,
    )[0];

    if (superseded) {
      superseded.status = AiRoutingPolicyStatus.ARCHIVED;
      if (this.requestUserId) superseded.updatedBy = this.requestUserId;
      const archived = await this.aiRoutingPolicyRepository.updateWithVersion(superseded.id, superseded, superseded.version, tx);
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: archived.id,
        data: {
          taskKey: archived.taskKey,
          policyTenantId: archived.tenantId,
          policyVersion: archived.policyVersion,
          reason: 'superseded',
          supersededBy: draft.policyVersion,
          before: AiRoutingPolicyDtoMapper.toResponse(superseded),
          after: AiRoutingPolicyDtoMapper.toResponse(archived),
        },
      });
    }

    draft.status = AiRoutingPolicyStatus.ACTIVE;
    draft.activatedAt = new Date();
    draft.supersedesVersion = superseded?.policyVersion ?? null;
    if (this.requestUserId) draft.updatedBy = this.requestUserId;
    const activated = await this.aiRoutingPolicyRepository.updateWithVersion(draft.id, draft, expectedVersion ?? before.version, tx);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: activated.id,
      data: {
        taskKey: activated.taskKey,
        policyTenantId: activated.tenantId,
        policyVersion: activated.policyVersion,
        reason: 'activated',
        supersedesVersion: activated.supersedesVersion,
        previousVersion: before.version,
        newVersion: activated.version,
        before,
        after: AiRoutingPolicyDtoMapper.toResponse(activated),
      },
    });
    return AiRoutingPolicyDtoMapper.toResponse(activated);
  }

  /**
   * ELECT a configuration as the default for its `(tenant, taskKey)`.
   *
   * ## Why this is one call and not two
   *
   * The product rule is "exactly one default per task; setting a second must be
   * refused, or must atomically unset the first". A caller who had to unset the
   * incumbent and then set the successor would leave the selection with NO
   * default in between — and selection is `failMode: closed`, so that window is
   * an outage, not a degraded state. Worse, if their second write failed they
   * would have to know to roll back.
   *
   * So the unset and the set happen in ONE transaction, and the partial unique
   * index `AiRoutingPolicy_tenant_task_default_unique` is what makes that
   * correct rather than merely tidy: the constraint is evaluated inside the
   * transaction, so two administrators electing different rows at the same
   * moment cannot both win — one commits and the other is refused by the
   * database. A service-level guard alone is exactly the pattern that produced
   * finding F-7.
   *
   * Re-electing the row that is ALREADY the default is a no-op that still
   * returns 200: this is an idempotent administrative assertion ("make this the
   * default"), not a toggle.
   */
  async setDefault(id: string, tenantId: string, expectedVersion?: number): Promise<AiRoutingPolicyResponse> {
    const row = await this.loadManageableRow('elect a default routing configuration', id, tenantId);
    const before = AiRoutingPolicyDtoMapper.toResponse(row);

    if (row.resourceStatus === ResourceStatusType.DELETED) {
      throw new BadRequestException(`Routing configuration '${id}' is deleted and cannot be elected as the default.`);
    }
    // Electing a candidate that is switched off would make the selection
    // resolve to a row the resolver then skips — a default that defaults to
    // nothing. Refuse it rather than let it look configured.
    if (!row.enabled) {
      throw new BadRequestException(
        `Routing configuration '${id}' is disabled and cannot be elected as the default for '${row.taskKey}'. Enable it first.`,
      );
    }

    const result = await this.unitOfWork.runInTransaction(async (tx) => {
      // Order matters: clear FIRST, then set. The reverse order would have two
      // rows carrying `isDefault = true` at the moment the index is checked.
      const unseated = await this.aiRoutingPolicyRepository.clearDefaultFor(row.tenantId, row.taskKey, row.id, tx, this.requestUserId ?? undefined);

      if (row.isDefault) {
        // Already the default. The clear above removed any stray sibling; there
        // is nothing left to write, so do not bump `_version` for a no-op.
        return { entity: row, unseated };
      }

      row.isDefault = true;
      if (this.requestUserId) row.updatedBy = this.requestUserId;
      const saved = await this.aiRoutingPolicyRepository.updateWithVersion(row.id, row, expectedVersion ?? row.version, tx);
      return { entity: saved, unseated };
    });

    // a routing change can redirect PHI to a different vendor, so
    // HIPAA audit controls apply. The event names how many rows
    // were unseated so the audit trail records the whole election, not just the
    // winner.
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: result.entity.id,
      data: {
        taskKey: result.entity.taskKey,
        policyTenantId: result.entity.tenantId,
        reason: 'default_elected',
        unseatedCount: result.unseated,
        before,
        after: AiRoutingPolicyDtoMapper.toResponse(result.entity),
      },
    });
    return AiRoutingPolicyDtoMapper.toResponse(result.entity);
  }

  /**
   * PROMOTE a configuration from one tenant to another.
   *
   * ## Secrets are never copied, and that is the whole design
   *
   * A provider configuration names a credential; it does not contain one. The
   * copy carries the model binding, the ordering, the residency label and the
   * BAA assertion — everything that describes HOW to route — and points
   * `providerConnectionId` at the TARGET tenant's own connection for the same
   * `(service, provider)`, resolved through the standard cascade. If the target
   * has no such connection, the copy lands with a NULL connection and the
   * operator must supply one; it never inherits the source tenant's row, because
   * that row holds the source tenant's key and billing.
   *
   * ## It always lands NOT-default
   *
   * Promotion is a "here is a configuration you may use" act, not "switch your
   * traffic to this now". Landing it elected would silently unseat whatever the
   * target tenant had chosen, on an operation they did not perform. The operator
   * elects it explicitly afterwards through {@link setDefault}.
   *
   * The actor must administer BOTH tenants; on this plane every write is
   * already super-admin-gated, which satisfies that by construction.
   */
  async promote(id: string, sourceTenantId: string, targetTenantId: string): Promise<AiRoutingPolicyResponse> {
    this.assertSuperAdmin('promote a routing configuration to another tenant');
    if (sourceTenantId === targetTenantId) {
      throw new ArgumentInvalidException('Source and target tenant must differ — a configuration cannot be promoted onto itself.');
    }
    const source = await this.loadOwnedRow(id, sourceTenantId);

    const existing = await this.readPolicies([targetTenantId], { tenantId: targetTenantId, taskKey: source.taskKey });
    const nextVersion = existing.reduce((max, row) => Math.max(max, row.policyVersion), 0) + 1;

    // Re-point the connection at the TARGET tenant's own row for the same
    // (service, provider). `resolveConnection` runs the tenant → SYSTEM cascade,
    // so a target with no opinion legitimately inherits the SYSTEM platform
    // connection — which is the platform default working as designed, not a
    // cross-tenant leak.
    //
    // TASK-958 D-11 — the target's DEFAULT connection for that provider. A
    // provider now names a GROUP of the target's connections and only one of
    // them is the row its provider-name cascade resolves; promoting onto a named
    // sibling would hand a tenant a configuration pointing at an account the
    // source tenant never chose and the target never elected.
    const refs = await this.resolveRefs(source);
    let providerConnectionId: string | null = null;
    if (refs.connectionProvider && refs.connectionService) {
      const targetRow = await this.providerConnectionService
        .findDefaultRow(refs.connectionService as ProviderService, refs.connectionProvider, targetTenantId)
        .catch(fallbackOnNotFound(null, { logger: this.logger, message: 'Default provider connection lookup failed', meta: { targetTenantId } }));
      providerConnectionId = targetRow?.id ?? null;
    }

    const entity = AiRoutingPolicyFactory.CreateAiRoutingPolicy({
      tenantId: targetTenantId,
      taskKey: source.taskKey,
      taskKind: source.taskKind ?? AI_TASK_KIND_BY_TASK_KEY[source.taskKey as keyof typeof AI_TASK_KIND_BY_TASK_KEY] ?? null,
      displayName: source.displayName,
      providerConnectionId,
      // The catalogue is shared through the same two-tier cascade, so a SYSTEM
      // model id is meaningful to every tenant and carries across unchanged.
      modelId: source.modelId,
      modelRef: source.modelRef,
      // NEVER elected on arrival — see the method comment.
      isDefault: false,
      enabled: source.enabled,
      residency: source.residency,
      baaCovered: source.baaCovered,
      configJson: source.configJson,
      priority: source.priority,
      policyVersion: nextVersion,
      status: AiRoutingPolicyStatus.DRAFT,
      strategy: source.strategy,
      explicitProviderMode: source.explicitProviderMode,
      matchJson: source.matchJson,
      fallbackJson: source.fallbackJson,
      healthJson: source.healthJson,
      affinityJson: source.affinityJson,
      maxConcurrentStreams: source.maxConcurrentStreams,
      requestsPerMinute: source.requestsPerMinute,
      tokensPerMinute: source.tokensPerMinute,
      createdBy: this.requestUserId ?? undefined,
    });

    const saved = await this.aiRoutingPolicyRepository.create(entity, this.crossTenantLane(targetTenantId));
    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      createdAt: saved.createdAt,
      data: {
        taskKey: saved.taskKey,
        policyTenantId: saved.tenantId,
        reason: 'promoted',
        promotedFrom: { tenantId: sourceTenantId, id: source.id },
        // Stated in the audit record so the absence is a documented fact rather
        // than something a reader has to infer from a missing field.
        credentialCopied: false,
        before: null,
        after: AiRoutingPolicyDtoMapper.toResponse(saved),
      },
    });
    return AiRoutingPolicyDtoMapper.toResponse(saved);
  }

  /**
   * EXPORT selected configurations as a portable, secret-free JSON
   * artifact.
   *
   * The artifact is built by `toExportedConfiguration` and then re-checked by
   * `assertNoSecretMaterial`, which walks the FINISHED structure for anything
   * resembling credential material. That belt-and-braces is deliberate: the
   * builder is the part most likely to gain a field in a hurry, and a structural
   * assertion catches that where a review of the builder would not.
   *
   * See `provider-configuration.ts` for why the artifact carries a
   * `credentialRef` LOCATOR and no characters of any key — including why it does
   * not emit a "last 4".
   */
  async exportConfigurations(tenantId: string, taskKeys?: string[]): Promise<ProviderConfigurationExport> {
    this.assertSuperAdmin('export routing configurations');
    (taskKeys ?? []).forEach((key) => this.assertKnownTaskKey(key));

    const filters: Record<string, unknown> = { tenantId };
    if (taskKeys && taskKeys.length > 0) filters.taskKey = { in: taskKeys };
    const rows = await this.readPolicies([tenantId], filters);

    const configurations: ExportedProviderConfiguration[] = [];
    for (const row of rows) {
      const refs = await this.resolveRefs(row);
      let hasKey = false;
      let keyVersion: number | null = null;
      if (row.providerConnectionId) {
        const connection = await this.aiProviderConnectionRepository.findById(row.providerConnectionId).catch(
          fallbackOnNotFound(null, {
            logger: this.logger,
            message: 'Routing policy provider connection lookup failed',
            meta: { providerConnectionId: row.providerConnectionId },
          }),
        );
        // `encryptedApiKey` is READ here only to answer "is there one", and its
        // value never leaves this expression.
        hasKey = Boolean(connection?.encryptedApiKey);
        keyVersion = connection?.keyVersion ?? null;
      }
      configurations.push(toExportedConfiguration(row as unknown as ProviderConfigurationRow, refs, { hasKey, keyVersion }));
    }

    const artifact: ProviderConfigurationExport = {
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      sourceTenantId: tenantId,
      secretsIncluded: false,
      notice: EXPORT_NOTICE,
      configurations,
    };
    assertNoSecretMaterial(artifact);
    return artifact;
  }

  /**
   * IMPORT configurations from an artifact produced by
   * {@link exportConfigurations}.
   *
   * ## An import can never restore a credential
   *
   * The artifact carries none, so every imported configuration binds to the
   * TARGET tenant's own connection for the named `(service, provider)`, resolved
   * through the standard cascade. Where the source had a credential and the
   * target has no connection at all, the row still lands — with a NULL
   * connection and its `credentialRef` reported back in `requiresCredential`, so
   * the operator is told exactly which secrets to supply rather than discovering
   * it as a 503 later.
   *
   * ## Imported rows land as DRAFT and NOT default
   *
   * Same reasoning as promotion: an import describes configurations, it does not
   * authorise a traffic switch. Nothing an import does can unseat a default the
   * target tenant already elected.
   */
  async importConfigurations(
    tenantId: string,
    artifact: ProviderConfigurationExport,
  ): Promise<{ imported: number; skipped: number; requiresCredential: string[] }> {
    this.assertSuperAdmin('import routing configurations');
    if (artifact?.formatVersion !== 1 || !Array.isArray(artifact.configurations)) {
      throw new ArgumentInvalidException('Unrecognised provider-configuration artifact: expected `formatVersion: 1` and a `configurations` array.');
    }

    let imported = 0;
    let skipped = 0;
    const requiresCredential: string[] = [];

    const existing = await this.readPolicies([tenantId], { tenantId });
    let nextVersion = existing.reduce((max, row) => Math.max(max, row.policyVersion), 0) + 1;

    for (const entry of artifact.configurations) {
      this.assertKnownTaskKey(entry.taskKey);

      // The model is named by SLUG because that is the identity that is portable
      // across tenants; the id is not. A slug that resolves to nothing in the
      // target is a skip, never a guess — selection is fail-closed, and a
      // configuration bound to the wrong model is worse than one that is absent.
      const model = entry.modelSlug ? await this.resolveModelBySlugForTenant(entry.modelSlug, tenantId) : null;
      if (!model && !entry.modelRef) {
        skipped += 1;
        continue;
      }

      let providerConnectionId: string | null = null;
      if (entry.connection) {
        const targetRow = await this.providerConnectionService
          .findDefaultRow(entry.connection.service as ProviderService, entry.connection.provider, tenantId)
          .catch(fallbackOnNotFound(null, { logger: this.logger, message: 'Default provider connection lookup failed', meta: { tenantId } }));
        providerConnectionId = targetRow?.id ?? null;
      }
      if (entry.hasCredential && !providerConnectionId && entry.credentialRef) {
        requiresCredential.push(entry.credentialRef);
      }

      const created = AiRoutingPolicyFactory.CreateAiRoutingPolicy({
        tenantId,
        taskKey: entry.taskKey,
        taskKind: AI_TASK_KIND_BY_TASK_KEY[entry.taskKey as keyof typeof AI_TASK_KIND_BY_TASK_KEY] ?? null,
        displayName: entry.displayName,
        providerConnectionId,
        modelId: model?.id ?? null,
        modelRef: entry.modelRef,
        isDefault: false,
        enabled: entry.enabled,
        residency: entry.residency,
        baaCovered: entry.baaCovered,
        priority: entry.priority,
        policyVersion: nextVersion,
        status: AiRoutingPolicyStatus.DRAFT,
        createdBy: this.requestUserId ?? undefined,
      });
      nextVersion += 1;

      const saved = await this.aiRoutingPolicyRepository.create(created, this.crossTenantLane(tenantId));
      imported += 1;
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: saved.id,
        createdAt: saved.createdAt,
        data: {
          taskKey: saved.taskKey,
          policyTenantId: saved.tenantId,
          reason: 'imported',
          credentialCopied: false,
          before: null,
          after: AiRoutingPolicyDtoMapper.toResponse(saved),
        },
      });
    }

    return { imported, skipped, requiresCredential };
  }

  async deleteById(id: string, tenantId: string): Promise<AiRoutingPolicyResponse> {
    const existing = await this.loadManageableRow('delete a routing policy', id, tenantId);
    const before = AiRoutingPolicyDtoMapper.toResponse(existing);
    const deleted = await this.aiRoutingPolicyRepository.softDelete(id, this.requestUserId ?? undefined, this.crossTenantLane(tenantId));
    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: deleted.id,
      data: {
        taskKey: deleted.taskKey,
        policyTenantId: deleted.tenantId,
        policyVersion: deleted.policyVersion,
        before,
        after: AiRoutingPolicyDtoMapper.toResponse(deleted),
      },
    });
    return AiRoutingPolicyDtoMapper.toResponse(deleted);
  }

  // ─────────────────────── ordered task defaults (TASK-1166) ───────────────────────

  async getTaskDefaults(tenantId: string, taskKey: string, tier: TaskDefaultTier): Promise<TaskDefaultsResponse> {
    const tierTenantId = this.assertMayManageTier('read task defaults', tenantId, taskKey, tier);
    // Explicit `tenantId` filter on the base client, the tier tenant having just been authorised:
    // the extended client hides DELETED rows, and the tier version counts them.
    const rows = await this.readTierRows(this.databaseService.baseClient, tierTenantId, taskKey);
    return this.toTaskDefaults(tierTenantId, taskKey, tier, rows);
  }

  /**
   * See the interface. Why ONE transaction: `priority` is writable on a DRAFT only, so a new order
   * is new rows, and a client doing "create, activate, elect, delete" step by step could stop half
   * way with a tier that has no default (selection is fail-closed, so that is an outage).
   *
   * Replaced rows are ARCHIVED, not deleted, exactly as `activate` supersedes a revision: each stays
   * addressable as an audit "before" and a rollback target. Every archive is a compare-and-set on
   * the version read inside the transaction, and the partial unique index on `isDefault` refuses a
   * second concurrent replace at commit, so two admins cannot both win.
   */
  async replaceTaskDefaults(tenantId: string, taskKey: string, dto: ReplaceTaskDefaultsRequest): Promise<TaskDefaultsResponse> {
    const candidates = dto.candidates ?? [];
    if (candidates.length < 1 || candidates.length > TASK_DEFAULTS_PER_TIER) {
      throw new BadRequestException(
        `A task default holds one to ${TASK_DEFAULTS_PER_TIER} models (a primary and up to two fallbacks); got ${candidates.length}.`,
      );
    }
    const targets = candidates.map((c) => `${c.modelId}|${c.providerConnectionId ?? ''}`);
    if (new Set(targets).size !== targets.length) {
      throw new BadRequestException('The same model and provider appear twice. Each position needs a different model or provider.');
    }
    const tierTenantId = this.assertMayManageTier('replace task defaults', tenantId, taskKey, dto.tier);
    for (const candidate of candidates) {
      await this.assertTenantAdminBinding({ providerConnectionId: candidate.providerConnectionId ?? null }, tierTenantId);
      await this.assertModelServesTask(taskKey, candidate.modelId, tierTenantId);
    }
    const expectedVersion = dto.expectedVersion;
    if (expectedVersion === undefined) {
      // `@RequiresIfMatch()` 428s at the HTTP layer first; a non-HTTP caller without a token is refused, never written unguarded.
      throw new OptimisticConcurrencyException(String(ResourceType.AiRoutingPolicy), `${tierTenantId}:${taskKey}`, {
        expectedVersion,
        currentVersion: undefined,
      });
    }

    const outcome = await this.unitOfWork.runInTransaction(async (tx) => {
      const rows = await this.readTierRows(tx, tierTenantId, taskKey);
      const currentVersion = tierVersion(rows);
      if (currentVersion !== expectedVersion) {
        throw new OptimisticConcurrencyException(String(ResourceType.AiRoutingPolicy), `${tierTenantId}:${taskKey}`, {
          expectedVersion,
          currentVersion,
        });
      }
      const served = rows.filter((row) => row.status === AiRoutingPolicyStatus.ACTIVE && row.resourceStatus !== ResourceStatusType.DELETED);
      const chain = liveChain(rows);
      const unchanged =
        served.length === chain.length &&
        chain.length === candidates.length &&
        chain[0]?.isDefault === true &&
        chain.every((row, index) => `${row.modelId}|${row.providerConnectionId ?? ''}` === targets[index]);
      if (unchanged) return { rows, archived: [], created: [] };

      const archived: { before: AiRoutingPolicyResponse; after: AiRoutingPolicyEntity }[] = [];
      for (const row of served) {
        const before = AiRoutingPolicyDtoMapper.toResponse(row);
        row.status = AiRoutingPolicyStatus.ARCHIVED;
        row.isDefault = false;
        if (this.requestUserId) row.updatedBy = this.requestUserId;
        archived.push({ before, after: await this.aiRoutingPolicyRepository.updateWithVersion(row.id, row, row.version, tx) });
      }
      // A DRAFT or ARCHIVED row elected through `setDefault` would collide with the new default on the partial unique index.
      await this.aiRoutingPolicyRepository.clearDefaultFor(tierTenantId, taskKey, null, tx, this.requestUserId ?? undefined);

      const previousDefault = chain.find((row) => row.isDefault) ?? null;
      let policyVersion = rows.reduce((max, row) => Math.max(max, row.policyVersion), 0);
      const activatedAt = new Date();
      const created: AiRoutingPolicyEntity[] = [];
      for (const [index, candidate] of candidates.entries()) {
        policyVersion += 1;
        const entity = AiRoutingPolicyFactory.CreateAiRoutingPolicy({
          tenantId: tierTenantId,
          taskKey,
          taskKind: AI_TASK_KIND_BY_TASK_KEY[taskKey as keyof typeof AI_TASK_KIND_BY_TASK_KEY] ?? null,
          displayName: candidate.displayName ?? null,
          providerConnectionId: candidate.providerConnectionId ?? null,
          modelId: candidate.modelId,
          modelRef: null,
          isDefault: index === 0,
          enabled: true,
          priority: index,
          policyVersion,
          status: AiRoutingPolicyStatus.ACTIVE,
          activatedAt,
          supersedesVersion: index === 0 ? (previousDefault?.policyVersion ?? null) : null,
          createdBy: this.requestUserId ?? undefined,
        });
        created.push(await this.aiRoutingPolicyRepository.create(entity, tx));
      }
      return { rows: await this.readTierRows(tx, tierTenantId, taskKey), archived, created };
    });

    // After the commit: a rolled-back replace must leave no audit trace of writes that never happened.
    for (const { before, after } of outcome.archived) {
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: after.id,
        data: {
          taskKey,
          policyTenantId: tierTenantId,
          policyVersion: after.policyVersion,
          reason: 'replaced',
          before,
          after: AiRoutingPolicyDtoMapper.toResponse(after),
        },
      });
    }
    for (const row of outcome.created) {
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: row.id,
        createdAt: row.createdAt,
        data: {
          taskKey,
          policyTenantId: tierTenantId,
          policyVersion: row.policyVersion,
          reason: 'replacement',
          before: null,
          after: AiRoutingPolicyDtoMapper.toResponse(row),
        },
      });
    }
    return this.toTaskDefaults(tierTenantId, taskKey, dto.tier, outcome.rows);
  }

  async getPlatformTaskDefaults(): Promise<PlatformTaskDefaultsResponse[]> {
    // `AiRoutingPolicy`, `AiModel` and `AiProviderConnection` are SYSTEM-shared reads, so a tenant
    // admin reads the platform rows on its own client. Only names leave this method.
    const chains = await Promise.all(
      TENANT_ELECTABLE_TASK_KEYS.map(async (taskKey) => {
        const rows = await this.readCandidateRows([SYSTEM_TENANT_ID], taskKey);
        const seen = new Set<string>();
        const ordered = liveChain(rows).filter((row) => !!row.modelId && !seen.has(row.modelId) && !!seen.add(row.modelId));
        return { taskKey, rows: ordered };
      }),
    );
    const modelIds = [...new Set(chains.flatMap((chain) => chain.rows.map((row) => row.modelId as string)))];
    const rowConnectionIds = chains.flatMap((chain) => chain.rows.map((row) => row.providerConnectionId).filter((id): id is string => !!id));
    const models = modelIds.length > 0 ? await this.aiModelRepository.findAll({ filters: { id: { in: modelIds } } as never }) : [];
    const modelById = new Map(models.filter((model) => model.resourceStatus === ResourceStatusType.ENABLED).map((model) => [model.id, model]));
    // TASK-1168 follow-up: a row that names no connection is named after the model's own connection, else the
    // provider's SYSTEM connection, so the console never shows a raw provider id ("lm-studio") as a name.
    const connectionIds = [...new Set([...rowConnectionIds, ...models.map((m) => m.sourceConnectionId).filter((id): id is string => !!id)])];
    const providers = [...new Set(models.map((m) => m.provider).filter((p): p is string => !!p && p !== IN_PROCESS_PROVIDER))];
    const [byId, byProvider] = await Promise.all([
      connectionIds.length > 0 ? this.aiProviderConnectionRepository.findAll({ filters: { id: { in: connectionIds } } as never }) : [],
      providers.length > 0
        ? this.aiProviderConnectionRepository.findAll({ filters: { tenantId: SYSTEM_TENANT_ID, provider: { in: providers } } as never })
        : [],
    ]);
    const connectionById = new Map(byId.filter((c) => c.tenantId === SYSTEM_TENANT_ID).map((c) => [c.id, c]));
    // The provider's default SYSTEM row is the one whose slug is the provider id; any other row of it otherwise.
    const systemByProvider = new Map<string, (typeof byProvider)[number]>();
    for (const c of byProvider.filter((row) => row.tenantId === SYSTEM_TENANT_ID)) {
      const held = systemByProvider.get(c.provider);
      if (!held || (c.slug === c.provider && held.slug !== held.provider)) systemByProvider.set(c.provider, c);
    }

    return chains.map(({ taskKey, rows }) => {
      const named: PlatformTaskDefaultModel[] = [];
      for (const row of rows) {
        const model = modelById.get(row.modelId as string);
        if (!model || named.length >= TASK_DEFAULTS_PER_TIER) continue;
        const connection = row.providerConnectionId ? connectionById.get(row.providerConnectionId) : undefined;
        const provider = connection?.provider ?? model.provider ?? null;
        const namedBy =
          connection ??
          (model.sourceConnectionId ? connectionById.get(model.sourceConnectionId) : undefined) ??
          (provider ? systemByProvider.get(provider) : undefined);
        named.push({
          position: named.length,
          modelId: model.id,
          modelSlug: model.slug,
          modelName: model.name ?? model.slug,
          provider,
          providerName: namedBy ? namedBy.name?.trim() || namedBy.provider : provider === IN_PROCESS_PROVIDER ? 'HOPE' : provider,
        });
      }
      return { taskKey, models: named };
    });
  }

  async countTenantOverrides(): Promise<TaskDefaultOverrideCountResponse[]> {
    this.assertSuperAdmin('count tenants with their own task defaults');
    // ONE grouped query across every tenant — the platform admin's cross-tenant read, hence the
    // base client. The live predicate is `findCandidates`' default (ACTIVE, ENABLED, enabled).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the unscoped client's delegate map is not indexable by a model name known only at runtime
    const baseClient = this.databaseService.baseClient as unknown as Record<string, any>;
    const groups: { taskKey: string; tenantId: string }[] = await baseClient.aiRoutingPolicy.groupBy({
      by: ['taskKey', 'tenantId'],
      where: { tenantId: { not: SYSTEM_TENANT_ID }, status: AiRoutingPolicyStatus.ACTIVE, resourceStatus: ResourceStatusType.ENABLED, enabled: true },
    });
    const byKey = new Map<string, string[]>(AI_TASK_KEYS.map((key) => [key, []]));
    for (const group of groups) byKey.get(group.taskKey)?.push(group.tenantId);
    return [...byKey.entries()].map(([taskKey, tenantIds]) => ({ taskKey, tenantCount: tenantIds.length, tenantIds }));
  }

  async listPlatformDefaultsOff(): Promise<PlatformDefaultsOffResponse[]> {
    this.assertSuperAdmin('list tenants with platform defaults off');
    // Two reads for every tenant at once (the four keys' rows incl. SYSTEM; the live tenants) — the
    // platform admin's cross-tenant read, hence the base client.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the unscoped client's delegate map is not indexable by a model name known only at runtime
    const baseClient = this.databaseService.baseClient as unknown as Record<string, any>;
    const [tenants, rows] = await Promise.all([
      baseClient.tenant.findMany({ where: { resourceStatus: ResourceStatusType.ENABLED }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      baseClient.globalSetting.findMany({
        where: { key: { in: PLATFORM_DEFAULTS_KEYS }, resourceStatus: ResourceStatusType.ENABLED },
        select: { tenantId: true, key: true, value: true },
      }),
    ]);
    return computePlatformDefaultsOff(tenants, rows);
  }

  /** Who may touch which tier, and which tenant's rows that tier is. Returns the tier tenant. */
  private assertMayManageTier(action: string, tenantId: string, taskKey: string, tier: TaskDefaultTier): string {
    this.assertKnownTaskKey(taskKey);
    if (tier === 'system') {
      this.assertSuperAdmin(action);
      return SYSTEM_TENANT_ID;
    }
    if (tenantId === SYSTEM_TENANT_ID) {
      throw new BadRequestException("The platform default is the 'system' tier; the 'tenant' tier needs a customer tenant.");
    }
    this.assertSameTenantUnlessSuperAdmin(action, tenantId);
    this.assertMayManage(action, taskKey, tenantId);
    return tenantId;
  }

  /** Every row of one (tenant, taskKey), DELETED included, through `client` (a transaction or the base client). */
  private async readTierRows(client: unknown, tenantId: string, taskKey: string): Promise<AiRoutingPolicyEntity[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the unscoped client's delegate map is not indexable by a model name known only at runtime
    const rows = await (client as Record<string, any>).aiRoutingPolicy.findMany({
      where: { tenantId, taskKey },
      orderBy: [{ policyVersion: 'desc' }],
    });
    const mapper = AiRoutingPolicyEntityMapper.getInstance();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows carry the Prisma-generated row type the mapper accepts structurally but not nominally
    return (rows as any[]).map((row) => mapper.toDomainEntity(row));
  }

  private toTaskDefaults(tenantId: string, taskKey: string, tier: TaskDefaultTier, rows: AiRoutingPolicyEntity[]): TaskDefaultsResponse {
    return {
      tenantId,
      taskKey,
      tier,
      version: tierVersion(rows),
      candidates: liveChain(rows).map((row) => AiRoutingPolicyDtoMapper.toResponse(row)),
    };
  }

  // ───────────────────────────── resolution ──────────────────────────────

  /**
   * Read the ORDERED CANDIDATE CHAIN for one selection across an EXPLICIT set
   * of tenant ids.
   *
   * The ids are always exactly `[requestTenant, SYSTEM]` — built at the one call
   * site in `getEffective`, never assembled here — which is the first of the two
   * guarantees that the Global customer tenant `50000000-…` cannot enter the
   * cascade. The second is the tenant-scope extension on the non-lane path,
   * which pins `tenantId IN [caller, SYSTEM]` itself and throws on any other
   * pinned value.
   *
   * ACTIVE + ENABLED + `enabled = true` only: a DRAFT revision has not been
   * promoted, a soft-deleted row is gone, and a parked candidate is one an
   * administrator switched off without destroying.
   */
  private async readCandidateRows(tenantIds: string[], taskKey: string, options: { includeParked?: boolean } = {}): Promise<AiRoutingPolicyEntity[]> {
    const tx = this.crossTenantReadLane(tenantIds);
    return this.aiRoutingPolicyRepository.findCandidates(tenantIds, taskKey, tx, options);
  }

  /**
   * Derive one ROW's funding tier from the connection its FK names.
   *
   * Two lookups, on purpose. The FK gives the exact connection ROW, but funding
   * and the DISABLED veto are decided by `resolveConnection`, which is the only
   * place that implements AiProviderConnection's three states (no row = no
   * opinion so the platform default applies; enabled + keyed = the tenant wins;
   * disabled = a VETO in BOTH tiers). Deriving funding straight off
   * `connection.tenantId` would get the BYOK/CLOUD answer right and silently
   * lose the veto — so the FK is used to learn WHICH provider, and the cascade
   * is still asked WHO PAYS.
   *
   * `null` funding means no tier serves it, which the gates treat as
   * `CONNECTION_UNRESOLVED` (fail-closed).
   */
  private async fundRow(row: AiRoutingPolicyEntity, tenantId: string, rank: number): Promise<FundedCandidate> {
    const refs = await this.resolveRefs(row);
    const candidate = rowToCandidate(row as unknown as ProviderConfigurationRow, refs, rank);

    // A configuration served by no provider connection at all — an in-process
    // `apps/nlp` model, for instance — is not "unfunded", it is not vendor-paid.
    // It resolves as platform-funded so a selection that never had a connection
    // keeps working exactly as it did through `AiTaskDefault`.
    if (!row.providerConnectionId) {
      return { candidate, funding: row.tenantId === SYSTEM_TENANT_ID ? 'CLOUD' : 'BYOK' };
    }
    if (!refs.connectionProvider) {
      // The FK named a connection this caller cannot read. Never admit a hop
      // because its check was unavailable.
      return { candidate, funding: null };
    }

    try {
      const service = (refs.connectionService as ProviderService | null) ?? ROUTING_CONNECTION_SERVICE;
      const resolved = await this.providerConnectionService.resolveConnection(service, refs.connectionProvider, tenantId);
      if (!resolved) return { candidate, funding: null };
      // 'tenant' = the tenant's own BYO row paid; 'system' = the platform
      // default did. These are the wire labels for the same two facts.
      return { candidate, funding: resolved.source === 'system' ? 'CLOUD' : 'BYOK' };
    } catch (error) {
      // Funding is a display label; a lookup that cannot answer degrades to "unknown".
      if (!isNotFoundError(error)) {
        this.logger.warn({ message: 'Routing funding lookup failed', error, tenantId, provider: refs.connectionProvider });
      }
      return { candidate, funding: null };
    }
  }

  /**
   * Turn a row's two FKs into the NAMES the rest of the plane speaks in — the
   * connection's `(service, provider)` and the model's `slug`.
   *
   * Both reads are best-effort and independently nullable. A dangling FK cannot
   * happen (`ON DELETE RESTRICT`), but a row a caller may not READ can — and the
   * honest answer there is "unresolved", which fails closed one layer up, not an
   * exception that would take down an unrelated candidate's resolution.
   */
  private async resolveRefs(row: AiRoutingPolicyEntity): Promise<ConfigurationRefs> {
    const refs: ConfigurationRefs = {};
    if (row.providerConnectionId) {
      const connection = await this.aiProviderConnectionRepository.findById(row.providerConnectionId).catch(
        fallbackOnNotFound(null, {
          logger: this.logger,
          message: 'Routing policy provider connection lookup failed',
          meta: { providerConnectionId: row.providerConnectionId },
        }),
      );
      refs.connectionProvider = connection?.provider ?? null;
      refs.connectionService = connection?.service ?? null;
    }
    if (row.modelId) {
      const model = await this.aiModelRepository
        .findById(row.modelId)
        .catch(fallbackOnNotFound(null, { logger: this.logger, message: 'Routing policy model lookup failed', meta: { modelId: row.modelId } }));
      refs.modelSlug = model?.slug ?? null;
    }
    return refs;
  }

  /**
   * Resolve a catalogue slug on the TWO-TIER cascade — the tenant's own row
   * first, the SYSTEM catalogue only on absence.
   *
   * The same cascade the runtime election uses (the retired
   * `AiTaskDefaultService.resolveEnabledModelBySlug` had this shape), and
   * deliberately so: an import must land on exactly the model the same slug
   * would select at runtime, or the imported configuration would resolve to
   * something the operator did not choose.
   */
  private async resolveModelBySlugForTenant(slug: string, tenantId: string): Promise<{ id: string } | null> {
    if (tenantId !== SYSTEM_TENANT_ID) {
      const own = await this.aiModelRepository
        .findBySlug(tenantId, slug)
        .catch(fallbackOnNotFound(null, { logger: this.logger, message: 'Model slug lookup failed', meta: { modelSlug: slug, tenantId } }));
      if (own) return own;
    }
    return this.aiModelRepository
      .findBySlug(SYSTEM_TENANT_ID, slug)
      .catch(
        fallbackOnNotFound(null, { logger: this.logger, message: 'Model slug lookup failed', meta: { modelSlug: slug, tenantId: SYSTEM_TENANT_ID } }),
      );
  }

  /** Servable = credential resolves AND the router has not ejected it. */
  private isServable(
    entry: FundedCandidate,
    unhealthy: Set<string>,
    rejected: { candidate: RoutingCandidate; reason: RoutingHopRejection }[],
  ): boolean {
    if (entry.funding === null) {
      rejected.push({ candidate: entry.candidate, reason: RoutingHopRejection.ConnectionUnresolved });
      return false;
    }
    if (unhealthy.has(entry.candidate.connectionRef)) {
      rejected.push({ candidate: entry.candidate, reason: RoutingHopRejection.ProviderUnhealthy });
      return false;
    }
    return true;
  }

  /**
   * The three hard gates, applied to every hop against the primary and
   * bounded by `fallback.maxDepth`. A refused hop is recorded with its reason
   * and the walk CONTINUES — a later candidate may still be legal — but the
   * depth cap counts only ADMITTED hops, so a chain can never exceed it.
   */
  private buildFallbackChain(
    primary: FundedCandidate,
    rest: FundedCandidate[],
    contract: RoutingFallbackContract,
    unhealthy: Set<string>,
    rejected: { candidate: RoutingCandidate; reason: RoutingHopRejection }[],
  ): FundedCandidate[] {
    const chain: FundedCandidate[] = [];
    for (const hop of rest) {
      if (chain.length >= contract.maxDepth) {
        rejected.push({ candidate: hop.candidate, reason: RoutingHopRejection.FallbackDepthExceeded });
        continue;
      }
      if (unhealthy.has(hop.candidate.connectionRef)) {
        rejected.push({ candidate: hop.candidate, reason: RoutingHopRejection.ProviderUnhealthy });
        continue;
      }
      const refusal = evaluateHop(primary, hop, contract);
      if (refusal) {
        rejected.push({ candidate: hop.candidate, reason: refusal });
        continue;
      }
      chain.push(hop);
    }
    return chain;
  }

  /**
   * an explicitly named provider.
   *
   * `STRICT` (the platform default) closes the chain outright: the named
   * provider serves or the request is refused with `provider_unavailable`.
   * `STRICT_UNLESS_OPTED_IN` opens it only on a per-request `allowFallbacks`,
   * and even then the three hard gates still bound every hop.
   * `POLICY_MAY_OVERRIDE` lets the policy chain apply as normal.
   *
   * The named provider is anchored as the PRIMARY in every mode, so a hop is
   * always measured against what the caller asked for — not against the
   * policy's own first choice.
   */
  private resolveExplicit(
    base: EffectiveRoutingPolicyResponse,
    winner: AiRoutingPolicyEntity,
    funded: FundedCandidate[],
    contract: RoutingFallbackContract,
    options: ResolveRoutingOptions,
    unhealthy: Set<string>,
  ): EffectiveRoutingPolicyResponse {
    const named = options.explicitProvider as string;
    const rejected: { candidate: RoutingCandidate; reason: RoutingHopRejection }[] = [];
    const index = funded.findIndex((entry) => entry.candidate.connectionRef === named);
    if (index < 0) {
      return {
        ...base,
        rejection: {
          code: REJECTION.providerNotInPolicy,
          message: `Provider '${named}' is not a candidate of routing policy '${winner.id}' for task '${winner.taskKey}'.`,
          retryable: false,
        },
      };
    }

    const target = funded[index];
    if (!this.isServable(target, unhealthy, rejected)) {
      return {
        ...base,
        rejectedCandidates: rejected.map((r) => AiRoutingPolicyDtoMapper.toRejectedCandidate(r.candidate, r.reason)),
        rejection: {
          code: REJECTION.providerUnavailable,
          message:
            `Provider '${named}' was named explicitly but cannot serve. ` +
            'No substitution is made: substituting a provider a caller named would move PHI to a vendor they did not choose, and there is no ' +
            'standard header to tell them (RFC 9111 obsoleted `Warning`). Retry when the provider recovers, or opt in to fallbacks explicitly.',
          // ProviderUnhealthy recovers on its own; an unresolvable connection
          // needs a configuration change before a retry can succeed.
          retryable: rejected[0]?.reason === RoutingHopRejection.ProviderUnhealthy,
        },
      };
    }

    const mode = winner.explicitProviderMode;
    const fallbacksPermitted =
      mode === AiExplicitProviderMode.POLICY_MAY_OVERRIDE ||
      (mode === AiExplicitProviderMode.STRICT_UNLESS_OPTED_IN && options.allowFallbacks === true);

    let chain: FundedCandidate[] = [];
    if (fallbacksPermitted) {
      chain = this.buildFallbackChain(target, [...funded.slice(0, index), ...funded.slice(index + 1)], contract, unhealthy, rejected);
    } else {
      for (const other of [...funded.slice(0, index), ...funded.slice(index + 1)]) {
        rejected.push({ candidate: other.candidate, reason: RoutingHopRejection.ExplicitProviderStrict });
      }
    }

    return {
      ...base,
      primary: AiRoutingPolicyDtoMapper.toResolvedCandidate(target, 0),
      fallbackChain: chain.map((entry, step) => AiRoutingPolicyDtoMapper.toResolvedCandidate(entry, step + 1)),
      rejectedCandidates: rejected.map((r) => AiRoutingPolicyDtoMapper.toRejectedCandidate(r.candidate, r.reason)),
      relaxedGates: fallbacksPermitted ? this.relaxedGates(contract) : [],
      rejection: null,
    };
  }

  /** Which of the three gates the author explicitly turned off. Empty is the default posture. */
  private relaxedGates(contract: RoutingFallbackContract): string[] {
    const relaxed: string[] = [];
    if (!contract.requireSameResidencyClass) relaxed.push('requireSameResidencyClass');
    if (!contract.requireBaaCovered) relaxed.push('requireBaaCovered');
    if (contract.crossFundingAllowed) relaxed.push('crossFundingAllowed');
    return relaxed;
  }

  private baseResolution(tenantId: string, taskKey: string, source: string | null, winner: AiRoutingPolicyEntity): EffectiveRoutingPolicyResponse {
    return {
      tenantId,
      taskKey,
      source,
      policyId: winner.id,
      policyVersion: winner.policyVersion,
      strategy: winner.strategy,
      explicitProviderMode: winner.explicitProviderMode,
      primary: null,
      fallbackChain: [],
      rejectedCandidates: [],
      rejection: null,
      relaxedGates: [],
      health: winner.healthJson ?? null,
      maxConcurrentStreams: winner.maxConcurrentStreams ?? null,
      requestsPerMinute: winner.requestsPerMinute ?? null,
      tokensPerMinute: winner.tokensPerMinute ?? null,
    };
  }

  private emptyResolution(
    tenantId: string,
    taskKey: string,
    source: string | null,
    rejection: EffectiveRoutingPolicyResponse['rejection'],
  ): EffectiveRoutingPolicyResponse {
    return {
      tenantId,
      taskKey,
      source,
      policyId: null,
      policyVersion: null,
      strategy: null,
      explicitProviderMode: null,
      primary: null,
      fallbackChain: [],
      rejectedCandidates: [],
      rejection,
      relaxedGates: [],
      health: null,
      maxConcurrentStreams: null,
      requestsPerMinute: null,
      tokensPerMinute: null,
    };
  }

  // ────────────────────────────── internals ──────────────────────────────

  /**
   * The one privilege boundary on this plane. 403, not 404: the caller is
   * addressing a resource legitimately and the rule is "you may not do this".
   * A cross-tenant ID is a different question and still answers 404
   * ({@link loadOwnedRow}).
   */
  private assertSuperAdmin(action: string): void {
    if (!isSuperAdmin(this.requestUser)) {
      throw new ForbiddenException(`Provider routing policies are managed by super administrators only; you may not ${action}.`);
    }
  }

  /**
   * TASK-1150 AC-38 — the second, narrower boundary: a tenant admin on its OWN tenant, for the keys
   * in {@link TENANT_ELECTABLE_TASK_KEYS}. Anything else asks for what {@link assertSuperAdmin} asks.
   * The route's permission (`manage:GlobalSetting`, tenant-scoped, the same one the provider
   * connection screen needs) is what makes the caller an admin; this decides the key and the tenant.
   */
  private assertMayManage(action: string, taskKey: string, tenantId: string): void {
    if (isSuperAdmin(this.requestUser)) return;
    if (isTenantElectableTaskKey(taskKey) && tenantId === this.tenantId && tenantId !== SYSTEM_TENANT_ID) return;
    this.assertSuperAdmin(action);
  }

  private assertSameTenantUnlessSuperAdmin(action: string, tenantId: string): void {
    if (tenantId !== this.tenantId || tenantId === SYSTEM_TENANT_ID) this.assertSuperAdmin(action);
  }

  /** Foreign id: 404, before anything is said about it. Own row of a closed key: 403, as it always was. */
  private async loadManageableRow(action: string, id: string, tenantId: string): Promise<AiRoutingPolicyEntity> {
    this.assertSameTenantUnlessSuperAdmin(action, tenantId);
    const row = await this.loadOwnedRow(id, tenantId);
    this.assertMayManage(action, row.taskKey, tenantId);
    return row;
  }

  /**
   * TASK-1150 AC-38 — what a tenant admin's row may NAME. The model check is
   * {@link assertModelServesTask}; this closes the ways around it:
   *   - `modelRef` and `candidates` name things no ownership check can read, so a tenant row names
   *     a catalogue model or nothing;
   *   - a connection must be the tenant's own. Another tenant's id is the house 404, and a SYSTEM
   *     one is refused outright: leaving it empty already reaches the platform credential through
   *     the cascade, where the veto and the entitlement apply. Naming it would add nothing but a
   *     way past them.
   */
  private async assertTenantAdminBinding(
    dto: { modelRef?: string | null; candidates?: unknown; providerConnectionId?: string | null },
    tenantId: string,
  ): Promise<void> {
    if (isSuperAdmin(this.requestUser)) return;
    if (dto.modelRef || dto.candidates !== undefined) {
      throw new BadRequestException('A tenant task default names a catalogue model: supply `modelId`, not `modelRef` or `candidates`.');
    }
    if (!dto.providerConnectionId) return;
    const connection = await this.aiProviderConnectionRepository.findById(dto.providerConnectionId).catch(
      fallbackOnNotFound(null, {
        logger: this.logger,
        message: 'Routing policy connection lookup failed',
        meta: { providerConnectionId: dto.providerConnectionId, tenantId },
      }),
    );
    if (connection?.tenantId === SYSTEM_TENANT_ID) {
      throw new ForbiddenException({
        code: 'ROUTING_SYSTEM_CONNECTION_NOT_NAMEABLE',
        message: 'Leave the connection empty to use the platform credential: it is reached through the provider cascade, where your entitlement applies.',
      });
    }
    if (!connection || connection.tenantId !== tenantId) {
      throw new NotFoundException(`AiProviderConnection '${dto.providerConnectionId}' was not found in this tenant.`);
    }
  }

  private assertKnownTaskKey(taskKey: string): void {
    if (!(AI_TASK_KEYS as readonly string[]).includes(taskKey)) {
      throw new ArgumentInvalidException(`Unknown AI task key '${taskKey}'. Expected one of: ${AI_TASK_KEYS.join(', ')}`);
    }
  }

  /**
   * a configuration must name something to route TO.
   *
   * `modelId` (the catalogue FK) or `modelRef` (a provider-side id for a model
   * the catalogue does not carry) satisfies it. A pre-844 body that supplies
   * only `candidates` is still accepted and validated the old way, so the
   * re-grain does not break a caller that has not migrated.
   */
  /**
   * A routing row may not bind a model that cannot serve its task.
   *
   * TASK-881 retired the `AiTaskDefault` facade and this was the one check the
   * routing service never inherited: `upsertRow` refused a slug whose registry
   * row declared an incompatible `taskType`. Without it a super admin could
   * elect a span extractor as the `harness.judge` default and the failure
   * surfaced at inference time as an unusable model rather than at write time
   * as a rejected request.
   *
   * TWO answers, deliberately different:
   *   - a model that does not resolve, or that belongs to ANOTHER tenant, is a
   *     404 — the cross-tenant posture, so this write surface is not an
   *     existence oracle over other tenants' catalogues; and
   *   - a model the caller CAN see whose task type does not serve the key is a
   *     409 with a named code, because the caller's problem is a conflict
   *     between two things it named, not a missing resource.
   *
   * Skipped entirely when the row names a `modelRef` instead: that is a
   * provider-native id for a model the catalogue does not carry, so there is no
   * `taskType` to compare against and refusing it would forbid the case the
   * field exists for.
   */
  private async assertModelServesTask(taskKey: string, modelId: string | null | undefined, tenantId: string): Promise<void> {
    if (!modelId) return;

    const model = await this.aiModelRepository.findByIdOrNull(modelId, this.crossTenantLane(tenantId));
    if (!model || (model.tenantId !== tenantId && model.tenantId !== SYSTEM_TENANT_ID)) {
      throw new NotFoundException(`AiModel '${modelId}' was not found in this tenant or the platform catalogue.`);
    }

    const accepted = AI_TASK_MODEL_TASK_TYPES[taskKey as AiTaskKey];
    // `assertKnownTaskKey` runs first on create, and `update` reads the key off
    // a persisted row, so an unclassified key cannot reach here. Guarded anyway:
    // selection is fail-closed platform-wide, and "nobody classified this" must
    // never read as "anything serves it".
    if (!accepted) {
      throw new ConflictException({
        code: 'ROUTING_TASK_UNCLASSIFIED',
        message: `AI task '${taskKey}' declares no compatible model task type, so no model can be bound to it.`,
      });
    }
    if (!accepted.includes(model.taskType)) {
      throw new ConflictException({
        code: 'ROUTING_MODEL_TASK_MISMATCH',
        message:
          `Model '${model.slug}' declares taskType '${model.taskType}', which cannot serve AI task '${taskKey}' ` +
          `(expected ${accepted.join(' or ')}).`,
      });
    }
    this.assertModelDeclaresJudgeLane(taskKey, model);
    await this.assertModelInPlanTier(model, tenantId);
  }

  /**
   * TASK-1150 — the plan bounds the SYSTEM catalogue on the write path as `getCatalogue` bounds it on
   * the read: a model the catalogue hides cannot be elected by id. A tenant's own row is its own
   * account's model, and SYSTEM writes its own platform defaults. A plan that cannot be read fails
   * closed: the lookup error propagates.
   */
  private async assertModelInPlanTier(model: { slug: string; tenantId: string; tags?: string[] | null }, tenantId: string): Promise<void> {
    if (model.tenantId !== SYSTEM_TENANT_ID || tenantId === SYSTEM_TENANT_ID || !this.tenantRepository) return;
    const tenant = await this.tenantRepository.findById(tenantId);
    if (modelAllowedForTier(model.tags, modelTierForPlan(tenant.plan ?? null))) return;
    throw new ConflictException({
      code: 'ROUTING_MODEL_ABOVE_PLAN_TIER',
      message: `Model '${model.slug}' is not included in this tenant's plan, so it cannot be its task default.`,
    });
  }

  /**
   * TASK-1050 (README §12.2) — a judge-lane key may bind only a model capable of that lane
   * (`assertRoutingModelServesJudgeLane`: the four safety-judge keys need the lane declared; `guardrail.validate`
   * refuses a model that declares a judge capability WITHOUT `medical_validation`). Enforced HERE, on the routing write path, so
   * no caller — `/guardrails/control`, `/ai-providers`, an import — can elect a judge for a lane it cannot
   * answer. 400 `JUDGE_LANE_UNSUPPORTED`: the request names an incapable model, which is a bad request.
   */
  private assertModelDeclaresJudgeLane(taskKey: string, model: { id: string; slug: string; metaData?: unknown }): void {
    assertRoutingModelServesJudgeLane(taskKey, model);
  }

  private assertBindingUsable(dto: { modelId?: string | null; modelRef?: string | null; candidates?: unknown }): void {
    if (dto.modelId || dto.modelRef) return;
    if (dto.candidates !== undefined) {
      this.assertCandidatesUsable(dto.candidates);
      return;
    }
    throw new ArgumentInvalidException(
      'A routing configuration must name a model: supply `modelId` (an AiModel in the tenant or platform catalogue) or `modelRef` ' +
        '(the provider-side model id, e.g. an Azure deployment name).',
    );
  }

  /**
   * At least one candidate must survive parsing. `parseCandidates` DROPS an
   * entry missing `residency` or `baaCovered` rather than defaulting it, so a
   * body full of malformed candidates would otherwise persist as a policy that
   * can never route — and, worse, would look authored.
   */
  private assertCandidatesUsable(raw: unknown): void {
    if (parseCandidates(raw).length === 0) {
      throw new ArgumentInvalidException(
        'At least one usable routing candidate is required. Every candidate needs a non-empty `connectionRef`, `model` and `residency`, and a boolean ' +
          '`baaCovered` — the last two are read by the §3A.4 residency and BAA gates, so they are never defaulted on your behalf.',
      );
    }
  }

  /**
   * Load a row and prove it belongs to the scoped tenant.
   *
   * A row owned by another tenant answers 404, never 403 — the 404-over-403
   * posture: a privilege message would confirm the id exists somewhere.
   */
  private async loadOwnedRow(id: string, tenantId: string): Promise<AiRoutingPolicyEntity> {
    const rows = await this.readPolicies([tenantId], { id });
    const row = rows[0];
    if (!row || row.tenantId !== tenantId) {
      throw new NotFoundException(`Routing policy '${id}' was not found.`);
    }
    return row;
  }

  /**
   * Fields an update may touch, given the revision's lifecycle state.
   *
   * ⚠ `isDefault` is deliberately ABSENT and must stay absent. Electing a
   * default is not a field edit: it has to unset the incumbent in the SAME
   * transaction or the partial unique index rejects the write, so it lives on
   * `setDefault` where that is guaranteed. Adding it here would give callers a
   * path that fails intermittently and looks like a database bug.
   */
  private buildUpdateChanges(existing: AiRoutingPolicyEntity, dto: UpdateAiRoutingPolicyRequest): Record<string, unknown> {
    const changes: Record<string, unknown> = {};
    if (dto.killSwitch !== undefined) changes.killSwitch = dto.killSwitch;

    const semanticKeys = [
      'candidates',
      // binding fields are SEMANTIC: changing which model or which
      // connection serves is precisely the kind of edit a served revision must
      // not absorb in place, because it redirects PHI to a different vendor
      // while keeping the revision id an auditor already signed off.
      'displayName',
      'providerConnectionId',
      'modelId',
      'modelRef',
      'enabled',
      'residency',
      'baaCovered',
      'configJson',
      'strategy',
      'explicitProviderMode',
      'priority',
      'match',
      'fallback',
      'health',
      'affinity',
      'maxConcurrentStreams',
      'requestsPerMinute',
      'tokensPerMinute',
    ] as const;
    const semanticEdits = semanticKeys.filter((key) => dto[key] !== undefined);

    if (semanticEdits.length > 0 && existing.status !== AiRoutingPolicyStatus.DRAFT) {
      // a served revision is a rollback target and an audit "before".
      // Rewriting it in place destroys both.
      throw new BadRequestException(
        `Routing policy '${existing.id}' is ${existing.status}; only \`killSwitch\` may change on a revision that is not a DRAFT. ` +
          `Author a new revision and activate it (rejected fields: ${semanticEdits.join(', ')}).`,
      );
    }

    if (dto.candidates !== undefined) {
      this.assertCandidatesUsable(dto.candidates);
      changes.candidatesJson = dto.candidates as JsonValue;
    }
    if (dto.displayName !== undefined) changes.displayName = dto.displayName;
    if (dto.providerConnectionId !== undefined) changes.providerConnectionId = dto.providerConnectionId;
    if (dto.modelId !== undefined) changes.modelId = dto.modelId;
    if (dto.modelRef !== undefined) changes.modelRef = dto.modelRef;
    if (dto.enabled !== undefined) changes.enabled = dto.enabled;
    if (dto.residency !== undefined) changes.residency = dto.residency;
    if (dto.baaCovered !== undefined) changes.baaCovered = dto.baaCovered;
    if (dto.configJson !== undefined) changes.configJson = dto.configJson as JsonValue;
    if (dto.strategy !== undefined) changes.strategy = dto.strategy;
    if (dto.explicitProviderMode !== undefined) changes.explicitProviderMode = dto.explicitProviderMode;
    if (dto.priority !== undefined) changes.priority = dto.priority;
    if (dto.match !== undefined) changes.matchJson = dto.match as JsonValue;
    if (dto.fallback !== undefined) changes.fallbackJson = dto.fallback as JsonValue;
    if (dto.health !== undefined) changes.healthJson = dto.health as JsonValue;
    if (dto.affinity !== undefined) changes.affinityJson = dto.affinity as JsonValue;
    if (dto.maxConcurrentStreams !== undefined) changes.maxConcurrentStreams = dto.maxConcurrentStreams;
    if (dto.requestsPerMinute !== undefined) changes.requestsPerMinute = dto.requestsPerMinute;
    if (dto.tokensPerMinute !== undefined) changes.tokensPerMinute = dto.tokensPerMinute;
    return changes;
  }

  /**
   * The cross-tenant WRITE lane.
   *
   * A super admin's working tenant W is elevated into CLS by the BFF proxy, so
   * writing ANY other tenant's row — the SYSTEM platform default very much
   * included — through the EXTENDED client makes the tenant-scope extension
   * inject W: the create throws `TenantScope: tenantId mismatch`, and the CAS
   * `updateMany` matches 0 rows, producing an eternal 412 despite a correct
   * `If-Match`. Writes are NEVER widened by the SYSTEM-shared-read rule, so
   * `target === SYSTEM` needs the lane exactly as a foreign tenant does. When
   * the target is not the CLS tenant, route through the UNSCOPED base client so
   * the query carries ONLY the explicit tenant filters this service builds.
   * Same lane as `RbacRoleService` and `McpServerAdminService`.
   *
   * Only reachable behind {@link assertSuperAdmin} — every write asserts it.
   */
  private crossTenantLane(targetTenantId: string): CoreDatabaseService['baseClient'] | undefined {
    if (targetTenantId !== this.tenantId && isSuperAdmin(this.requestUser)) {
      return this.databaseService.baseClient;
    }
    return undefined;
  }

  /**
   * The cross-tenant READ lane.
   *
   * Reads DO widen: `AiRoutingPolicy` is a SYSTEM-shared read model, so the
   * extension already resolves `tenantId IN [caller, SYSTEM]`. The lane is
   * needed only for a target outside that pair (a super admin inspecting a
   * tenant other than their working one), or when CLS carries no tenant at all.
   */
  private crossTenantReadLane(tenantIds: string[]): CoreDatabaseService['baseClient'] | undefined {
    const cls = this.tenantId;
    const outsidePair = tenantIds.some((id) => id !== cls && id !== SYSTEM_TENANT_ID);
    if ((outsidePair || !cls) && isSuperAdmin(this.requestUser)) {
      return this.databaseService.baseClient;
    }
    return undefined;
  }

  /**
   * Read policy rows for an EXPLICIT set of tenant ids.
   *
   * `tenantIds` is `[target]` for admin CRUD and exactly `[requestTenant,
   * SYSTEM]` for resolution. There is no call site that passes anything else,
   * which is the first of the two guarantees that `50000000-…` cannot enter
   * the cascade; the second is the tenant-scope extension on the non-lane path,
   * which pins `tenantId IN [caller, SYSTEM]` itself and throws on any other
   * pinned value.
   */
  private async readPolicies(tenantIds: string[], filters: Record<string, unknown>): Promise<AiRoutingPolicyEntity[]> {
    const tx = this.crossTenantReadLane(tenantIds);
    if (tx) {
      const where = { ...filters, tenantId: tenantIds.length === 1 ? tenantIds[0] : { in: tenantIds } };
      // The unscoped client returns the PRISMA-generated row type, whose enum
      // members are structurally identical to but nominally distinct from the
      // domain model's. `AiRoutingPolicyRepository`'s own tx path casts the
      // delegate for the same reason; mirroring it keeps ONE convention.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the unscoped client's delegate map is not indexable by a model name known only at runtime
      const rows = await (tx as unknown as Record<string, any>).aiRoutingPolicy.findMany({ where, orderBy: [{ policyVersion: 'desc' }] });
      const mapper = AiRoutingPolicyEntityMapper.getInstance();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows carry the Prisma-generated row type the mapper accepts structurally but not nominally
      return (rows as any[]).map((row) => mapper.toDomainEntity(row));
    }
    return this.aiRoutingPolicyRepository.findAll({ filters, sort: [{ policyVersion: 'desc' }] });
  }
}
