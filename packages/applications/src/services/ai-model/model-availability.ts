/**
 * TASK-1166 (D-3, OD-11, OD-13) — may this tenant use this model?
 *
 * ONE pure decision, `isModelAvailableToTenant`, read by the tenant catalogue and by every
 * inference tier (selected model, agent fallback, tenant task default, platform task default).
 * The inputs are loaded per tenant in a FIXED number of batched queries by
 * `ModelAvailabilityReader`, never per candidate.
 *
 * The rules, in the order they are named:
 *  0. TASK-1188 C-3 `NOT_PUBLISHED` (hidden) — a built-in (SYSTEM) model whose `limitedToTenants` is
 *     non-empty and does not name the tenant, or a model served on a SYSTEM connection whose
 *     `limitedToTenants` does not (for a legacy connection-less model: the SYSTEM default row of its
 *     `(service, provider)`). Empty means every tenant. Checked first: a model the tenant may not
 *     even see says so before any greyed reason. Never applies to the SYSTEM tenant, nor in
 *     `platform-task` mode.
 *  1. `NOT_IN_PLAN` — a built-in (SYSTEM) model limited to plans the tenant's plan is not in. An
 *     empty `limitedToPlans` means every plan. A tenant's OWN model is never plan-limited: plans
 *     bound the built-in catalogue only (entitlements bound, they never supply).
 *  2. `MODEL_OPTED_OUT` — the tenant switched that built-in model off.
 *  3. `PROVIDER_OPTED_OUT` — the tenant switched off the built-in self-hosted provider that serves
 *     the model: the SYSTEM connection the model is declared on, or, for a legacy engine model
 *     with no source connection, the SYSTEM default row of its `(service, provider)`.
 *  4. `CONNECTION_SUSPENDED` — the connection the model is declared on was suspended by the
 *     platform (OD-13). The chain skips it; only the platform restores it.
 *  4b. TASK-1188 C-4 (P3-OD-3) — `SPEND_CAP_REACHED` (greyed): the candidate is served on PLATFORM funds
 *     (a SYSTEM connection, or — for a legacy connection-less model — the SYSTEM default row of a
 *     provider the tenant holds no keyed default of its own for) and the tenant's monthly cap on that
 *     connection or `(service, provider)` is reached. The state is precomputed per tenant by
 *     `ProviderSpendMeter` (`SpendCapState`), so the rule is a set lookup. A tenant BYO candidate is
 *     never in the sets, so it is never capped. The last tenant rule: an entitlement refusal is named
 *     first. Never applies to the SYSTEM tenant, nor in `platform-task` mode.
 *  5. TASK-1188 C-5 (P2-OD-4) — `ENGINE_NOT_REGISTERED` / `ENGINE_UNHEALTHY`: the model's SERVING
 *     connection is a SYSTEM self-hosted inference row that no engine owns (or whose engine is
 *     RETIRED), or whose engine is DEGRADED. Read by the gate (`TenantModelGate`) from the engine
 *     registry in batches (`EngineServingReader`), after rules 1-4, at every chain tier. A cloud
 *     vendor or a tenant's own endpoint is not an engine and adds no refusal.
 *
 * Configuration, not content: the opt-out rows are tenant-owned rows that REFERENCE SYSTEM rows,
 * never copies of them, and the context is keyed by tenant (one tenant's opt-out never changes
 * another tenant's answer).
 */
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { isSlugAddressedSystemRow, type ProviderService } from '../ai-provider-connection/constants';
import {
  INFERENCE_ENGINE_STATUS,
  isSystemSelfHostedInferenceConnection,
  type EngineServingState,
} from '../inference-engine/inference-engine.constants';

export const MODEL_UNAVAILABLE_REASONS = [
  'NOT_PUBLISHED',
  'NOT_IN_PLAN',
  'MODEL_OPTED_OUT',
  'PROVIDER_OPTED_OUT',
  'CONNECTION_SUSPENDED',
  'ENGINE_NOT_REGISTERED',
  'ENGINE_UNHEALTHY',
  'SPEND_CAP_REACHED',
] as const;
export type ModelUnavailableReason = (typeof MODEL_UNAVAILABLE_REASONS)[number];

/** What the decision reads off a model. Both `AiModelEntity` and a resolved agent model fit. */
export interface AvailabilityModel {
  /** The registry row id; absent when the caller only holds a slug-addressed projection. */
  id?: string | null;
  tenantId: string;
  provider: string | null;
  /** The provider-connection service this model is served on (`llm`, `stt`, `tts`). */
  service: ProviderService | null;
  sourceConnectionId?: string | null;
  limitedToPlans?: readonly string[] | null;
  /** TASK-1188 C-3 — tenants a built-in model is published to; empty = every tenant. */
  limitedToTenants?: readonly string[] | null;
}

export interface TenantOptOuts {
  modelIds: ReadonlySet<string>;
  connectionIds: ReadonlySet<string>;
  /** `${service}|${provider}` of every switched-off SYSTEM DEFAULT row (legacy engine models). */
  providerKeys: ReadonlySet<string>;
}

export interface ConnectionState {
  suspendedConnectionIds: ReadonlySet<string>;
}

/**
 * TASK-1188 C-3 — what is NOT published to one tenant. Configuration on the SYSTEM rows, read per
 * tenant (never a copy): `tenantId` is the asker (SYSTEM, or null, is bound by nothing).
 */
export interface PublishScope {
  tenantId: string | null;
  /** SYSTEM connections whose non-empty `limitedToTenants` omits the tenant. */
  unpublishedConnectionIds: ReadonlySet<string>;
  /** `${service}|${provider}` of such SYSTEM DEFAULT rows (they stand for legacy connection-less models). */
  unpublishedProviderKeys: ReadonlySet<string>;
}

/**
 * TASK-1188 C-4 — the PLATFORM-FUNDED serving targets whose spend cap is reached for one tenant this
 * month. Precomputed by `ProviderSpendMeter.reachedFor` (caps + month-to-date spend + funding), keyed
 * by tenant and cached briefly there.
 */
export interface SpendCapState {
  /**
   * SYSTEM connection ids that are capped: the connection of a reached connection cap, and every
   * SYSTEM connection of a reached provider-wide cap. A tenant's own connection never appears.
   */
  cappedConnectionIds: ReadonlySet<string>;
  /**
   * `${service}|${provider}` a LEGACY (connection-less) candidate resolves to platform funds for and
   * whose cap is reached. Absent when the tenant holds an enabled, keyed DEFAULT row of its own for
   * that provider (then such a candidate is tenant-funded and never capped).
   */
  cappedProviderKeys: ReadonlySet<string>;
}

export function emptySpendCapState(): SpendCapState {
  return { cappedConnectionIds: new Set<string>(), cappedProviderKeys: new Set<string>() };
}

/** What opens a tenant's cap state (`ProviderSpendMeter` in production). */
export interface SpendCapPort {
  reachedFor(tenantId: string): Promise<SpendCapState>;
}

const NO_SPEND_CAPS: SpendCapState = Object.freeze(emptySpendCapState());

const NO_PUBLISH_SCOPE: PublishScope = Object.freeze({
  tenantId: null,
  unpublishedConnectionIds: new Set<string>(),
  unpublishedProviderKeys: new Set<string>(),
});

export type ModelAvailability = { available: true; reason?: undefined } | { available: false; reason: ModelUnavailableReason };

const AVAILABLE: ModelAvailability = Object.freeze({ available: true });

/**
 * The decision. `tenantPlan` null means no plan binds the caller (the SYSTEM tenant): nothing is
 * plan-limited for the platform itself.
 */
export function isModelAvailableToTenant(
  model: AvailabilityModel,
  tenantPlan: string | null,
  optOuts: TenantOptOuts,
  connectionState: ConnectionState,
  publish: PublishScope = NO_PUBLISH_SCOPE,
  spendCaps: SpendCapState = NO_SPEND_CAPS,
): ModelAvailability {
  const builtIn = model.tenantId === SYSTEM_TENANT_ID;
  if (isUnpublished(model, publish)) return { available: false, reason: 'NOT_PUBLISHED' };
  const plans = model.limitedToPlans ?? [];
  if (builtIn && tenantPlan !== null && plans.length > 0 && !plans.includes(tenantPlan)) {
    return { available: false, reason: 'NOT_IN_PLAN' };
  }
  if (model.id && optOuts.modelIds.has(model.id)) return { available: false, reason: 'MODEL_OPTED_OUT' };
  const connectionId = model.sourceConnectionId ?? null;
  if (connectionId && optOuts.connectionIds.has(connectionId)) return { available: false, reason: 'PROVIDER_OPTED_OUT' };
  if (builtIn && !connectionId && model.service && model.provider && optOuts.providerKeys.has(availabilityProviderKey(model.service, model.provider))) {
    return { available: false, reason: 'PROVIDER_OPTED_OUT' };
  }
  if (connectionId && connectionState.suspendedConnectionIds.has(connectionId)) return { available: false, reason: 'CONNECTION_SUSPENDED' };
  if (isSpendCapped(model, spendCaps)) return { available: false, reason: 'SPEND_CAP_REACHED' };
  return AVAILABLE;
}

/**
 * TASK-1188 C-4 — rule 4b: the candidate's platform funding is capped. A connection-addressed candidate
 * is capped only when THAT connection is (a tenant's own row never is); a legacy one by its
 * `(service, provider)`, which the meter leaves out when the tenant funds that provider itself.
 */
function isSpendCapped(model: AvailabilityModel, spendCaps: SpendCapState): boolean {
  const connectionId = model.sourceConnectionId ?? null;
  if (connectionId) return spendCaps.cappedConnectionIds.has(connectionId);
  return !!model.service && !!model.provider && spendCaps.cappedProviderKeys.has(availabilityProviderKey(model.service, model.provider));
}

/** TASK-1188 C-3 — rule 0: the model, or the SYSTEM connection serving it, is not published to the tenant. */
function isUnpublished(model: AvailabilityModel, publish: PublishScope): boolean {
  const tenantId = publish.tenantId;
  if (!tenantId || tenantId === SYSTEM_TENANT_ID) return false;
  const tenants = model.limitedToTenants ?? [];
  if (model.tenantId === SYSTEM_TENANT_ID && tenants.length > 0 && !tenants.includes(tenantId)) return true;
  const connectionId = model.sourceConnectionId ?? null;
  if (connectionId) return publish.unpublishedConnectionIds.has(connectionId);
  return (
    model.tenantId === SYSTEM_TENANT_ID &&
    !!model.service &&
    !!model.provider &&
    publish.unpublishedProviderKeys.has(availabilityProviderKey(model.service, model.provider))
  );
}

export function availabilityProviderKey(service: string, provider: string): string {
  return `${service}|${provider}`;
}

/** Everything the decision needs for ONE tenant. */
export interface TenantAvailabilityContext {
  tenantId: string;
  tenantPlan: string | null;
  optOuts: TenantOptOuts;
  connectionState: ConnectionState;
  /** TASK-1188 C-3 — what is not published to this tenant. */
  publish: PublishScope;
  /** TASK-1188 C-4 — the platform-funded targets whose spend cap is reached this month. */
  spendCaps: SpendCapState;
}

export function emptyTenantAvailability(tenantId: string = SYSTEM_TENANT_ID): TenantAvailabilityContext {
  return {
    tenantId,
    tenantPlan: null,
    optOuts: { modelIds: new Set(), connectionIds: new Set(), providerKeys: new Set() },
    connectionState: { suspendedConnectionIds: new Set() },
    publish: { tenantId, unpublishedConnectionIds: new Set(), unpublishedProviderKeys: new Set() },
    spendCaps: emptySpendCapState(),
  };
}

export function availabilityIn(context: TenantAvailabilityContext, model: AvailabilityModel): ModelAvailability {
  return isModelAvailableToTenant(model, context.tenantPlan, context.optOuts, context.connectionState, context.publish, context.spendCaps);
}

/**
 * The resolver's refusal of a SELECTED model the tenant may not use while the agent's autoSwitch is
 * off. Mirrors `ProviderVetoedException` (409, fail closed, never another tier).
 */
export class ModelUnavailableException extends ConflictException {
  readonly reason: ModelUnavailableReason;

  constructor(reason: ModelUnavailableReason, modelSlug: string, tenantId: string) {
    super({
      code: MODEL_UNAVAILABLE_CODES[reason],
      reason,
      message:
        `Model '${modelSlug}' ${MODEL_UNAVAILABLE_WHY[reason]} (tenant '${tenantId}'), and the agent's autoSwitch is off, so no other model serves it. ` +
        'Bind another model, or turn autoSwitch on.',
    });
    this.reason = reason;
  }
}

/** TASK-1188 Phase 2 follow-up — the stable code of an eligibility gate that is not wired. */
export const ELIGIBILITY_GATE_UNAVAILABLE = 'ELIGIBILITY_GATE_UNAVAILABLE';

/**
 * TASK-1188 Phase 2 follow-up — no eligibility gate could be opened (a repository, the engine
 * registry or the opener itself is not wired). Every resolver FAILS CLOSED on it (503): a model the
 * gate could not check is never admitted. In production DI the gate is always wired, so this is a
 * wiring fault surfaced loudly rather than a permissive gate hidden quietly.
 */
export class EligibilityGateUnavailableException extends ServiceUnavailableException {
  constructor(where: string) {
    super({
      code: ELIGIBILITY_GATE_UNAVAILABLE,
      message: `The model eligibility gate is not wired (${where}), so no model is admitted.`,
    });
  }
}

/** The stable `code` each refusal surfaces as. TASK-1188 — the engine reasons are their own codes. */
export const MODEL_UNAVAILABLE_CODES: Readonly<Record<ModelUnavailableReason, string>> = Object.freeze({
  NOT_PUBLISHED: 'MODEL_NOT_PUBLISHED',
  NOT_IN_PLAN: 'MODEL_NOT_IN_PLAN',
  MODEL_OPTED_OUT: 'MODEL_VETOED',
  PROVIDER_OPTED_OUT: 'MODEL_VETOED',
  CONNECTION_SUSPENDED: 'CONNECTION_SUSPENDED',
  ENGINE_NOT_REGISTERED: 'ENGINE_NOT_REGISTERED',
  ENGINE_UNHEALTHY: 'ENGINE_UNHEALTHY',
  SPEND_CAP_REACHED: 'SPEND_CAP_REACHED',
});

/** Why, in words, for the refusal message. */
export const MODEL_UNAVAILABLE_WHY: Readonly<Record<ModelUnavailableReason, string>> = Object.freeze({
  NOT_PUBLISHED: 'is not available to this tenant',
  NOT_IN_PLAN: "is not in this tenant's plan",
  MODEL_OPTED_OUT: 'is switched off for this tenant',
  PROVIDER_OPTED_OUT: 'is served by a provider switched off for this tenant',
  CONNECTION_SUSPENDED: 'is declared on a connection the platform suspended',
  ENGINE_NOT_REGISTERED: 'is served by an inference engine that is not registered (or is retired)',
  ENGINE_UNHEALTHY: 'is served by an inference engine that is unhealthy (degraded)',
  SPEND_CAP_REACHED: 'is served on platform funds whose monthly spend cap for this tenant is reached',
});

// ---------------------------------------------------------------------------------------------
// The batched loader
// ---------------------------------------------------------------------------------------------

type FindAll<T> = { findAll(args: { filters: Record<string, unknown> } & Record<string, unknown>): Promise<T[]> };

interface OptOutRow {
  modelId?: string | null;
  connectionId?: string | null;
  optedOut: boolean;
}
interface ConnectionRow {
  id: string;
  tenantId: string;
  service?: string;
  provider?: string;
  defaultForProvider?: string | null;
  limitedToTenants?: readonly string[] | null;
}
interface ModelRow {
  id: string;
  slug: string;
  tenantId: string;
  limitedToPlans?: readonly string[] | null;
  limitedToTenants?: readonly string[] | null;
}

export interface ModelAvailabilityReaderDeps {
  tenants: { findById(id: string): Promise<{ plan?: string | null }> };
  optOuts: FindAll<OptOutRow>;
  connections: FindAll<ConnectionRow>;
  models: FindAll<ModelRow>;
  /**
   * TASK-1188 C-4 — the tenant's reached spend caps. Absent: nothing is capped (a reader built for an
   * entitlement check, such as the reference-set flags). The inference gate's opener
   * (`ProviderCredentialResolver.availabilityFor`) always wires it, and fails closed without it.
   */
  spendCaps?: SpendCapPort;
}

/**
 * Loads a tenant's availability context: the plan (fails CLOSED when unreadable, like the
 * catalogue's tier read), its live opt-outs, the provider keys of opted-out SYSTEM default rows,
 * and the tenant's SUSPENDED connections. Three or four queries, whatever the number of models.
 */
export class ModelAvailabilityReader {
  constructor(private readonly deps: ModelAvailabilityReaderDeps) {}

  async load(tenantId: string): Promise<TenantAvailabilityContext> {
    if (tenantId === SYSTEM_TENANT_ID) return emptyTenantAvailability();

    const [tenant, optOutRows, suspended, limited, spendCaps] = await Promise.all([
      this.deps.tenants.findById(tenantId),
      this.deps.optOuts.findAll({ filters: { tenantId, optedOut: true } }),
      this.deps.connections.findAll({ filters: { tenantId, resourceStatus: ResourceStatusType.SUSPENDED } }),
      // TASK-1188 C-3 — every publish-limited SYSTEM connection; the ones omitting this tenant are unpublished.
      this.deps.connections.findAll({ filters: { tenantId: SYSTEM_TENANT_ID, limitedToTenants: { isEmpty: false } } }),
      // TASK-1188 C-4 — the reached caps (cached per tenant by the meter; one read when none exist).
      this.deps.spendCaps ? this.deps.spendCaps.reachedFor(tenantId) : Promise.resolve(emptySpendCapState()),
    ]);

    const live = optOutRows.filter((row) => row.optedOut);
    const modelIds = new Set(live.map((row) => row.modelId).filter((id): id is string => !!id));
    const connectionIds = new Set(live.map((row) => row.connectionId).filter((id): id is string => !!id));

    const providerKeys = new Set<string>();
    if (connectionIds.size > 0) {
      const rows = await this.deps.connections.findAll({ filters: { tenantId: SYSTEM_TENANT_ID, id: { in: [...connectionIds] } } });
      for (const row of rows) {
        // Only THE platform row of a provider stands for its legacy (connection-less) models. A
        // slug-addressed sibling serves exactly the models declared on it, matched by id above.
        if (row.tenantId === SYSTEM_TENANT_ID && row.service && row.provider && row.defaultForProvider === row.provider) {
          providerKeys.add(availabilityProviderKey(row.service, row.provider));
        }
      }
    }

    return {
      tenantId,
      tenantPlan: tenant.plan ?? null,
      optOuts: { modelIds, connectionIds, providerKeys },
      connectionState: { suspendedConnectionIds: new Set(suspended.map((row) => row.id)) },
      publish: publishScopeOf(tenantId, limited),
      spendCaps,
    };
  }

  /** The built-in rows behind a set of slugs, in ONE query (a resolved agent model carries no id). */
  async builtInsBySlug(slugs: readonly string[]): Promise<Map<string, ModelRow>> {
    const wanted = [...new Set(slugs)].filter(Boolean);
    if (wanted.length === 0) return new Map();
    const rows = await this.deps.models.findAll({ filters: { tenantId: SYSTEM_TENANT_ID, slug: { in: wanted } } });
    return new Map(rows.filter((row) => row.tenantId === SYSTEM_TENANT_ID).map((row) => [row.slug, row]));
  }
}

/** TASK-1188 C-3 — the SYSTEM connections (and default-row provider keys) not published to `tenantId`. */
function publishScopeOf(tenantId: string, rows: readonly ConnectionRow[]): PublishScope {
  const unpublished = rows.filter((row) => {
    const tenants = row.limitedToTenants ?? [];
    return row.tenantId === SYSTEM_TENANT_ID && tenants.length > 0 && !tenants.includes(tenantId);
  });
  const providerKeys = unpublished
    .filter((row) => row.service && row.provider && row.defaultForProvider === row.provider)
    .map((row) => availabilityProviderKey(row.service!, row.provider!));
  return { tenantId, unpublishedConnectionIds: new Set(unpublished.map((row) => row.id)), unpublishedProviderKeys: new Set(providerKeys) };
}

/** A model as an inference tier holds it: an entity (task default) or a resolved agent model. */
export interface GateModel {
  id?: string | null;
  slug: string;
  tenantId: string;
  provider: string | null;
  sourceConnectionId?: string | null;
  limitedToPlans?: readonly string[] | null;
  limitedToTenants?: readonly string[] | null;
}

// ---------------------------------------------------------------------------------------------
// TASK-1188 C-5 — the engine half: which engine serves a model, and is it serving
// ---------------------------------------------------------------------------------------------

/** The engine serving state of the connections a set of candidates is served on. */
export interface EngineServingStates {
  /** By connection id: only SYSTEM self-hosted inference rows appear; absent means `NOT_AN_ENGINE`. */
  byConnectionId: ReadonlyMap<string, EngineServingState>;
  /** By `${service}|${provider}` of the SYSTEM default row a legacy (connection-less) model is served on. */
  byProviderKey: ReadonlyMap<string, EngineServingState>;
}

export interface EngineServingRequest {
  connectionIds: readonly string[];
  /** `availabilityProviderKey(service, provider)` of each legacy candidate. */
  providerKeys: readonly string[];
}

export interface EngineServingPort {
  load(request: EngineServingRequest): Promise<EngineServingStates>;
}

interface EngineRow {
  connectionId: string;
  status: string;
}

export interface EngineServingReaderDeps {
  /** SYSTEM connection rows (the shared-read widening admits them from any tenant scope). */
  connections: FindAll<ConnectionRow>;
  /** `InferenceEngineRepository.findByConnectionIds`: ONE query for every connection. */
  engines: { findByConnectionIds(connectionIds: string[]): Promise<EngineRow[]> };
  /**
   * The scope the reads run in. A platform task may run with no tenant on the CLS store (a
   * service-token or event context), where a tenant-scoped read is refused, so its opener pins the
   * reads to SYSTEM. Absent: the caller's own scope (a tenant gate opens inside its request).
   */
  runInScope?: <T>(fn: () => Promise<T>) => Promise<T>;
}

/**
 * The SAME answer `IInferenceEngineRegistry.servingStateFor` gives, for MANY connections in at most
 * three queries: SYSTEM rows by id and SYSTEM default rows by provider (in parallel), then the engines
 * owning the self-hosted ones. Parity is pinned by `model-availability.engine.task1188.test.ts`.
 *
 * Which connection serves a model is the credential resolver's rule (`ProviderCredentialResolver`):
 * `sourceConnectionId` when the row names one; otherwise THE SYSTEM row of `(service, provider)`
 * (`defaultForProvider === provider`), never a slug-addressed sibling (TASK-1166 OD-1). A tenant's
 * own row never belongs to an engine, so it is not read.
 */
export class EngineServingReader implements EngineServingPort {
  constructor(private readonly deps: EngineServingReaderDeps) {}

  async load(request: EngineServingRequest): Promise<EngineServingStates> {
    const connectionIds = [...new Set(request.connectionIds)].filter(Boolean);
    const legacy = [...new Set(request.providerKeys)]
      .map((key) => ({ key, service: key.split('|')[0] as ProviderService, provider: key.split('|').slice(1).join('|') }))
      .filter(({ service, provider }) => !!service && !!provider && !isSlugAddressedSystemRow(service, provider));
    if (connectionIds.length === 0 && legacy.length === 0) return { byConnectionId: new Map(), byProviderKey: new Map() };
    const scope = this.deps.runInScope ?? (<T>(fn: () => Promise<T>) => fn());

    return scope(async () => {
      const [byId, byProvider] = await Promise.all([
        connectionIds.length > 0 ? this.deps.connections.findAll({ filters: { tenantId: SYSTEM_TENANT_ID, id: { in: connectionIds } } }) : [],
        legacy.length > 0
          ? this.deps.connections.findAll({
              filters: {
                tenantId: SYSTEM_TENANT_ID,
                service: { in: [...new Set(legacy.map((l) => l.service))] },
                defaultForProvider: { in: [...new Set(legacy.map((l) => l.provider))] },
              },
            })
          : [],
      ]);
      const engineRows = (row: ConnectionRow): boolean =>
        row.tenantId === SYSTEM_TENANT_ID && !!row.service && !!row.provider && isSystemSelfHostedInferenceConnection(row as Required<ConnectionRow>);
      const idRows = byId.filter((row) => connectionIds.includes(row.id) && engineRows(row));
      const wantedKeys = new Set(legacy.map((l) => l.key));
      const defaultRows = byProvider.filter(
        (row) => engineRows(row) && row.defaultForProvider === row.provider && wantedKeys.has(availabilityProviderKey(row.service!, row.provider!)),
      );
      const ownedIds = [...new Set([...idRows, ...defaultRows].map((row) => row.id))];
      const engines = ownedIds.length > 0 ? await this.deps.engines.findByConnectionIds(ownedIds) : [];
      const engineOf = new Map(engines.map((engine) => [engine.connectionId, engine]));
      const stateOf = (connectionId: string): EngineServingState => servingStateOfEngine(engineOf.get(connectionId));

      return {
        byConnectionId: new Map(idRows.map((row) => [row.id, stateOf(row.id)])),
        byProviderKey: new Map(defaultRows.map((row) => [availabilityProviderKey(row.service!, row.provider!), stateOf(row.id)])),
      };
    });
  }
}

/** The registry's status rule for a SYSTEM self-hosted connection (`InferenceEngineRegistryService.servingStateFor`). */
function servingStateOfEngine(engine: EngineRow | undefined): EngineServingState {
  if (!engine || engine.status === INFERENCE_ENGINE_STATUS.RETIRED) return 'NOT_REGISTERED';
  if (engine.status === INFERENCE_ENGINE_STATUS.REGISTERED || engine.status === INFERENCE_ENGINE_STATUS.HEALTHY) return 'SERVING';
  // DEGRADED, and any status this build does not know, is not a serving engine.
  return 'UNHEALTHY';
}

/** The refusal an engine state is, or null (`SERVING` and `NOT_AN_ENGINE` refuse nothing). */
export function engineRefusal(state: EngineServingState | undefined): ModelUnavailableReason | null {
  if (state === 'NOT_REGISTERED') return 'ENGINE_NOT_REGISTERED';
  if (state === 'UNHEALTHY') return 'ENGINE_UNHEALTHY';
  return null;
}

/**
 * `tenant` — every rule (publish scope, plan, opt-outs, suspension, spend cap, engine). `platform-task` — a task the PLATFORM
 * runs on every tenant's behalf (NER, guardrail judges, the harness judge, `nlp.*`): no plan binds
 * it and no tenant opts out of it, so ONLY engine registration and health are checked (C-5).
 */
export type ModelGateMode = 'tenant' | 'platform-task';

/** What a resolver needs from a gate: `check`, and optionally a batched `prefetch`. */
export type ModelGateCheck = Pick<TenantModelGate, 'check'> & Partial<Pick<TenantModelGate, 'prefetch'>>;

const NO_BUILT_INS: Pick<ModelAvailabilityReader, 'builtInsBySlug'> = { builtInsBySlug: async () => new Map() };

/**
 * The per-tenant gate one resolution holds: the context is loaded ONCE, the built-in rows behind
 * the candidates' slugs and the engines behind their connections are read in batches (`prefetch`),
 * and `check` is then a lookup.
 */
export class TenantModelGate {
  private readonly builtIns = new Map<string, ModelRow | null>();
  private readonly engineByConnection = new Map<string, EngineServingState>();
  private readonly engineByProviderKey = new Map<string, EngineServingState>();

  constructor(
    readonly context: TenantAvailabilityContext,
    private readonly reader: Pick<ModelAvailabilityReader, 'builtInsBySlug'>,
    /** TASK-1188 C-5 — absent (a unit fixture) means no engine refusal. */
    private readonly engines: EngineServingPort | null = null,
    readonly mode: ModelGateMode = 'tenant',
  ) {}

  /** TASK-1188 C-5 — the gate a platform task holds: engine registration and health only. */
  static forPlatformTask(engines: EngineServingPort | null): TenantModelGate {
    return new TenantModelGate(emptyTenantAvailability(), NO_BUILT_INS, engines, 'platform-task');
  }

  /**
   * One query for every built-in candidate this gate has not seen yet, and one batch of engine reads
   * for every serving connection it has not seen yet. `service` is the plane the candidates serve on;
   * without it a legacy (connection-less) candidate's engine is read at `check` instead.
   */
  async prefetch(models: readonly GateModel[], service: ProviderService | null = null): Promise<void> {
    const missing = this.mode === 'tenant' ? models.filter((m) => this.needsLookup(m) && !this.builtIns.has(m.slug)).map((m) => m.slug) : [];
    await Promise.all([
      (async () => {
        if (missing.length === 0) return;
        const found = await this.reader.builtInsBySlug(missing);
        for (const slug of missing) this.builtIns.set(slug, found.get(slug) ?? null);
      })(),
      this.prefetchEngines(models, service),
    ]);
  }

  async check(model: GateModel, service: ProviderService | null): Promise<ModelAvailability> {
    await this.prefetch([model], service);
    if (this.mode === 'tenant') {
      const row = this.needsLookup(model) ? this.builtIns.get(model.slug) : null;
      const verdict = availabilityIn(this.context, {
        id: model.id ?? row?.id ?? null,
        tenantId: model.tenantId,
        provider: model.provider,
        service,
        sourceConnectionId: model.sourceConnectionId ?? null,
        limitedToPlans: model.limitedToPlans ?? row?.limitedToPlans ?? [],
        limitedToTenants: model.limitedToTenants ?? row?.limitedToTenants ?? [],
      });
      if (!verdict.available) return verdict;
    }
    const refusal = engineRefusal(this.engineStateOf(model, service));
    return refusal ? { available: false, reason: refusal } : AVAILABLE;
  }

  private engineKeyOf(model: GateModel, service: ProviderService | null): { connectionId: string } | { providerKey: string } | null {
    if (model.sourceConnectionId) return { connectionId: model.sourceConnectionId };
    if (service && model.provider) return { providerKey: availabilityProviderKey(service, model.provider) };
    return null;
  }

  private engineStateOf(model: GateModel, service: ProviderService | null): EngineServingState | undefined {
    const key = this.engineKeyOf(model, service);
    if (!key) return undefined;
    return 'connectionId' in key ? this.engineByConnection.get(key.connectionId) : this.engineByProviderKey.get(key.providerKey);
  }

  private async prefetchEngines(models: readonly GateModel[], service: ProviderService | null): Promise<void> {
    if (!this.engines) return;
    const connectionIds = new Set<string>();
    const providerKeys = new Set<string>();
    for (const model of models) {
      const key = this.engineKeyOf(model, service);
      if (!key) continue;
      if ('connectionId' in key) {
        if (!this.engineByConnection.has(key.connectionId)) connectionIds.add(key.connectionId);
      } else if (!this.engineByProviderKey.has(key.providerKey)) providerKeys.add(key.providerKey);
    }
    if (connectionIds.size === 0 && providerKeys.size === 0) return;
    const states = await this.engines.load({ connectionIds: [...connectionIds], providerKeys: [...providerKeys] });
    // Every key asked for is recorded, so an answer of "not an engine" is not asked again.
    for (const id of connectionIds) this.engineByConnection.set(id, states.byConnectionId.get(id) ?? 'NOT_AN_ENGINE');
    for (const key of providerKeys) this.engineByProviderKey.set(key, states.byProviderKey.get(key) ?? 'NOT_AN_ENGINE');
  }

  /** Only a built-in model can be plan- or publish-limited or switched off, and only a projection lacks id/lists. */
  private needsLookup(model: GateModel): boolean {
    return model.tenantId === SYSTEM_TENANT_ID && (!model.id || model.limitedToPlans === undefined || model.limitedToTenants === undefined);
  }
}
