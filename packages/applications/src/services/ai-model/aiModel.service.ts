import {
  Injectable,
  BadRequestException,
  ConflictException,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { warnAndFallback } from '../../common/swallow-policy';
import { ClsService } from 'nestjs-cls';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AiDeploymentKind,
  AiModelAvailability,
  AiModelEntity,
  AiModelFactory,
  AiModelFormat,
  AiModelRepository,
  AiModelSource,
  AiProviderConnectionEntity,
  AiProviderConnectionRepository,
  AiRoutingPolicyEntity,
  AiRoutingPolicyFactory,
  AiRoutingPolicyRepository,
  AiRoutingPolicyStatus,
  AiTaskKind,
  PLATFORM_DEFAULT_TASK_KEY_BY_KIND,
  CoreDatabaseService,
  ModelCategory,
  ModelTaskType,
  ModelType,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  TenantAiOptOutRepository,
  TenantPlan,
  TenantRepository,
} from '@arcaai/domains';
import { IAiModelService } from './IAiModelService';
import {
  AsrProfileRequest,
  CatalogueModelResponse,
  CatalogueProviderResponse,
  CreateModelRequest,
  ModelCatalogueFilter,
  ModelCatalogueResponse,
  ModelResponse,
  ModelServingFactsRequest,
  NerLabelTaxonomyHygieneRequest,
  PaginatedModelResponse,
  PaginatedRegisteredModelViewResponse,
  RegisterFromProviderRequest,
  RegisterFromProviderResponse,
  RegisterProviderModelEntry,
  SetPlatformDefaultRequest,
  UpdateModelRequest,
} from './dto';
import { AiModelDtoMapper } from './aiModel.dto.mapper';
import { AI_TASK_KIND_BY_TASK_KEY } from '../ai-routing-policy/constants';
import { toCatalogueModel } from './model-catalogue.mapper';
import {
  PLATFORM_DEFAULT_READ_TASK_KEYS,
  isPlatformDefaultKind,
  orderPlatformDefaultKinds,
  platformDefaultKindsByModel,
  splitElectionRows,
} from './platform-default';
import {
  ModelAvailabilityReader,
  availabilityIn,
  emptyTenantAvailability,
  isModelAvailableToTenant,
  type ModelUnavailableReason,
  type PublishScope,
  type TenantAvailabilityContext,
} from './model-availability';
// ONE readiness port, ONE symbol, ONE type set (TASK-890 wave-1 close): the
// catalogue CONSUMES what `services/ai-readiness` declares. It needs only the
// stored-snapshot read — a tenant reading the catalogue must never trigger a
// probe — so it depends on exactly that method, derived from the interface
// rather than restated beside it.
import { IInferenceReadinessService } from '../ai-readiness/IInferenceReadinessService';
import { IVllmPoolsService } from '../model-residency/IVllmPoolsService';
import type { IInferenceReadinessService as InferenceReadinessContract } from '../ai-readiness/IInferenceReadinessService';
import { modelReadinessFrom } from '../ai-readiness/inference-readiness.types';
import type { ModelReadiness } from '../ai-readiness/inference-readiness.types';

type ReadinessSnapshotReader = Pick<InferenceReadinessContract, 'getSnapshot'>;
import {
  ENGINE_SERVED_PROVIDERS,
  MODEL_TASK_TYPE_SERVICE,
  PROVIDER_GROUP_HOPE,
  PROVIDER_TYPES,
  TENANT_SELF_HOST_PROVIDER_ID,
  isProviderTypeId,
  providerTypeOfLegacyProvider,
  isTenantSelfHostProvider,
  mayTenantHold,
  providerClassOf,
  type ProviderClass,
  type ProviderService,
} from '../ai-provider-connection/constants';
import {
  IProviderConnectionService,
  type IProviderConnectionService as IProviderConnectionServicePort,
} from '../ai-provider-connection/IProviderConnectionService';
import type { AiProviderConnectionResponse } from '../ai-provider-connection/dto';
import { isKeylessSelfHostConnection } from '../ai-provider-connection/provider-extras';
import {
  type ByoDeclarableService,
  type ByoModelDeclaration,
  buildByoModelProps,
  byoModelSlug,
  isByoDeclarableService,
  isTaskTypeOfService,
  taskTypesOfService,
} from '../ai-provider-connection/byo-model-declaration';
import { REGISTER_FROM_PROVIDER_ERROR_CODES } from './constants';
import { modelAllowedForTier, modelTierForPlan } from '../entitlements/model-access';
import type { ModelTier } from '../entitlements/entitlements.constants';
import {
  BaseService,
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
  PaginatedQuery,
  enumFilterSpec,
  withFormattedCountProps,
  withFormattedPaginatedProps,
  type FilterFieldTypeMap,
} from '../../common';
import { isSuperAdmin } from '../../common/tenant-guards';
import { assertPlatformRegistryAdmin } from './lifecycle/platform-admin';
import { IActiveUserContext } from '../../interfaces';
import { ModelLifecycleService } from './lifecycle/model-lifecycle.service';
import type { ModelLifecycleStatus } from './lifecycle/model-lifecycle.types';
// The files, not the inference-engine barrel (its module imports the connection module this one imports too).
import { InferenceEngineRegistrationGuard } from '../inference-engine/inference-engine-registration.guard';
import { ProviderSpendMeter } from '../provider-spend-cap/provider-spend-meter';
import { INFERENCE_ENGINE_ERROR_CODES } from '../inference-engine/inference-engine.constants';

/**
 * How a `filters` token coerces on the ADMIN registry grid (TASK-983 R1/R4).
 *
 * An explicit map rather than a `MODEL_FILTER_FIELD_TYPES` registry entry: the
 * registry's `satisfies ModelFilterFieldTypes<T>` guard demands EVERY coercible
 * column of the model, and this surface only needs the columns the grid and the
 * documented query grammar actually address. The enum entries are what turn a
 * bogus facet value (`availability[equals]:NOT_A_MEMBER`) into a 400 naming the
 * allowed members instead of an opaque Prisma 500.
 *
 * Deliberately absent: `languages`, a scalar LIST column — the filter grammar has
 * no array operators (`has`/`hasSome`), see `SCALAR_FILTER_OPERATORS`. Not offered
 * as a facet. `isPlatformDefaultFor` is not a column at all since TASK-1166 OD-16
 * (derived from the SYSTEM routing elections), so it cannot be filtered either.
 */
const AI_MODEL_FILTER_FIELD_TYPES: FilterFieldTypeMap = {
  version: 'number',
  memorySizeMb: 'number',
  gated: 'boolean',
  availabilityCheckedAt: 'date',
  resourceStatusUpdatedAt: 'date',
  createdAt: 'date',
  updatedAt: 'date',
  category: enumFilterSpec(ModelCategory),
  taskType: enumFilterSpec(ModelTaskType),
  modelType: enumFilterSpec(ModelType),
  source: enumFilterSpec(AiModelSource),
  format: enumFilterSpec(AiModelFormat),
  deploymentKind: enumFilterSpec(AiDeploymentKind),
  availability: enumFilterSpec(AiModelAvailability),
  resourceStatus: enumFilterSpec(ResourceStatusType),
  metaData: 'json',
  availabilityDetail: 'json',
};

/**
 * The columns the read-only registry view exposes — the ONLY columns its query
 * may filter, search or sort on. Anything else (bucket identity, checksums,
 * `_metadata`, `availabilityDetail`, …) would let a non-manager probe a hidden
 * value through the query even though the response never carries it.
 */
const REGISTRY_VIEW_QUERY_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'slug',
  'name',
  'description',
  'taskType',
  'libraryName',
  'format',
  'servedBy',
  'deploymentKind',
  'license',
  'gated',
  'languages',
  'memorySizeMb',
  'availability',
  'resourceStatus',
  'updatedAt',
]);
const FILTER_GROUP_KEYS: ReadonlySet<string> = new Set(['AND', 'OR', 'NOT']);

/** Every column a deserialized filter tree names (group keys recursed, not returned). */
function filterFieldsOf(filters: unknown, out: string[] = []): string[] {
  if (Array.isArray(filters)) {
    for (const part of filters) filterFieldsOf(part, out);
  } else if (filters && typeof filters === 'object') {
    for (const [key, value] of Object.entries(filters)) {
      if (FILTER_GROUP_KEYS.has(key)) filterFieldsOf(value, out);
      else out.push(key);
    }
  }
  return out;
}

/** One `(service, provider)` pair's connection facts, resolved once per catalogue read. */
interface ConnectionFacts {
  tenantRow: { id: string; enabled: boolean; hasKey: boolean } | null;
  systemRow: { id: string; enabled: boolean; hasKey: boolean } | null;
  /** The CASCADE's answer — tenant row, else SYSTEM row, `null` on veto / entitlement denial. */
  resolved: { source: 'tenant' | 'system'; hasKey: boolean } | null;
}

/** A usability verdict plus the stable machine token explaining a refusal. */
interface Usability {
  usable: boolean;
  reason: string | null;
}

const USABLE: Usability = { usable: true, reason: null };

/** TASK-1166 — the catalogue's `unusableReason` token for each availability refusal. */
const UNAVAILABLE_REASON: Record<ModelUnavailableReason, string> = {
  // TASK-1188 C-3 — never rendered: a tenant catalogue omits a model not published to it (J3).
  NOT_PUBLISHED: 'not-published',
  NOT_IN_PLAN: 'not-in-plan',
  MODEL_OPTED_OUT: 'model-opted-out',
  PROVIDER_OPTED_OUT: 'provider-opted-out',
  CONNECTION_SUSPENDED: 'connection-suspended',
  // TASK-1188 C-5 — the catalogue context carries no engine states today, so these never fire here.
  ENGINE_NOT_REGISTERED: 'engine-not-registered',
  ENGINE_UNHEALTHY: 'engine-unhealthy',
  // TASK-1188 C-4 — greyed, never hidden: a capped model is listed and not bindable while the cap holds.
  SPEND_CAP_REACHED: 'spend-cap-reached',
};

/**
 * TASK-1188 C-3 — the Prisma clauses that keep a SYSTEM-pinned registry query to the rows published to
 * `publish.tenantId` (the `isUnpublished` rule of `model-availability.ts`, as a `where`). Empty for the
 * platform itself.
 */
function publishedOnlyWhere(publish: PublishScope | null): Record<string, unknown>[] {
  const tenantId = publish?.tenantId;
  if (!publish || !tenantId || tenantId === SYSTEM_TENANT_ID) return [];
  const clauses: Record<string, unknown>[] = [{ OR: [{ limitedToTenants: { isEmpty: true } }, { limitedToTenants: { has: tenantId } }] }];
  if (publish.unpublishedConnectionIds.size > 0) {
    clauses.push({ OR: [{ sourceConnectionId: null }, { sourceConnectionId: { notIn: [...publish.unpublishedConnectionIds] } }] });
  }
  for (const key of publish.unpublishedProviderKeys) {
    const [service, ...rest] = key.split('|');
    const taskTypes = Object.entries(MODEL_TASK_TYPE_SERVICE)
      .filter(([, s]) => s === service)
      .map(([taskType]) => taskType);
    if (taskTypes.length > 0) clauses.push({ NOT: { sourceConnectionId: null, provider: rest.join('|'), taskType: { in: taskTypes } } });
  }
  return clauses;
}

/** What the availability decision reads off a catalogue row. */
function availabilitySubject(entity: AiModelEntity, service: ProviderService | null) {
  return {
    id: entity.id,
    tenantId: entity.tenantId,
    provider: entity.provider ?? null,
    service,
    sourceConnectionId: entity.sourceConnectionId ?? null,
    limitedToPlans: entity.limitedToPlans ?? [],
    limitedToTenants: entity.limitedToTenants ?? [],
  };
}

/** A platform connection a built-in row is declared on (TASK-1166, OD-1), by id. */
type PlatformConnectionIndex = Map<string, { enabled: boolean; resourceStatus: string }>;

/**
 * The picker id of ONE tenant BYO connection (TASK-958 D-5).
 *
 * Keyed by the connection's SLUG, not by the provider: a tenant may hold several
 * accounts of one vendor and an author choosing between them needs two entries, not
 * one. A DEFAULT connection carries `slug === provider`, so every id that exists
 * today is unchanged.
 */
function byoProviderId(service: ProviderService | null, connectionSlug: string | null | undefined): string {
  return `byo:${service ?? 'unknown'}:${connectionSlug ?? 'unknown'}`;
}

/**
 * The tenant's connection rows for one catalogue read, indexed BY ID — which is what
 * `AiModel.sourceConnectionId` names.
 *
 * Read once per service in scope (`list` returns every non-deleted row of the tenant,
 * enabled or not) so the classification loop, the usability verdict and the provider
 * entries all answer from ONE snapshot and cannot disagree about which connection a
 * model sits under.
 */
type ConnectionIndex = Map<string, AiProviderConnectionResponse>;

/**
 * The SLUG of the connection a model row was declared on — the picker group it
 * belongs to (TASK-958 D-5). `null` for a row that names no connection (a SYSTEM
 * catalogue row) or one whose connection is gone, in which case the caller falls
 * back to the provider id, which is exactly the pre-958 group.
 */
function isTenantConnectionClass(providerClass: ProviderClass): boolean {
  return providerClass === 'cloud-byo' || providerClass === 'tenant-self-host';
}

function connectionSlugOf(entity: AiModelEntity, index: ConnectionIndex): string | null {
  if (!entity.sourceConnectionId) return null;
  return index.get(entity.sourceConnectionId)?.slug ?? null;
}

/**
 * Whether a connection row actually CARRIES key material. The "resolves but
 * never delivers" split: an ENABLED but KEYLESS row is an incomplete setup, not
 * a working credential, and a picker that called it usable would send the author
 * to a 503 at run time.
 */
function hasKeyMaterial(ciphertext: Uint8Array | null | undefined): boolean {
  return ciphertext !== null && ciphertext !== undefined && ciphertext.length > 0;
}

/**
 * The model registry — ONE catalogue, SYSTEM-owned (TASK-860 R-1).
 *
 * ## Ownership
 *
 * Every write pins `tenantId = SYSTEM_TENANT_ID` and refuses a caller who is
 * not a platform (super) admin with `403` — a privilege boundary on a resource
 * the caller can already READ, so deliberately NOT the 404-over-403
 * cross-tenant posture. Reads are the SYSTEM catalogue: tenants reach it
 * through the tenant-scope extension's shared-read widening
 * (`SYSTEM_SHARED_READ_MODELS`) and never hold their own copies.
 *
 * ## The write lane
 *
 * A super admin's WORKING tenant W is elevated into CLS by the BFF proxy, and
 * the tenant-scope extension enforces W on every `create`/`update` through the
 * extended client (`enforceTenantInData` throws on a `tenantId` mismatch, the
 * CAS `updateMany` matches 0 rows). Registry writes therefore go through the
 * UNSCOPED base client — the same `crossTenantLane` shape
 * `AiRoutingPolicyService` and `RbacRoleService` already use — and carry the
 * explicit SYSTEM filters themselves. Reads stay on the extended client: an
 * explicit `tenantId = SYSTEM` filter is exactly what the shared-read merge
 * admits.
 *
 * ## Derived, never stored
 *
 * `localPath` is `/mnt/models-bucket/` + `bucketPrefix`, plus `primaryObject`
 * for a single-file loader. The DTOs do not accept it and, since TASK-890
 * §3.11, nothing WRITES it either: the column is dropped and every reader
 * derives the value from the bucket identity (`derivedLocalPath`). The Python
 * resolvers still receive `local_path` on the wire, unchanged.
 */
@Injectable()
export class AiModelService extends BaseService implements IAiModelService {
  private readonly logger = new Logger(AiModelService.name);

  constructor(
    private readonly aiModelRepository: AiModelRepository,
    // The UNSCOPED base client backs the SYSTEM write lane (see the class doc).
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // TASK-890 — the tenant CATALOGUE's three collaborators, all `@Optional()`
    // and TRAILING so every existing positional unit fixture keeps its arity.
    // Production DI supplies the first two; the third lands with L12 and the
    // catalogue reports `unknown` readiness until it does.
    @Optional() @Inject(IProviderConnectionService) private readonly providerConnections?: IProviderConnectionServicePort,
    @Optional() private readonly tenantRepository?: TenantRepository,
    @Optional() @Inject(IInferenceReadinessService) private readonly readiness?: ReadinessSnapshotReader,
    // TASK-1019 D-9 — the one-word status per row on the admin reads. `@Optional()`
    // and TRAILING like the three above; absent, the reads carry no `lifecycle`.
    // The explicit `@Inject` is load-bearing: the `Pick<…>` type emits `Object`
    // as its design type, so without it Nest resolves nothing and — the param
    // being optional — silently injects `undefined` (final review C1).
    @Optional()
    @Inject(ModelLifecycleService)
    private readonly lifecycle?: Pick<ModelLifecycleService, 'forRows'> & Partial<Pick<ModelLifecycleService, 'statusForRows'>>,
    // TASK-1165 AC-4 — the reservation save checks of a vLLM-pinned row's `serving` (pool budget, card).
    // `@Optional()` and TRAILING like the four above; absent, a `serving` edit is not checked.
    @Optional() @Inject(IVllmPoolsService) private readonly vllmPools?: Pick<IVllmPoolsService, 'assertServingFits'>,
    // TASK-1166 AC-B2 — the platform connection a register-from-provider batch names. `@Optional()` and
    // TRAILING like the five above; absent, that route answers 503 rather than guessing.
    @Optional() private readonly connectionRepository?: AiProviderConnectionRepository,
    // TASK-1166 (D-3) — the tenant's switch-offs, read by the catalogue's per-row `optedOut`.
    // `@Optional()` and TRAILING like the six above; absent, no row is reported switched off.
    @Optional() private readonly optOutRepository?: TenantAiOptOutRepository,
    // TASK-1166 OD-7 / OD-16 — `AiRoutingPolicy` is the ONLY source of the platform default: an
    // election writes the SYSTEM routing row, and `isPlatformDefaultFor` is derived from those rows.
    // `@Optional()` and TRAILING; absent, the election route answers 503 and the field reads `[]`.
    @Optional() private readonly routingRepository?: AiRoutingPolicyRepository,
    // TASK-1188 B1/B2 — the engine a registration names, and the formats it loads. `@Optional()` and
    // TRAILING like the eight above; absent, an `engineSlug` answers 503 and no engine check runs.
    @Optional() private readonly engines?: InferenceEngineRegistrationGuard,
    // TASK-1188 C-4 — the tenant's reached provider spend caps, so a capped model is GREYED in the
    // catalogue (`spend-cap-reached`). `@Optional()` and TRAILING; absent, no row is greyed for a cap
    // (the inference gate still refuses it: its opener fails closed without a meter).
    @Optional() private readonly spendMeter?: ProviderSpendMeter,
  ) {
    super(eventEmitter, clsService, ResourceType.AiModel);
  }

  /**
   * The TENANT-facing catalogue read (TASK-890 §3.7).
   *
   * A READ, not an admin surface: no `assertPlatformRegistryAdmin`. It answers the one
   * question an author has when binding a model — "what may I pick, and will it
   * work" — in two groups: the tenant's OWN provider connections first, then the
   * single "Hope provider" standing for everything the platform serves (OD-A,
   * OD-L).
   *
   * Three properties this method must keep:
   *
   *  1. **It never probes.** Readiness is joined from the stored snapshot
   *     (§3.12); a tenant reading its picker must not cause a vendor call.
   *  2. **Entitlements BOUND, they never supply.** The plan tier removes rows
   *     from the Hope group; it never adds one and never substitutes another.
   *  3. **`hope` is a DTO label.** `AiModel.provider` keeps the engine/vendor id
   *     that routing and the usage ledger are keyed on.
   */
  async getCatalogue(filter: ModelCatalogueFilter = {}): Promise<ModelCatalogueResponse> {
    const tenantId = this.tenantId ?? SYSTEM_TENANT_ID;
    const superAdmin = isSuperAdmin(this.requestUser);

    const rows = await this.aiModelRepository.findAll({
      filters: {
        resourceStatus: ResourceStatusType.ENABLED,
        ...(filter.taskType ? { taskType: filter.taskType } : {}),
        // NO tenant pin: `AiModel` is a SYSTEM-shared read model, so the
        // extension widens this to `tenantId IN [caller, SYSTEM]` — which is
        // exactly the two groups this catalogue has.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository filter type is narrower than the Prisma `where` it forwards
      } as any,
      sort: [{ name: 'asc' }],
    });

    const tier = await this.modelTierFor(tenantId);
    // TASK-1166 — plan limits, switch-offs and suspended connections, loaded ONCE for this tenant.
    const availability = await this.availabilityContext(tenantId);
    const platformConnections = await this.platformConnectionsFor(rows);
    const snapshot = this.readiness ? await this.readiness.getSnapshot() : null;
    const facts = new Map<string, ConnectionFacts>();

    const classified: Array<{ entity: AiModelEntity; service: ProviderService | null; providerClass: ProviderClass; providerId: string }> = [];
    let unassignedProviderCount = 0;

    // TASK-958 D-5 — the tenant's connection rows, indexed by the id
    // `AiModel.sourceConnectionId` names, read ONCE for every service in scope. It has
    // to precede the loop below because a model's picker GROUP is now its connection,
    // not its vendor.
    const connectionIndex = await this.connectionIndex(rows, tenantId);

    for (const entity of rows) {
      const service = MODEL_TASK_TYPE_SERVICE[entity.taskType] ?? null;
      const providerClass = providerClassOf(service, entity.provider, entity);
      if (!providerClass) {
        // Risk 6 — a row naming no provider this platform can serve. Hidden from
        // everyone; COUNTED for the super admin who can assign one.
        unassignedProviderCount += 1;
        continue;
      }
      // A row belonging to neither tier cannot appear (the extension already
      // guarantees it); the check is here so a future widening cannot leak one.
      if (entity.tenantId !== SYSTEM_TENANT_ID && entity.tenantId !== tenantId) continue;
      // Entitlements BOUND the Hope group. A tenant's OWN row is its own
      // account's model — a plan tier never hides what the tenant already pays
      // a vendor for.
      if (entity.tenantId === SYSTEM_TENANT_ID && !modelAllowedForTier(entity.tags, tier)) continue;
      // TASK-1188 C-3 / J3 — a built-in model not PUBLISHED to this tenant (its own list, or its
      // SYSTEM connection's) is hidden, not greyed: the tenant never learns it exists. The SYSTEM
      // (platform) view is bound by nothing, so it lists everything.
      if (availabilityIn(availability, availabilitySubject(entity, service)).reason === 'NOT_PUBLISHED') continue;

      const providerId =
        isTenantConnectionClass(providerClass) ? byoProviderId(service, connectionSlugOf(entity, connectionIndex) ?? entity.provider) : PROVIDER_GROUP_HOPE;
      classified.push({ entity, service, providerClass, providerId });
    }

    // TASK-1166 OD-16 — every row's platform-default elections, in ONE routing read.
    const platformDefaults = await this.platformDefaultsFor(classified.map(({ entity }) => entity));
    const models: CatalogueModelResponse[] = [];
    for (const { entity, service, providerClass, providerId } of classified) {
      // ONE projection helper, owned by the lane that writes the snapshot: a
      // model the snapshot does not name is `unknown` as of NOW, not stale as
      // of the sweep — so it carries no timestamp at all.
      //
      // Read BEFORE the usability verdict since J1 MAJOR-A: a platform-self-host
      // row is usable on the bucket measurement OR the runtime one, and the
      // runtime one lives here.
      const verdict = modelReadinessFrom(snapshot, entity.id);
      const usability = await this.usabilityOf(providerClass, service, entity, tenantId, facts, verdict.readiness, connectionIndex, platformConnections);
      // TASK-1166 AC-C2/C3 — outside the plan, or switched off: listed, flagged, not bindable.
      const subject = availabilitySubject(entity, service);
      const allowed = availabilityIn(availability, subject);
      // The switch-off is reported on its own, so a row both outside the plan and switched off says both.
      const optOut = isModelAvailableToTenant(subject, null, availability.optOuts, { suspendedConnectionIds: new Set() });
      const notInPlan = !allowed.available && allowed.reason === 'NOT_IN_PLAN';
      const optedOut = !optOut.available;
      const finalUsability = allowed.available ? usability : { usable: false, reason: UNAVAILABLE_REASON[allowed.reason] };
      models.push(
        toCatalogueModel(entity, {
          notInPlan,
          optedOut,
          providerId,
          providerClass,
          readiness: verdict.readiness,
          readinessCheckedAt: verdict.checkedAt,
          readinessDetail: verdict.detail,
          usable: finalUsability.usable,
          unusableReason: finalUsability.reason,
          isPlatformDefaultFor: platformDefaults.get(entity.id) ?? [],
        }),
      );
    }

    const visible = filter.usableOnly ? models.filter((m) => m.usable) : models;
    const providers = await this.catalogueProviders(visible, classified, tenantId, facts, connectionIndex);
    const scoped = filter.providerGroup ? providers.filter((p) => p.group === filter.providerGroup) : providers;
    const scopedIds = new Set(scoped.map((p) => p.id));

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { catalogue: true, providerCount: scoped.length, modelCount: visible.length },
    });

    return {
      providers: scoped,
      models: visible.filter((m) => scopedIds.has(m.providerId)),
      ...(superAdmin ? { unassignedProviderCount } : {}),
    };
  }

  /**
   * TASK-934 (G-1/G-3) — fold a write's `asrProfile` into the row's `_metadata.asr`,
   * preserving every OTHER `_metadata` key. `null` clears the `asr` key without
   * touching the rest of `_metadata`; the caller only invokes this when the field
   * was actually present on the DTO (`undefined` means "leave it untouched" and is
   * never passed in). The profile only makes sense on the row that has the ASR
   * weights it describes (R-3), so any other `taskType` — including a clear
   * attempt — is a 400 naming the field, not a silent no-op.
   */
  /**
   * TASK-1021 (D-11) — merge the engine sizing facts onto `_metadata.serving`: a key the
   * PATCH omits keeps its stored value, and every other `_metadata` key is untouched.
   * Plain-JSON round-trip drops `undefined` members, as `mergeAsrProfile` does.
   */
  private mergeServingFacts(metaData: Record<string, unknown> | undefined, serving: ModelServingFactsRequest): Record<string, unknown> {
    const current = metaData?.serving;
    const stored = current !== null && typeof current === 'object' && !Array.isArray(current) ? (current as Record<string, unknown>) : {};
    // `derived: true` marks the registration-time ESTIMATE of `vramGiB`. A PATCH that states
    // `vramGiB` replaces the estimate, so the flag must not survive it. TASK-1050 (OD-37): an LM Studio-only
    // PATCH (`contextLength`, `parallel`, `flashAttention`, `kvCacheQuant`, `gpuSplit`) leaves `vramGiB` — and
    // whether it is an estimate — alone. A nested block (`kvCacheQuant`, `gpuSplit`) replaces the stored one whole.
    const { derived: _estimate, ...kept } = stored;
    const base = serving.vramGiB === undefined ? stored : kept;
    return { ...(metaData ?? {}), serving: { ...base, ...JSON.parse(JSON.stringify(serving)) } };
  }

  /**
   * TASK-1075 (owner decision 2026-10-18) — merge the NER hygiene keys onto `_metadata.labelTaxonomy`:
   * a key the PATCH names replaces the stored value whole, an omitted key keeps it, and the classifier
   * keys plus every other `_metadata` key are untouched (the DTO declares only the five hygiene keys).
   * Only a TOKEN_CLASSIFICATION row carries NER output to clean, so any other `taskType` is a 400.
   */
  private mergeNerLabelTaxonomy(
    taskType: ModelTaskType,
    metaData: Record<string, unknown> | undefined,
    hygiene: NerLabelTaxonomyHygieneRequest,
  ): Record<string, unknown> {
    if (taskType !== ModelTaskType.TOKEN_CLASSIFICATION) {
      throw new BadRequestException('labelTaxonomy may only be set on a TOKEN_CLASSIFICATION (NER) model row.');
    }
    const current = metaData?.labelTaxonomy;
    const stored = current !== null && typeof current === 'object' && !Array.isArray(current) ? (current as Record<string, unknown>) : {};
    return { ...(metaData ?? {}), labelTaxonomy: { ...stored, ...JSON.parse(JSON.stringify(hygiene)) } };
  }

  private mergeAsrProfile(
    taskType: ModelTaskType,
    metaData: Record<string, unknown> | undefined,
    asrProfile: AsrProfileRequest | null,
  ): Record<string, unknown> | undefined {
    if (taskType !== ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION) {
      throw new BadRequestException('asrProfile may only be set on an AUTOMATIC_SPEECH_RECOGNITION model row.');
    }
    const next: Record<string, unknown> = { ...(metaData ?? {}) };
    if (asrProfile === null) {
      delete next.asr;
    } else {
      // Plain-JSON round-trip: drops `undefined` members so the stored profile
      // carries only what the caller actually set (mirrors what
      // `parseAiModelAsrProfile` reads back at resolve time).
      next.asr = JSON.parse(JSON.stringify(asrProfile));
    }
    return Object.keys(next).length > 0 ? next : undefined;
  }

  /**
   * Register a catalogue row. SYSTEM tenant, super admin only.
   */
  /**
   * `options.sourceConnectionId` (TASK-1188 B1) binds the row to the connection that serves it. It is
   * NOT a request field: only the registration routes set it, from the engine they resolved and
   * format-checked (`InferenceEngineRegistrationGuard`).
   */
  async create(dto: CreateModelRequest, options: { sourceConnectionId?: string } = {}): Promise<ModelResponse> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'register a model');
    const userId = this.requestUserId;
    const tx = this.writeLane();

    if (dto.deploymentKind === AiDeploymentKind.CLOUD && !dto.wireModelId?.trim()) {
      throw new BadRequestException('A CLOUD model requires a wireModelId');
    }
    this.assertEngineServedWireId(dto.provider, dto.deploymentKind, dto.wireModelId);
    this.assertNotTenantSelfHostProvider(dto.provider);

    const metaData = dto.asrProfile !== undefined ? this.mergeAsrProfile(dto.taskType, undefined, dto.asrProfile) : undefined;

    // Slug uniqueness is a SYSTEM-catalogue invariant now, not a per-tenant one.
    const existing = await this.aiModelRepository.findBySlug(SYSTEM_TENANT_ID, dto.slug, tx);
    if (existing) {
      throw new BadRequestException(`Model with slug '${dto.slug}' already exists`);
    }

    const model = AiModelFactory.CreateAiModel({
      tenantId: SYSTEM_TENANT_ID,
      name: dto.name,
      slug: dto.slug,
      description: dto.description,
      category: dto.category,
      taskType: dto.taskType,
      modelType: dto.modelType,
      source: dto.source,
      sourceUri: dto.sourceUri,
      sourceRevision: dto.sourceRevision,
      format: dto.format,
      libraryName: dto.libraryName,
      servedBy: dto.servedBy,
      deploymentKind: dto.deploymentKind,
      wireModelId: dto.wireModelId,
      license: dto.license,
      gated: dto.gated,
      baseModel: dto.baseModel,
      languages: dto.languages,
      hfRevision: dto.hfRevision,
      bucketPrefix: dto.bucketPrefix,
      primaryObject: dto.primaryObject,
      provider: dto.provider,
      architecture: dto.architecture,
      memorySizeMb: dto.memorySizeMb,
      computeType: dto.computeType,
      metaData,
      tags: dto.tags,
      ...(options.sourceConnectionId ? { sourceConnectionId: options.sourceConnectionId } : {}),
      createdBy: userId ?? undefined,
    });
    model.validate();

    const saved = await this.aiModelRepository.create(model, tx);

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      createdAt: saved.createdAt,
      data: { slug: dto.slug, name: dto.name, taskType: dto.taskType, libraryName: dto.libraryName, servedBy: dto.servedBy },
    });

    return AiModelDtoMapper.toResponse(saved);
  }

  /**
   * TASK-1166 AC-B2–B4 — register the models a platform self-hosted provider serves.
   *
   * One SYSTEM row per entry, all in ONE transaction, a `ResourceCreated` each once it commits. The
   * connection decides what the rows are: `provider = openai-compatible`, `sourceConnectionId` = it,
   * `deploymentKind` from its provider type's kind (self-hosted → `local`, raw PHI per TASK-1150), and no
   * weights (`availability = NOT_APPLICABLE`, the factory's rule for a connection-served row). The ids
   * may come from discovery or be typed by hand; nothing here probes the provider.
   *
   * Every check runs before any write, and a conflict lists EVERY offending id, so one round trip tells
   * the admin everything to fix.
   */
  async registerFromProvider(dto: RegisterFromProviderRequest): Promise<RegisterFromProviderResponse> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'register models from a provider');
    if (!this.connectionRepository) {
      throw new ServiceUnavailableException('The provider connections are unavailable; models cannot be registered right now.');
    }
    const tx = this.writeLane();
    // TASK-1188 B1 — `engineSlug` names the engine, and with it the connection.
    const named = dto.engineSlug ? await this.requireEngines().targetForSlug(dto.engineSlug) : null;
    if (named && dto.connectionId && dto.connectionId !== named.connectionId) {
      throw new BadRequestException({
        code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_MISMATCH,
        message: `Engine '${named.engineSlug}' is served by connection '${named.connectionId}', not '${dto.connectionId}'. Send one or the other.`,
        engineSlug: named.engineSlug,
        connectionId: dto.connectionId,
      });
    }
    const connectionId = named?.connectionId ?? dto.connectionId;
    if (!connectionId) {
      throw new BadRequestException({
        code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_REQUIRED,
        message: 'Name the provider the models are served by: send `connectionId` or `engineSlug`.',
      });
    }
    const connection = (await this.connectionRepository.findByTenantId(SYSTEM_TENANT_ID, tx)).find((row) => row.id === connectionId);
    if (!connection) {
      throw new NotFoundException({
        code: REGISTER_FROM_PROVIDER_ERROR_CODES.CONNECTION_NOT_FOUND,
        message: `No platform provider connection '${connectionId}'.`,
        connectionId,
      });
    }
    // TASK-1188 B2 — an engine-owned connection is judged by its engine even when no engineSlug was sent.
    const engineTarget = named ?? (this.engines ? await this.engines.targetForConnection(connection.id) : null);
    const service = this.registrableServiceOf(connection);
    const providerType = isProviderTypeId(connection.providerType)
      ? connection.providerType
      : (providerTypeOfLegacyProvider(connection.provider) ?? 'custom');
    const entries = dto.models.map((entry) => this.toProviderModelEntry(entry, service, connection.slug));

    const duplicated = entries.map((e) => e.wireModelId).filter((id, index, all) => all.indexOf(id) !== index);
    if (duplicated.length > 0) {
      throw new BadRequestException({
        code: REGISTER_FROM_PROVIDER_ERROR_CODES.DUPLICATE_ENTRY,
        message: `Each model id may appear once per request: ${[...new Set(duplicated)].join(', ')}.`,
        wireModelIds: [...new Set(duplicated)],
      });
    }
    if (PROVIDER_TYPES[providerType].requiresContextLength) {
      const missing = entries.filter((e) => e.capabilities?.contextLength === undefined).map((e) => e.wireModelId);
      if (missing.length > 0) {
        throw new BadRequestException({
          code: REGISTER_FROM_PROVIDER_ERROR_CODES.CONTEXT_LENGTH_REQUIRED,
          message: `This provider does not report a usable context window, so each model needs \`contextLength\`: ${missing.join(', ')}.`,
          providerType,
          wireModelIds: missing,
        });
      }
    }

    const [registered, slugHolders] = await Promise.all([
      this.aiModelRepository.findBySourceConnection(connection.id, SYSTEM_TENANT_ID, tx),
      Promise.all(entries.map((e) => this.aiModelRepository.findBySlugIncludingDeleted(SYSTEM_TENANT_ID, e.slug, tx))),
    ]);
    const registeredByWireId = new Map(registered.map((model) => [model.wireModelId ?? model.sourceUri, model.id]));
    const takenSlugs = new Set(entries.filter((_e, index) => slugHolders[index]).map((e) => e.slug));
    type RegisterConflict =
      | { wireModelId: string; reason: 'already-registered'; modelId: string }
      | { wireModelId: string; reason: 'slug-taken'; slug: string; suggestedSlug: string };
    const conflicts = entries.flatMap((entry, index): RegisterConflict[] => {
      const modelId = registeredByWireId.get(entry.wireModelId);
      if (modelId) return [{ wireModelId: entry.wireModelId, reason: 'already-registered' as const, modelId }];
      if (slugHolders[index]) {
        return [
          { wireModelId: entry.wireModelId, reason: 'slug-taken' as const, slug: entry.slug, suggestedSlug: nextFreeSlug(entry.slug, takenSlugs) },
        ];
      }
      return [];
    });
    if (conflicts.length > 0) {
      throw new ConflictException({
        code: REGISTER_FROM_PROVIDER_ERROR_CODES.ALREADY_REGISTERED,
        message: `${conflicts.length} of the selected models cannot be registered; nothing was registered. Fix the listed ids and send the batch again.`,
        connectionId: connection.id,
        conflicts,
      });
    }

    const userId = this.requestUserId ?? undefined;
    const models = entries.map((entry) => {
      const model = AiModelFactory.CreateAiModel({
        ...buildByoModelProps({
          service,
          // An engine row has no entry in the BYO library map, so the props are built as an
          // openai-compatible row and the engine's own identity is laid over them below.
          provider: TENANT_SELF_HOST_PROVIDER_ID,
          tenantId: SYSTEM_TENANT_ID,
          connectionId: connection.id,
          slug: entry.slug,
          entry,
          ...(userId ? { createdBy: userId } : {}),
        }),
        ...(providerTypeOfLegacyProvider(connection.provider) !== null
          ? { provider: connection.provider, ...engineIdentity(connection.provider) }
          : { provider: connection.provider }),
        description: `Served by the platform provider '${connection.name ?? connection.slug}' (${service}).`,
        deploymentKind: PROVIDER_TYPES[providerType].kind === 'self-hosted' ? AiDeploymentKind.SELF_HOSTED : AiDeploymentKind.CLOUD,
        limitedToPlans: entry.limitedToPlans,
      });
      model.validate();
      if (engineTarget) this.engines!.assertFormatServed(engineTarget, model.format);
      return model;
    });

    const saved = await this.databaseService.baseClient.$transaction(async (lane) => {
      const rows: AiModelEntity[] = [];
      for (const model of models) rows.push(await this.aiModelRepository.create(model, lane));
      return rows;
    });

    for (const row of saved) {
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: row.id,
        createdAt: row.createdAt,
        data: {
          slug: row.slug,
          name: row.name,
          taskType: row.taskType,
          sourceConnectionId: connection.id,
          wireModelId: row.wireModelId,
          limitedToPlans: row.limitedToPlans,
          action: 'model-registered-from-provider',
        },
      });
    }
    return { connectionId: connection.id, models: saved.map((row) => AiModelDtoMapper.toResponse(row)) };
  }

  /** The connection's service, when it is a platform self-hosted provider models can be registered on. */
  private registrableServiceOf(connection: AiProviderConnectionEntity): ByoDeclarableService {
    const service = connection.service as ProviderService;
    const isEngine = providerTypeOfLegacyProvider(connection.provider) !== null;
    if (
      connection.tenantId !== SYSTEM_TENANT_ID ||
      (connection.provider !== TENANT_SELF_HOST_PROVIDER_ID && !isEngine) ||
      !isByoDeclarableService(service)
    ) {
      throw new BadRequestException({
        code: REGISTER_FROM_PROVIDER_ERROR_CODES.PROVIDER_NOT_REGISTRABLE,
        message:
          `'${connection.slug}' (${connection.provider}) is not a platform self-hosted provider. Models are registered from ` +
          `'${TENANT_SELF_HOST_PROVIDER_ID}' connections and the built-in engines; cloud models are registered with POST admin/ai-models.`,
        connectionId: connection.id,
        provider: connection.provider,
      });
    }
    return service;
  }

  /** One request entry with its defaults applied and its plans and task type checked. */
  private toProviderModelEntry(
    entry: RegisterProviderModelEntry,
    service: ByoDeclarableService,
    connectionSlug: string,
  ): ByoModelDeclaration & { slug: string; limitedToPlans: TenantPlan[] } {
    const wireModelId = entry.wireModelId.trim();
    const taskType = entry.taskType ?? DEFAULT_TASK_TYPE_FOR_SERVICE[service];
    if (!isTaskTypeOfService(service, taskType)) {
      throw new BadRequestException({
        code: REGISTER_FROM_PROVIDER_ERROR_CODES.TASK_TYPE_MISMATCH,
        message: `'${taskType}' is not a '${service}' task. Use one of: ${taskTypesOfService(service).join(', ')}.`,
        wireModelId,
        taskType,
      });
    }
    const plans = [...new Set(entry.limitedToPlans ?? [])];
    // OD-3 / TASK-1167: TRIAL no longer exists as a plan. A value outside the enum (an old client
    // still sending TRIAL) is refused here too, not only by the DTO's enum check.
    const offered = new Set<string>(Object.values(TenantPlan));
    if (plans.some((plan) => !offered.has(plan))) {
      throw new BadRequestException({
        code: REGISTER_FROM_PROVIDER_ERROR_CODES.PLAN_NOT_OFFERED,
        message: 'Not an offered plan (plans are STARTER, PRO and ENTERPRISE). Limit the model to those plans, or to none.',
        wireModelId,
      });
    }
    const contextLength = entry.contextLength ?? entry.capabilities?.contextLength;
    const capabilities = { ...(entry.capabilities ?? {}), ...(contextLength !== undefined ? { contextLength } : {}) };
    return {
      wireModelId,
      name: entry.name?.trim() || wireModelId,
      taskType,
      slug: entry.slug ?? byoModelSlug(connectionSlug, wireModelId),
      limitedToPlans: plans,
      ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    };
  }

  /**
   * Update a catalogue row (super admin only).
   *
   * OCC: writes via Compare-And-Set against the row's `_version` column
   * (mirrors `PipelineService.update`). The DTO's `expectedVersion` (or the
   * controller's `If-Match`-folded value) is the CAS predicate; on version
   * drift the repository raises `OptimisticConcurrencyException`, which the
   * `ExceptionInterceptor` maps to `412 Precondition Failed`.
   */
  async update(id: string, dto: UpdateModelRequest): Promise<ModelResponse> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'edit a registered model');
    const userId = this.requestUserId;
    const tx = this.writeLane();

    const existing = await this.findRegistryRow(id);

    if (dto.slug && dto.slug !== existing.slug) {
      const taken = await this.aiModelRepository.findBySlug(SYSTEM_TENANT_ID, dto.slug, tx);
      if (taken && taken.id !== id) {
        throw new BadRequestException(`Model with slug '${dto.slug}' already exists`);
      }
    }

    // Apply updates (expectedVersion is the CAS predicate, never an entity field).
    if (dto.name !== undefined) existing.name = dto.name;
    if (dto.slug !== undefined) existing.slug = dto.slug;
    if (dto.description !== undefined) existing.description = dto.description;
    if (dto.category !== undefined) existing.category = dto.category;
    if (dto.taskType !== undefined) existing.taskType = dto.taskType;
    if (dto.modelType !== undefined) existing.modelType = dto.modelType;
    if (dto.source !== undefined) existing.source = dto.source;
    if (dto.sourceUri !== undefined) existing.sourceUri = dto.sourceUri;
    if (dto.sourceRevision !== undefined) existing.sourceRevision = dto.sourceRevision;
    if (dto.format !== undefined) existing.format = dto.format;
    if (dto.libraryName !== undefined) existing.libraryName = dto.libraryName;
    if (dto.servedBy !== undefined) existing.servedBy = dto.servedBy;
    if (dto.deploymentKind !== undefined) existing.deploymentKind = dto.deploymentKind;
    // Empty string clears the nullable card/wire fields (PATCH cannot carry null through the pipe).
    if (dto.wireModelId !== undefined) existing.wireModelId = dto.wireModelId || null;
    if (dto.license !== undefined) existing.license = dto.license || null;
    if (dto.gated !== undefined) existing.gated = dto.gated;
    if (dto.baseModel !== undefined) existing.baseModel = dto.baseModel || null;
    if (dto.languages !== undefined) existing.languages = dto.languages;
    if (dto.hfRevision !== undefined) existing.hfRevision = dto.hfRevision || null;
    if (dto.provider !== undefined) existing.provider = dto.provider;
    if (dto.architecture !== undefined) existing.architecture = dto.architecture;
    if (dto.memorySizeMb !== undefined) existing.memorySizeMb = dto.memorySizeMb;
    if (dto.computeType !== undefined) existing.computeType = dto.computeType;
    if (dto.checksum !== undefined) existing.checksum = dto.checksum;
    if (dto.tags !== undefined) existing.tags = dto.tags;

    // TASK-934 (G-1) — reads the CURRENT taskType, which already reflects a
    // `dto.taskType` change applied above, so a row moved OUT of ASR in the same
    // PATCH cannot also pick up a profile in the same write.
    if (dto.asrProfile !== undefined) {
      existing.metaData = this.mergeAsrProfile(existing.taskType, existing.metaData, dto.asrProfile);
    }

    // TASK-1021 (D-11) — engine sizing facts, MERGED into `_metadata.serving` (the
    // DTO already refused anything but the three declared keys).
    if (dto.serving !== undefined) {
      existing.metaData = this.mergeServingFacts(existing.metaData, dto.serving);
      // TASK-1165 AC-4 — refused BEFORE the write when the merged size no longer fits a pool that pins
      // the slug (VRAM_BUDGET_EXCEEDED) or the card it is placed on (GPU_CAPACITY_EXCEEDED). vLLM pins
      // name SYSTEM rows, and this lane writes only SYSTEM rows.
      if (this.vllmPools && existing.tenantId === SYSTEM_TENANT_ID) {
        await this.vllmPools.assertServingFits(existing.slug, (existing.metaData as { serving: Record<string, unknown> }).serving);
      }
    }

    // TASK-1075 — NER hygiene keys, MERGED into `_metadata.labelTaxonomy`. Reads the CURRENT
    // taskType, so a row moved out of TOKEN_CLASSIFICATION in the same PATCH is refused.
    if (dto.labelTaxonomy !== undefined) {
      existing.metaData = this.mergeNerLabelTaxonomy(existing.taskType, existing.metaData, dto.labelTaxonomy);
    }

    // The bucket IDENTITY is the only thing stored; `localPath` is derived from
    // it on every read (TASK-890 §3.11). Clearing the prefix therefore clears the
    // path everywhere at once, and scheme dispatch on `sourceUri` resumes in the
    // resolvers — the same behaviour, with nothing to keep in step.
    if (dto.bucketPrefix !== undefined) existing.bucketPrefix = dto.bucketPrefix || null;
    if (dto.primaryObject !== undefined) existing.primaryObject = dto.primaryObject || null;

    this.assertEngineServedWireId(existing.provider, existing.deploymentKind, existing.wireModelId);
    this.assertNotTenantSelfHostProvider(existing.provider);

    existing.updatedBy = userId ?? null;
    existing.validate();

    // Snapshot the pre-write `_version` BEFORE the CAS bumps it (audit
    // correlation mirrors PipelineService.update).
    const previousVersion = existing.version;

    const updated = await this.aiModelRepository.updateWithVersion(id, existing, dto.expectedVersion, tx);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: { slug: updated.slug, name: updated.name, previousVersion, newVersion: updated.version },
    });

    return (await this.toResponses([updated]))[0]!;
  }

  /**
   * Platform-default election (super admin only). TASK-1166 OD-7 / OD-16 — the election IS the SYSTEM
   * `AiRoutingPolicy` default row of each task's election key; nothing is written to the model row.
   * Electing a task unseats whichever model held it (the partial unique index keeps one default per
   * task key); withdrawing clears this model's election. Only an ENABLED row may be elected, and only
   * for a kind that has an election key (`PLATFORM_DEFAULT_TASK_KEY_BY_KIND`) — any other kind is a
   * 400, because no row could record it.
   */
  async setPlatformDefaultFor(id: string, dto: SetPlatformDefaultRequest): Promise<ModelResponse> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'set a platform default model');
    const userId = this.requestUserId;

    const target = await this.findRegistryRow(id);
    const requested = [...new Set(dto.tasks)];
    const unsupported = requested.filter((kind) => !isPlatformDefaultKind(kind));
    if (unsupported.length > 0) {
      throw new BadRequestException(
        `No platform-default election exists for ${unsupported.join(', ')}; only ${Object.keys(PLATFORM_DEFAULT_TASK_KEY_BY_KIND).join(', ')} have one`,
      );
    }
    const tasks = orderPlatformDefaultKinds(requested);
    if (tasks.length > 0 && target.resourceStatus !== ResourceStatusType.ENABLED) {
      throw new BadRequestException(`Model '${target.slug}' must be ENABLED to be a platform default`);
    }
    if (!this.routingRepository) {
      throw new ServiceUnavailableException('The routing policy store is not available; the platform default cannot be written');
    }

    // What this election may change is only what an election wrote (its three keys); every other
    // default the model holds (`nlp.ner`, `guardrail.*`, …) is set on the routing policy and is kept
    // in the response untouched.
    const { election, other } = splitElectionRows(await this.platformDefaultRows([target]));
    const previous = platformDefaultKindsByModel(election).get(target.id) ?? [];
    const keptKinds = platformDefaultKindsByModel(other).get(target.id) ?? [];
    await this.syncPlatformDefaultRouting(target, tasks, previous, userId ?? undefined);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: target.id,
      data: { slug: target.slug, platformDefaultFor: tasks },
    });

    return AiModelDtoMapper.toResponse(target, orderPlatformDefaultKinds([...tasks, ...keptKinds]));
  }

  /**
   * TASK-1166 OD-7 — write the SYSTEM `AiRoutingPolicy` election for every inference task kind
   * elected (and clear it for every kind withdrawn), in ONE transaction, because the partial unique
   * index on `(tenantId, taskKey) WHERE isDefault` is what keeps a task to one default.
   *
   * Elected: the model's existing SYSTEM row for that task key becomes the default (enabled, ACTIVE),
   * or a new row is created at priority 0. Withdrawn: the election is cleared only when it is this
   * model's. The caller has already refused a kind with no election key.
   */
  private async syncPlatformDefaultRouting(target: AiModelEntity, tasks: AiTaskKind[], previous: AiTaskKind[], userId: string | undefined): Promise<void> {
    const repo = this.routingRepository;
    if (!repo) return;
    const elect = tasks.map((kind) => PLATFORM_DEFAULT_TASK_KEY_BY_KIND[kind]).filter((key): key is string => !!key);
    const withdraw = previous
      .filter((kind) => !tasks.includes(kind))
      .map((kind) => PLATFORM_DEFAULT_TASK_KEY_BY_KIND[kind])
      .filter((key): key is string => !!key);
    if (elect.length === 0 && withdraw.length === 0) return;

    const events: Array<{ type: SysEventType; row: AiRoutingPolicyEntity }> = [];
    const work = async (tx: unknown): Promise<void> => {
      for (const taskKey of withdraw) {
        const rows = await repo.findCandidates([SYSTEM_TENANT_ID], taskKey, tx, { activeOnly: false, includeParked: true });
        if (rows.some((row) => row.isDefault && row.modelId === target.id)) await repo.clearDefaultFor(SYSTEM_TENANT_ID, taskKey, null, tx, userId);
      }
      for (const taskKey of elect) {
        const rows = await repo.findCandidates([SYSTEM_TENANT_ID], taskKey, tx, { activeOnly: false, includeParked: true });
        const own =
          rows.find((row) => row.modelId === target.id && row.status === AiRoutingPolicyStatus.ACTIVE) ?? rows.find((row) => row.modelId === target.id) ?? null;
        await repo.clearDefaultFor(SYSTEM_TENANT_ID, taskKey, own?.id ?? null, tx, userId);
        if (own) {
          own.isDefault = true;
          own.enabled = true;
          own.status = AiRoutingPolicyStatus.ACTIVE;
          events.push({ type: SysEventType.ResourceUpdated, row: await repo.update(own.id, own, tx) });
          continue;
        }
        const created = AiRoutingPolicyFactory.CreateAiRoutingPolicy({
          tenantId: SYSTEM_TENANT_ID,
          taskKey,
          taskKind: AI_TASK_KIND_BY_TASK_KEY[taskKey as keyof typeof AI_TASK_KIND_BY_TASK_KEY] ?? null,
          displayName: target.name,
          providerConnectionId: target.sourceConnectionId ?? null,
          modelId: target.id,
          isDefault: true,
          enabled: true,
          status: AiRoutingPolicyStatus.ACTIVE,
          priority: 0,
          policyVersion: rows.reduce((max, row) => Math.max(max, row.policyVersion), 0) + 1,
          createdBy: userId,
        });
        events.push({ type: SysEventType.ResourceCreated, row: await repo.create(created, tx) });
      }
    };
    const base = this.writeLane() as unknown as { $transaction?: (fn: (tx: unknown) => Promise<void>) => Promise<void> };
    if (typeof base.$transaction === 'function') await base.$transaction(work);
    else await work(base);

    for (const { type, row } of events) {
      this.broadcastSysEvent(type, {
        resourceType: ResourceType.AiRoutingPolicy,
        resourceId: row.id,
        data: { taskKey: row.taskKey, policyTenantId: SYSTEM_TENANT_ID, modelId: target.id, isDefault: true, source: 'ai-model.platform-default' },
      });
    }
  }

  /**
   * TASK-932 OD-4 — the ADMIN reads assert the platform administrator, exactly
   * as the writes do.
   *
   * The model registry is platform-admin-owned, SYSTEM rows only (TASK-860
   * §3.1), and until now these four methods relied entirely on
   * `ai-model-admin.controller.ts` carrying `manage:all` — one decorator
   * standing between a tenant admin and the platform's whole model registry,
   * including every row's `sourceUri`, `wireModelId` and provider wiring. The
   * assertion is row-INDEPENDENT, so it may run first (rule 05 §Imperative
   * Privilege Checks): there is no id space to protect, and every non-platform
   * caller gets the same 403 whether the row exists or not.
   *
   * `getCatalogue` is deliberately NOT gated — it is the tenant-facing
   * projection, and it does its own tier work.
   */
  /** Get model by ID — the ADMIN registry read. */
  async getById(id: string): Promise<ModelResponse | null> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'read the model registry');
    const model = await this.aiModelRepository.findById(id);
    if (!model) return null;

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: model.id,
    });

    return (await this.withLifecycle([model]))[0];
  }

  /** Get model by slug — the ADMIN registry read (TASK-932 OD-4). */
  async getBySlug(slug: string): Promise<ModelResponse | null> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'read the model registry');
    const model = await this.aiModelRepository.findBySlug(SYSTEM_TENANT_ID, slug);
    if (!model) return null;

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: model.id,
    });

    return (await this.withLifecycle([model]))[0];
  }

  /**
   * Get all enabled catalogue rows.
   */
  async getAll(): Promise<ModelResponse[]> {
    const models = await this.aiModelRepository.findEnabledModels(SYSTEM_TENANT_ID);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { count: models.length },
    });

    return this.toResponses(models);
  }

  /**
   * Get all catalogue rows for the admin surface (ENABLED + DISABLED), so a
   * just-disabled model stays visible and re-enableable. Pinned to the SYSTEM
   * tenant explicitly: the tenant-scope extension's shared-read merge admits
   * exactly that filter whatever working tenant the caller has selected.
   *
   * TASK-932 OD-4 — platform administrators only, like the other three admin
   * reads. Note the in-process caller: `AiModelDiscoveryService` invokes this
   * from `GET admin/ai-models/discovery`, which is itself a super-admin route,
   * so it runs under an elevated CLS principal and is unaffected.
   */
  async getAllForAdmin(): Promise<ModelResponse[]> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'read the model registry');
    const models = await this.aiModelRepository.findAll({
      filters: {
        tenantId: SYSTEM_TENANT_ID,
        resourceStatus: { in: [ResourceStatusType.ENABLED, ResourceStatusType.DISABLED] },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository filter type is narrower than the Prisma `where` it forwards
      } as any,
      sort: [{ name: 'asc' }],
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { count: models.length },
    });

    return this.withLifecycle(models);
  }

  /**
   * Paginated ADMIN registry rows (TASK-932 OD-4).
   *
   * TASK-983 R1/R4 — the signature used to be `(page, limit)` with a hardcoded
   * `sort: [{ name: 'asc' }]` and no search or filters, so every facet chip,
   * sort click and omni-search term the console sent was discarded SILENTLY
   * (individual `@Query('x')` bindings on the controller, so not even a 400).
   * `…?search=zzzz-no-such-model` answered the same rows as the unfiltered
   * call, and a newly registered model appeared to need a page refresh because
   * the server ignored the ordering the grid was showing. It now takes the
   * standard {@link PaginatedQuery} and runs it through the same two formatting
   * helpers every other paginated read uses.
   *
   * Two invariants survive the change: the read is platform-admin only, and it
   * is pinned to the SYSTEM tenant — the pin is applied AFTER the caller's
   * filters, so a `tenantId[equals]:…` token can only narrow to nothing, never
   * widen to another tenant's rows.
   */
  async list(query: PaginatedQuery = {}): Promise<PaginatedModelResponse> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'read the model registry');

    const findProps = withFormattedPaginatedProps(query, AI_MODEL_FILTER_FIELD_TYPES);
    const countProps = withFormattedCountProps(query, AI_MODEL_FILTER_FIELD_TYPES);
    const page = findProps.page ?? DEFAULT_PAGE;
    const limit = findProps.limit ?? DEFAULT_PAGE_SIZE;

    const models = await this.aiModelRepository.findAll({
      ...findProps,
      page,
      limit,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository filter type is narrower than the Prisma `where` it forwards
      filters: { ...(findProps.filters ?? {}), tenantId: SYSTEM_TENANT_ID } as any,
      // The console leaves its default sort implicit in the URL but still sends
      // it; a caller that sends none gets the same ordering rather than
      // Postgres' arbitrary one.
      sort: findProps.sort ?? [{ name: 'asc' }],
    });

    const total = await this.aiModelRepository.count({
      ...countProps,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository filter type is narrower than the Prisma `where` it forwards
      filters: { ...(countProps.filters ?? {}), tenantId: SYSTEM_TENANT_ID } as any,
    });

    return {
      data: await this.withLifecycle(models),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * The read-only registry view — SYSTEM rows, readable by ANY admin (OD-1).
   *
   * Same {@link PaginatedQuery} contract and SYSTEM pin as {@link list}, but each
   * row is redacted to descriptive columns + a one-word lifecycle status
   * (`RegisteredModelViewResponse`), derived through the UNGATED status-only
   * residency read so a tenant admin never needs the platform-gated catalogue.
   * No row-level gate: the route's `read:AiModel` ability is the boundary, and
   * the redaction is what makes it safe. Deleted rows never appear (the
   * extended client's soft-delete filter). Filters, search fields and sorts may
   * name only visible columns (400 otherwise).
   */
  async listRegistry(query: PaginatedQuery = {}): Promise<PaginatedRegisteredModelViewResponse> {
    const findProps = withFormattedPaginatedProps(query, AI_MODEL_FILTER_FIELD_TYPES);
    const countProps = withFormattedCountProps(query, AI_MODEL_FILTER_FIELD_TYPES);
    this.assertRegistryViewQuery(findProps);
    const page = findProps.page ?? DEFAULT_PAGE;
    const limit = findProps.limit ?? DEFAULT_PAGE_SIZE;
    // TASK-1188 C-3 / J3 — a tenant admin never sees a built-in model not published to its tenant. In
    // the query, so the page and its total agree; the platform (SYSTEM) view is bound by nothing.
    const tenantId = this.tenantId ?? SYSTEM_TENANT_ID;
    const published = publishedOnlyWhere(tenantId === SYSTEM_TENANT_ID ? null : (await this.availabilityContext(tenantId)).publish);
    const scoped = (filters: Record<string, unknown> | undefined) => {
      const and = [...((filters?.AND as unknown[] | undefined) ?? []), ...published];
      return { ...(filters ?? {}), tenantId: SYSTEM_TENANT_ID, ...(and.length > 0 ? { AND: and } : {}) };
    };

    const models = await this.aiModelRepository.findAll({
      ...findProps,
      page,
      limit,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository filter type is narrower than the Prisma `where` it forwards
      filters: scoped(findProps.filters as Record<string, unknown> | undefined) as any,
      sort: findProps.sort ?? [{ name: 'asc' }],
    });
    const total = await this.aiModelRepository.count({
      ...countProps,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository filter type is narrower than the Prisma `where` it forwards
      filters: scoped(countProps.filters as Record<string, unknown> | undefined) as any,
    });

    const statuses = await this.statusesFor(models);
    const platformDefaults = await this.platformDefaultsFor(models);
    return {
      data: models.map((model) =>
        AiModelDtoMapper.toRegisteredModelView(model, statuses.get(model.id) ?? 'NOT_OBSERVED', platformDefaults.get(model.id) ?? []),
      ),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Get ENABLED catalogue rows by task type
   */
  async getByTaskType(taskType: ModelTaskType): Promise<ModelResponse[]> {
    const models = await this.aiModelRepository.findByTaskType(SYSTEM_TENANT_ID, taskType);
    return this.toResponses(models);
  }

  /**
   * Get ENABLED models by task type across [caller tenant, SYSTEM] — the
   * registry-picker read. Queries WITHOUT a tenant pin (the extension widens
   * the read to `tenantId IN [caller, SYSTEM]`), then de-duplicates by slug
   * preferring the caller-tenant row. With NO CLS tenant at all it pins
   * explicitly to the SYSTEM catalogue. Tenant clones are retired (TASK-860),
   * so this is the SYSTEM catalogue in practice; the widening is kept so a
   * row an older environment still carries resolves the way it always did.
   */
  async getByTaskTypeSharedRead(taskType: ModelTaskType): Promise<ModelResponse[]> {
    const tenantId = this.tenantId;
    if (!tenantId) {
      const systemModels = await this.aiModelRepository.findByTaskType(SYSTEM_TENANT_ID, taskType);
      return this.toResponses(systemModels);
    }

    const rows = await this.aiModelRepository.findByTaskTypeSharedRead(taskType);
    // TASK-1188 C-3 / J3 — a picker never offers a built-in model not published to the caller.
    const availability = await this.availabilityContext(tenantId);
    const service = MODEL_TASK_TYPE_SERVICE[taskType] ?? null;
    const bySlug = new Map<string, AiModelEntity>();
    for (const row of rows) {
      if (availabilityIn(availability, availabilitySubject(row, service)).reason === 'NOT_PUBLISHED') continue;
      const existing = bySlug.get(row.slug);
      if (!existing || (existing.tenantId !== tenantId && row.tenantId === tenantId)) {
        bySlug.set(row.slug, row);
      }
    }
    return this.toResponses([...bySlug.values()]);
  }

  /**
   * Retire (soft delete) a catalogue row — super admin only.
   */
  async delete(id: string): Promise<void> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'retire a registered model');
    const userId = this.requestUserId;
    const tx = this.writeLane();

    const existing = await this.findRegistryRow(id);

    existing.delete(userId ?? undefined);
    await this.aiModelRepository.update(id, existing, tx);

    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: id,
      data: { slug: existing.slug },
    });
  }

  // ==========================================================================
  // Internals
  // ==========================================================================

  /**
   * TASK-1019 D-9 — map rows to the admin DTO with their `lifecycle`, derived in
   * ONE pass for the whole set (one residency read however many rows). The
   * status is advisory: if deriving it fails the rows are still returned, just
   * without it.
   */
  private async withLifecycle(models: AiModelEntity[]): Promise<ModelResponse[]> {
    const responses = await this.toResponses(models);
    // TASK-1188 C-3 — the publish list names OTHER tenants, so only these platform-admin registry reads
    // (every caller asserts `assertPlatformRegistryAdmin`) carry it; `toResponses` never does.
    const lists = new Map(models.map((model) => [model.id, [...(model.limitedToTenants ?? [])]]));
    for (const response of responses) response.limitedToTenants = lists.get(response.id) ?? [];
    if (!this.lifecycle || models.length === 0) return responses;
    try {
      const byId = await this.lifecycle.forRows(models);
      for (const response of responses) {
        const lifecycle = byId.get(response.id);
        if (lifecycle) response.lifecycle = lifecycle;
      }
    } catch (error) {
      // swallow-ok: the status is advisory — the registry read never fails on the join; logged with the row count.
      this.logger.warn({
        message: 'ai_model.lifecycle.join_failed',
        rows: models.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return responses;
  }

  /** Rows → admin DTOs, `isPlatformDefaultFor` derived for the whole set in ONE routing read. */
  private async toResponses(models: AiModelEntity[]): Promise<ModelResponse[]> {
    const platformDefaults = await this.platformDefaultsFor(models);
    return models.map((model) => AiModelDtoMapper.toResponse(model, platformDefaults.get(model.id) ?? []));
  }

  /**
   * TASK-1166 OD-16 — model id → EVERY task kind it is the platform default for: a live SYSTEM
   * `AiRoutingPolicy` default row for any routing key mapping to that kind. ONE query for the whole
   * set, however many rows (never one per row). Not advisory: the field is part of the contract, so a
   * failed read fails the request rather than report "no default".
   */
  private async platformDefaultsFor(models: AiModelEntity[]): Promise<Map<string, AiTaskKind[]>> {
    return platformDefaultKindsByModel(await this.platformDefaultRows(models));
  }

  /** The live SYSTEM default routing rows binding these models (only SYSTEM rows can hold one). */
  private async platformDefaultRows(models: AiModelEntity[]): Promise<Array<{ modelId?: string | null; taskKey: string }>> {
    const ids = [...new Set(models.filter((model) => model.tenantId === SYSTEM_TENANT_ID).map((model) => model.id))];
    if (!this.routingRepository || ids.length === 0) return [];
    return this.routingRepository.findAll({
      filters: {
        tenantId: SYSTEM_TENANT_ID,
        isDefault: true,
        modelId: { in: ids },
        taskKey: { in: [...PLATFORM_DEFAULT_READ_TASK_KEYS] },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository filter type is narrower than the Prisma `where` it forwards
      } as any,
    });
  }

  /**
   * The model tier the caller's PLAN grants (`base` / `full` / `full_custom`).
   * SYSTEM gets the full catalogue. For a tenant the tier BOUNDS its choice, so
   * a plan that cannot be read fails closed: the lookup error (a miss or an
   * outage) propagates rather than granting the widest tier.
   */
  /**
   * TASK-1166 — the caller's availability context (plan, switch-offs, suspended connections). An
   * unwired collaborator means no flag can be computed: the empty context, never a guessed veto.
   */
  private async availabilityContext(tenantId: string): Promise<TenantAvailabilityContext> {
    if (tenantId === SYSTEM_TENANT_ID || !this.tenantRepository || !this.optOutRepository || !this.connectionRepository) {
      return emptyTenantAvailability(tenantId);
    }
    return new ModelAvailabilityReader({
      tenants: this.tenantRepository,
      optOuts: this.optOutRepository as never,
      connections: this.connectionRepository as never,
      models: this.aiModelRepository as never,
      ...(this.spendMeter ? { spendCaps: this.spendMeter } : {}),
    }).load(tenantId);
  }

  /** TASK-1166 (OD-1) — the SYSTEM connections the built-in rows are declared on, in ONE read. */
  private async platformConnectionsFor(rows: AiModelEntity[]): Promise<PlatformConnectionIndex> {
    const ids = [...new Set(rows.filter((r) => r.tenantId === SYSTEM_TENANT_ID && r.sourceConnectionId).map((r) => r.sourceConnectionId as string))];
    if (ids.length === 0 || !this.connectionRepository) return new Map();
    const found = await this.connectionRepository.findAll({ filters: { tenantId: SYSTEM_TENANT_ID, id: { in: ids } } as never });
    return new Map(found.map((c) => [c.id, { enabled: c.enabled, resourceStatus: String(c.resourceStatus) }]));
  }

  private async modelTierFor(tenantId: string): Promise<ModelTier> {
    if (tenantId === SYSTEM_TENANT_ID || !this.tenantRepository) return modelTierForPlan(null);
    const tenant = await this.tenantRepository.findById(tenantId);
    return modelTierForPlan(tenant.plan ?? null);
  }

  /**
   * Every connection row of the tenant, for every service the catalogue rows touch,
   * indexed by id (TASK-958 D-5).
   *
   * `list` returns non-deleted rows whether ENABLED or not, which is deliberate: a
   * model declared on a connection the tenant later disabled must stay listed UNDER
   * THAT CONNECTION and unusable, rather than silently re-grouping under the default
   * — which would read as "this model spends the default key", and it does not.
   *
   * Empty for the SYSTEM tenant: the platform catalogue has no BYO group.
   */
  private async connectionIndex(rows: AiModelEntity[], tenantId: string): Promise<ConnectionIndex> {
    const index: ConnectionIndex = new Map();
    if (!this.providerConnections || tenantId === SYSTEM_TENANT_ID) return index;
    const services = new Set<ProviderService>();
    for (const entity of rows) {
      const service = MODEL_TASK_TYPE_SERVICE[entity.taskType] ?? null;
      if (service) services.add(service);
    }
    for (const service of services) {
      const listed = await this.providerConnections
        .list(service, tenantId)
        .catch(warnAndFallback([] as never[], { logger: this.logger, message: 'Provider connection listing failed', meta: { service, tenantId } }));
      for (const connection of listed) index.set(connection.id, connection);
    }
    return index;
  }

  /**
   * The `(service, provider)` connection facts, resolved ONCE per catalogue read.
   *
   * Three reads, because three different questions are being asked and no single
   * call answers them: the tenant's own row (does it exist, is it a VETO, is it
   * keyed), the SYSTEM row (does a platform credential exist at all), and the
   * CASCADE (`resolveConnection`, which is the one place the veto and the
   * `featurePlatformDefaultCredential` gate are applied — this method must never
   * re-implement either).
   */
  private async connectionFacts(
    service: ProviderService,
    provider: string,
    tenantId: string,
    cache: Map<string, ConnectionFacts>,
  ): Promise<ConnectionFacts> {
    const key = `${service}|${provider}`;
    const hit = cache.get(key);
    if (hit) return hit;

    const port = this.providerConnections!;
    const [tenantRow, systemRow, resolved] = await Promise.all([
      // TASK-958 — by PROVIDER these read the tier's DEFAULT connection, which is what
      // `findRow(service, provider, …)` meant before a provider named a GROUP of rows.
      // `findRow` is by SLUG now, and a slug that happens to equal a provider id is a
      // coincidence this must not depend on.
      port
        .findDefaultRow(service, provider, tenantId)
        .catch(warnAndFallback(null, { logger: this.logger, message: 'Default connection row read failed', meta: { service, provider, tenantId } })),
      tenantId === SYSTEM_TENANT_ID
        ? Promise.resolve(null)
        : port.findDefaultRow(service, provider, SYSTEM_TENANT_ID).catch(
            warnAndFallback(null, {
              logger: this.logger,
              message: 'Default connection row read failed',
              meta: { service, provider, tenantId: SYSTEM_TENANT_ID },
            }),
          ),
      port
        .resolveConnection(service, provider, tenantId)
        .catch(warnAndFallback(null, { logger: this.logger, message: 'Connection resolution failed', meta: { service, provider, tenantId } })),
    ]);

    const facts: ConnectionFacts = {
      tenantRow: tenantRow ? { id: tenantRow.id, enabled: tenantRow.enabled, hasKey: hasKeyMaterial(tenantRow.encryptedApiKey) } : null,
      systemRow: systemRow ? { id: systemRow.id, enabled: systemRow.enabled, hasKey: hasKeyMaterial(systemRow.encryptedApiKey) } : null,
      resolved: resolved ? { source: resolved.source, hasKey: hasKeyMaterial(resolved.encryptedApiKey) } : null,
    };
    cache.set(key, facts);
    return facts;
  }

  /**
   * Whether an agent bound to this row could publish and RUN today (§3.7 class
   * table). Advisory readiness is a separate axis: an engine that is down now
   * may be up when the graph runs, and only `usable` blocks.
   */
  private async usabilityOf(
    providerClass: ProviderClass,
    service: ProviderService | null,
    entity: AiModelEntity,
    tenantId: string,
    cache: Map<string, ConnectionFacts>,
    readiness: ModelReadiness,
    connectionIndex: ConnectionIndex,
    platformConnections: PlatformConnectionIndex = new Map(),
  ): Promise<Usability> {
    if (providerClass === 'platform-self-host') {
      // TWO ways to have the weights, and either one is enough (J1 MAJOR-A).
      //
      // `availability` is the BUCKET measurement (`ModelInventoryService`), and
      // it is the only one this used to read. That was wrong for most of the
      // catalogue: the serving services resolve `source_uri` through the
      // HuggingFace cache and never touch `s3://hope-models` for these rows, so
      // every row with a NULL `bucketPrefix` was stamped MISSING and reported
      // unusable while `apps/stt` / `apps/nlp` held the weights on disk — 21 of
      // 33 rows, including every whisper row.
      //
      // `readiness === 'ready'` is the RUNTIME measurement: the readiness sweep
      // asked the serving service, and it said it can load this without
      // fetching. It is the authority on its own filesystem.
      //
      // Neither is a guess and neither is inferred from the other, so this stays
      // `false` with its named reason when both are absent — including when
      // readiness is `unknown`, which means nobody looked, not "probably fine".
      //
      // `NOT_APPLICABLE` counts as the bucket having it: the inventory stamps it
      // when the library ships its weights INSIDE the Python package
      // (`pyrnnoise`), i.e. there is nothing to fetch at all. `deepfilternet`
      // left that set in TASK-1030: its checkpoint is published to the bucket.
      const measured = entity.availability;
      const bucketHasIt = measured === AiModelAvailability.AVAILABLE || measured === AiModelAvailability.NOT_APPLICABLE;
      return bucketHasIt || readiness === 'ready' ? USABLE : { usable: false, reason: 'weights-not-available' };
    }

    // Every other class needs the connection plane. Absent collaborator ⇒ fail
    // CLOSED with a named cause, never an optimistic `true`.
    if (!this.providerConnections || !service || !entity.provider) {
      return { usable: false, reason: 'connection-resolver-unavailable' };
    }

    const facts = await this.connectionFacts(service, entity.provider, tenantId, cache);

    if (isTenantConnectionClass(providerClass)) {
      // TASK-958 D-3 — the verdict is about the connection this row was DECLARED on,
      // not about whichever row happens to hold the provider name. Without this, a
      // model on a disabled sibling would read `usable` because the tenant's DEFAULT
      // openai connection is fine — and then 503 at run time on a key it never names.
      const declared = entity.sourceConnectionId ? connectionIndex.get(entity.sourceConnectionId) : undefined;
      // TASK-1150 — `authMode: none` reads `hasKey: false` and needs no key: its stand-in is stored.
      const row = declared ? { enabled: declared.enabled, hasKey: declared.hasKey || isKeylessSelfHostConnection(declared) } : facts.tenantRow;
      if (!row || !row.enabled) return { usable: false, reason: 'no-enabled-connection' };
      return row.hasKey ? USABLE : { usable: false, reason: 'credential-missing' };
    }

    if (providerClass === 'engine-served') {
      // TASK-1166 (OD-1) — a built-in row declared on a slug-addressed SYSTEM connection is served
      // by THAT connection, which the provider-name read below cannot see.
      if (entity.tenantId === SYSTEM_TENANT_ID && entity.sourceConnectionId) {
        const declared = platformConnections.get(entity.sourceConnectionId);
        return declared?.enabled && declared.resourceStatus === ResourceStatusType.ENABLED ? USABLE : { usable: false, reason: 'no-enabled-connection' };
      }
      // A platform engine has no credential to bring: ENABLED is the whole test.
      return facts.resolved ? USABLE : { usable: false, reason: 'no-enabled-connection' };
    }

    // cloud-platform — the cascade decided; this only NAMES the outcome.
    if (facts.resolved?.hasKey) return USABLE;
    if (facts.tenantRow && !facts.tenantRow.enabled) return { usable: false, reason: 'no-enabled-connection' };
    if (facts.resolved) return { usable: false, reason: 'credential-missing' };
    // A keyed, ENABLED SYSTEM row that the cascade still refused can only mean
    // the platform-default entitlement is not granted — a different fix from
    // "nobody configured this provider", so it gets a different token.
    if (facts.systemRow?.enabled && facts.systemRow.hasKey) return { usable: false, reason: 'platform-credential-not-entitled' };
    return { usable: false, reason: 'no-enabled-connection' };
  }

  /**
   * The picker's GROUP entries: every ENABLED tenant connection that could carry
   * models (so a freshly-configured connection with nothing declared yet is
   * visible and actionable), any provider the tenant's own rows name, and then
   * the single Hope entry.
   */
  private async catalogueProviders(
    visibleModels: CatalogueModelResponse[],
    classified: Array<{ entity: AiModelEntity; service: ProviderService | null; providerClass: ProviderClass; providerId: string }>,
    tenantId: string,
    cache: Map<string, ConnectionFacts>,
    connectionIndex: ConnectionIndex,
  ): Promise<CatalogueProviderResponse[]> {
    const countByProviderId = new Map<string, number>();
    for (const model of visibleModels) countByProviderId.set(model.providerId, (countByProviderId.get(model.providerId) ?? 0) + 1);

    const byo = new Map<string, CatalogueProviderResponse>();

    // (a) the tenant's own ENABLED connections — ONE entry per CONNECTION (D-5), not
    // per vendor, so two accounts of one vendor are two things an author can pick
    // between. `name` stays the VENDOR label: the console renders it as
    // `<name> (BYO) · <connection>`, so putting the connection in both halves would
    // say the same thing twice and lose which vendor is being spent.
    if (this.providerConnections && tenantId !== SYSTEM_TENANT_ID) {
      const services = new Set<ProviderService>();
      for (const { service } of classified) if (service) services.add(service);
      for (const row of connectionIndex.values()) {
        const service = row.service as ProviderService;
        if (!services.has(service) || !row.enabled || !mayTenantHold(service, row.provider)) continue;
        const id = byoProviderId(service, row.slug);
        const usable = row.hasKey || isKeylessSelfHostConnection(row);
        byo.set(id, {
          id,
          group: 'byo',
          name: row.provider,
          providerClass: isTenantSelfHostProvider(service, row.provider) ? 'tenant-self-host' : 'cloud-byo',
          connectionId: row.id,
          connectionSlug: row.slug,
          connectionName: row.name ?? null,
          isDefault: row.isDefault,
          usable,
          reason: usable ? null : 'credential-missing',
          modelCount: countByProviderId.get(id) ?? 0,
        });
      }
    }

    // (b) any CONNECTION the tenant's OWN rows name that (a) did not produce — one
    // that was disabled, or deleted under its models. The models stay listed and
    // unusable under their own connection rather than vanishing, or (worse) merging
    // into the default and reading as "this spends the default key".
    for (const { entity, service, providerClass, providerId } of classified) {
      if (!isTenantConnectionClass(providerClass) || byo.has(providerId)) continue;
      const declared = entity.sourceConnectionId ? connectionIndex.get(entity.sourceConnectionId) : undefined;
      const facts = service && entity.provider ? await this.connectionFacts(service, entity.provider, tenantId, cache) : null;
      byo.set(providerId, {
        id: providerId,
        group: 'byo',
        name: entity.provider ?? providerId,
        providerClass,
        connectionId: declared?.id ?? entity.sourceConnectionId ?? facts?.tenantRow?.id ?? null,
        connectionSlug: declared?.slug ?? null,
        connectionName: declared?.name ?? null,
        isDefault: declared ? declared.isDefault : null,
        usable: false,
        reason: 'no-enabled-connection',
        modelCount: countByProviderId.get(providerId) ?? 0,
      });
    }

    const hopeCount = countByProviderId.get(PROVIDER_GROUP_HOPE) ?? 0;
    const hopeUsable = visibleModels.some((m) => m.providerId === PROVIDER_GROUP_HOPE && m.usable);
    const hope: CatalogueProviderResponse = {
      id: PROVIDER_GROUP_HOPE,
      group: PROVIDER_GROUP_HOPE,
      name: 'Hope provider',
      // The GROUP has no class; each of its models carries its own.
      providerClass: null,
      connectionId: null,
      // The `hope` group is the PLATFORM's own credential, so naming a tenant
      // connection beside it would be a claim about spend that is simply untrue.
      connectionSlug: null,
      connectionName: null,
      isDefault: null,
      usable: hopeUsable,
      reason: hopeUsable ? null : 'no-usable-model',
      modelCount: hopeCount,
    };

    // BYO first (OD-A picker order), then the single Hope entry.
    return [...[...byo.values()].sort((a, b) => a.id.localeCompare(b.id)), hope];
  }

  /**
   * The registry is a SUPER_ADMIN plane. A 403 (privilege), not a 404 — the
   * caller can already read the row it is trying to write.
   */
  /**
   * TASK-890 §3.1 — the ENGINE-SERVED half of the conditional `wireModelId` rule.
   *
   * `wireModelId` is the ROUTED id since routing was re-pointed off the locator
   * `sourceUri`, so a row that cannot produce one cannot be invoked. The ENTITY
   * enforces the CLOUD half (`AiModelEntity.validate`); it deliberately does not
   * restate WHICH providers are engine-served, because that is a provider-plane
   * fact (`ENGINE_SERVED_PROVIDERS`) and a DB-agnostic entity holding a second
   * copy of it is how the two drift apart. So the service enforces this half.
   *
   * `built-in` and the bucket-loaded self-host providers are NOT covered: their
   * weights are loaded from a path and nothing goes on a wire for them.
   */
  private assertNotTenantSelfHostProvider(provider: string | null | undefined): void {
    if (provider === TENANT_SELF_HOST_PROVIDER_ID) {
      throw new BadRequestException(`'${provider}' names a tenant's own service. Its models are declared on that tenant's connection, not in the platform registry.`);
    }
  }

  private assertEngineServedWireId(
    provider: string | null | undefined,
    deploymentKind: AiDeploymentKind,
    wireModelId: string | null | undefined,
  ): void {
    if (deploymentKind === AiDeploymentKind.CLOUD) return; // the entity owns that half
    if (!provider || !ENGINE_SERVED_PROVIDERS.has(provider)) return;
    if (!wireModelId?.trim()) {
      throw new BadRequestException(
        `Provider '${provider}' serves its own model store, so the row needs a wireModelId — the id the engine answers to on the wire.`,
      );
    }
  }

  /**
   * One-word statuses for the registry view. Advisory like {@link withLifecycle}:
   * a derivation failure never fails the read; the row reports `NOT_OBSERVED`.
   */
  private async statusesFor(models: AiModelEntity[]): Promise<Map<string, ModelLifecycleStatus>> {
    if (!this.lifecycle?.statusForRows || models.length === 0) return new Map();
    try {
      return await this.lifecycle.statusForRows(models);
    } catch (error) {
      // swallow-ok: the status is advisory — the registry view never fails on it; logged with the row count.
      this.logger.warn({
        message: 'ai_model.registry_view.status_failed',
        rows: models.length,
        error: error instanceof Error ? error.message : String(error),
      });
      return new Map();
    }
  }

  /** 400 when the registry-view query names a column the view does not expose. */
  private assertRegistryViewQuery(props: { filters?: unknown; searchFields?: string[]; sort?: Array<Record<string, unknown>> }): void {
    const named = [...filterFieldsOf(props.filters), ...(props.searchFields ?? []), ...(props.sort ?? []).flatMap((entry) => Object.keys(entry))];
    const hidden = [...new Set(named.filter((field) => !REGISTRY_VIEW_QUERY_FIELDS.has(field)))];
    if (hidden.length > 0) {
      throw new BadRequestException(`The registry view cannot filter, search or sort on: ${hidden.join(', ')}.`);
    }
  }

  /**
   * The UNSCOPED base client for SYSTEM writes — see the class doc. Only ever
   * reached AFTER `assertPlatformRegistryAdmin`, so the lane is never open to a tenant
   * admin. When CLS already carries the SYSTEM tenant the extended client
   * would work too; using the lane unconditionally keeps one write path.
   */
  private writeLane(): CoreDatabaseService['baseClient'] {
    return this.databaseService.baseClient;
  }

  /** TASK-1188 — the engine registry, or 503 when this composition did not wire it (never a guess). */
  private requireEngines(): InferenceEngineRegistrationGuard {
    if (!this.engines) throw new ServiceUnavailableException('The inference engine registry is unavailable; an engine cannot be named right now.');
    return this.engines;
  }

  /** A registry row by id, or 404. Reads stay on the extended client (shared-read widening). */
  private async findRegistryRow(id: string): Promise<AiModelEntity> {
    const existing = await this.aiModelRepository.findById(id);
    if (!existing || existing.tenantId !== SYSTEM_TENANT_ID) {
      throw new NotFoundException(`Model ${id} not found`);
    }
    return existing;
  }
}

/** TASK-1166 — the task a registered model serves when the request names none: the service's main one. */
const DEFAULT_TASK_TYPE_FOR_SERVICE: Readonly<Record<ByoDeclarableService, ModelTaskType>> = Object.freeze({
  llm: ModelTaskType.TEXT_GENERATION,
  stt: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
  tts: ModelTaskType.TEXT_TO_SPEECH,
});

/** TASK-1166 AC-B3 — the first `<slug>-<n>` (n ≥ 2) not taken, within the 100-character slug limit. */
/**
 * The serving library and workload of a row registered on a built-in engine connection (F-3), in the
 * vocabulary the seeded engine rows already use. LM Studio and vLLM have their own workloads; Ollama and
 * llama.cpp are reached through the text service.
 */
function engineIdentity(provider: string): { libraryName: string; servedBy: string } {
  switch (providerTypeOfLegacyProvider(provider)) {
    case 'lm-studio':
      return { libraryName: 'lm-studio', servedBy: 'lmstudio' };
    case 'hope-vllm':
      return { libraryName: 'vllm', servedBy: 'vllm' };
    case 'hope-llama-cpp':
      return { libraryName: 'llama.cpp', servedBy: 'text' };
    default:
      return { libraryName: 'ollama', servedBy: 'text' };
  }
}

function nextFreeSlug(slug: string, taken: ReadonlySet<string>): string {
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${slug.slice(0, 100 - suffix.length).replace(/[-.]+$/, '')}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}
