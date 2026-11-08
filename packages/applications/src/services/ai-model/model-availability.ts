/**
 * TASK-1166 (D-3, OD-11, OD-13) — may this tenant use this model?
 *
 * ONE pure decision, `isModelAvailableToTenant`, read by the tenant catalogue and by every
 * inference tier (selected model, agent fallback, tenant task default, platform task default).
 * The inputs are loaded per tenant in a FIXED number of batched queries by
 * `ModelAvailabilityReader`, never per candidate.
 *
 * The rules, in the order they are named:
 *  1. `NOT_IN_PLAN` — a built-in (SYSTEM) model limited to plans the tenant's plan is not in. An
 *     empty `limitedToPlans` means every plan. A tenant's OWN model is never plan-limited: plans
 *     bound the built-in catalogue only (entitlements bound, they never supply).
 *  2. `MODEL_OPTED_OUT` — the tenant switched that built-in model off.
 *  3. `PROVIDER_OPTED_OUT` — the tenant switched off the built-in self-hosted provider that serves
 *     the model: the SYSTEM connection the model is declared on, or, for a legacy engine model
 *     with no source connection, the SYSTEM default row of its `(service, provider)`.
 *  4. `CONNECTION_SUSPENDED` — the connection the model is declared on was suspended by the
 *     platform (OD-13). The chain skips it; only the platform restores it.
 *
 * Configuration, not content: the opt-out rows are tenant-owned rows that REFERENCE SYSTEM rows,
 * never copies of them, and the context is keyed by tenant (one tenant's opt-out never changes
 * another tenant's answer).
 */
import { ConflictException } from '@nestjs/common';
import { ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { ProviderService } from '../ai-provider-connection/constants';

export const MODEL_UNAVAILABLE_REASONS = ['NOT_IN_PLAN', 'MODEL_OPTED_OUT', 'PROVIDER_OPTED_OUT', 'CONNECTION_SUSPENDED'] as const;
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
): ModelAvailability {
  const builtIn = model.tenantId === SYSTEM_TENANT_ID;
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
  return AVAILABLE;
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
}

export function emptyTenantAvailability(tenantId: string = SYSTEM_TENANT_ID): TenantAvailabilityContext {
  return {
    tenantId,
    tenantPlan: null,
    optOuts: { modelIds: new Set(), connectionIds: new Set(), providerKeys: new Set() },
    connectionState: { suspendedConnectionIds: new Set() },
  };
}

export function availabilityIn(context: TenantAvailabilityContext, model: AvailabilityModel): ModelAvailability {
  return isModelAvailableToTenant(model, context.tenantPlan, context.optOuts, context.connectionState);
}

/**
 * The resolver's refusal of a SELECTED model the tenant may not use while the agent's autoSwitch is
 * off. Mirrors `ProviderVetoedException` (409, fail closed, never another tier).
 */
export class ModelUnavailableException extends ConflictException {
  readonly reason: ModelUnavailableReason;

  constructor(reason: ModelUnavailableReason, modelSlug: string, tenantId: string) {
    const code = reason === 'NOT_IN_PLAN' ? 'MODEL_NOT_IN_PLAN' : reason === 'CONNECTION_SUSPENDED' ? 'CONNECTION_SUSPENDED' : 'MODEL_VETOED';
    const why =
      reason === 'NOT_IN_PLAN'
        ? "is not in this tenant's plan"
        : reason === 'MODEL_OPTED_OUT'
          ? 'is switched off for this tenant'
          : reason === 'PROVIDER_OPTED_OUT'
            ? 'is served by a provider switched off for this tenant'
            : 'is declared on a connection the platform suspended';
    super({
      code,
      reason,
      message:
        `Model '${modelSlug}' ${why} (tenant '${tenantId}'), and the agent's autoSwitch is off, so no other model serves it. ` +
        'Bind another model, or turn autoSwitch on.',
    });
    this.reason = reason;
  }
}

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
}
interface ModelRow {
  id: string;
  slug: string;
  tenantId: string;
  limitedToPlans?: readonly string[] | null;
}

export interface ModelAvailabilityReaderDeps {
  tenants: { findById(id: string): Promise<{ plan?: string | null }> };
  optOuts: FindAll<OptOutRow>;
  connections: FindAll<ConnectionRow>;
  models: FindAll<ModelRow>;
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

    const [tenant, optOutRows, suspended] = await Promise.all([
      this.deps.tenants.findById(tenantId),
      this.deps.optOuts.findAll({ filters: { tenantId, optedOut: true } }),
      this.deps.connections.findAll({ filters: { tenantId, resourceStatus: ResourceStatusType.SUSPENDED } }),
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

/** A model as an inference tier holds it: an entity (task default) or a resolved agent model. */
export interface GateModel {
  id?: string | null;
  slug: string;
  tenantId: string;
  provider: string | null;
  sourceConnectionId?: string | null;
  limitedToPlans?: readonly string[] | null;
}

/**
 * The per-tenant gate one resolution holds: the context is loaded ONCE, the built-in rows behind
 * the candidates' slugs are read in batches (`prefetch`), and `check` is then a lookup.
 */
export class TenantModelGate {
  private readonly builtIns = new Map<string, ModelRow | null>();

  constructor(
    readonly context: TenantAvailabilityContext,
    private readonly reader: Pick<ModelAvailabilityReader, 'builtInsBySlug'>,
  ) {}

  /** One query for every built-in candidate this gate has not seen yet. */
  async prefetch(models: readonly GateModel[]): Promise<void> {
    const missing = models.filter((m) => this.needsLookup(m) && !this.builtIns.has(m.slug)).map((m) => m.slug);
    if (missing.length === 0) return;
    const found = await this.reader.builtInsBySlug(missing);
    for (const slug of missing) this.builtIns.set(slug, found.get(slug) ?? null);
  }

  async check(model: GateModel, service: ProviderService | null): Promise<ModelAvailability> {
    await this.prefetch([model]);
    const row = this.needsLookup(model) ? this.builtIns.get(model.slug) : null;
    return availabilityIn(this.context, {
      id: model.id ?? row?.id ?? null,
      tenantId: model.tenantId,
      provider: model.provider,
      service,
      sourceConnectionId: model.sourceConnectionId ?? null,
      limitedToPlans: model.limitedToPlans ?? row?.limitedToPlans ?? [],
    });
  }

  /** Only a built-in model can be plan-limited or switched off, and only a projection lacks id/plans. */
  private needsLookup(model: GateModel): boolean {
    return model.tenantId === SYSTEM_TENANT_ID && (!model.id || model.limitedToPlans === undefined);
  }
}
