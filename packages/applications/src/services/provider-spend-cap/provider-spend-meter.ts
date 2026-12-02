/**
 * TASK-1188 C-4 (P3-OD-3, H2 / C3) — a tenant's month-to-date PLATFORM-FUNDED spend against each of
 * its provider spend caps, and the eligibility gate's `SpendCapState`.
 *
 * Spend (SELL side, micros of the tenant's card currency) =
 *   Σ billable quantity × SELL unit rate, over
 *   - this month's daily rollups for the days before today (provider-wide caps), and
 *   - today's raw ledger (`ProviderSpendReadRepository`), and
 *   - for a connection cap, that connection's ledger rows for the whole month (the rollup tuple
 *     carries no connection).
 * Only platform-funded rows are read (no BYOK deployment, INTERNAL basis): BYO vendor spend and the
 * BYO platform OVERHEAD line never count. Only billable units count, with the invoice engine's own
 * exclusions (`billable-usage.ts`). The rate is the one in force NOW for (capability, provider, unit)
 * at the tenant's plan: a mid-month price change re-prices the month, which a cap tolerates.
 *
 * It is a measure of GROSS platform-funded spend before the plan's pooled allowance: the allowance is
 * pooled across providers, so no share of it belongs to one provider's cap.
 *
 * Funding of a capped target (what the gate needs):
 *   - a SYSTEM connection is platform-funded by definition: a reached connection cap caps that id, a
 *     reached provider-wide cap caps every SYSTEM connection of `(service, provider)`;
 *   - a LEGACY (connection-less) candidate resolves through the cascade: the tenant's enabled, keyed
 *     DEFAULT row of the provider wins (tenant-funded, never capped), otherwise the SYSTEM default row
 *     (platform-funded). So its `(service, provider)` key is capped only when the tenant holds no such
 *     row and the reached cap covers the SYSTEM default row.
 *
 * Reads: ONE when the tenant has no ENABLED cap (the common case); otherwise four more, in parallel
 * (spend, plan, SYSTEM connections, the tenant's default rows) plus one SELL lookup per distinct
 * (capability, provider, unit), also in parallel. The result is cached per tenant for
 * `SPEND_CAP_CACHE_TTL_MS`, so the gate stays one batched read per request. Never a cross-tenant cache
 * entry: the key is the tenant id.
 */
import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  AiCapability,
  AiProviderConnectionRepository,
  AiUsageUnit,
  ProviderSpendCapEntity,
  ProviderSpendCapRepository,
  ProviderSpendReadRepository,
  ResourceStatusType,
  SYSTEM_TENANT_ID,
  TenantRepository,
  type ProviderSpendRow,
  type TenantPlan,
} from '@arcaai/domains';
import { availabilityProviderKey, emptySpendCapState, type SpendCapPort, type SpendCapState } from '../ai-model/model-availability';
import { BILLABLE_UNITS, NON_BILLABLE_LLM_OPERATIONS, STT_BATCH_OPERATION } from '../billing/billable-usage';
import { IPriceBookService } from '../priceBook/IPriceBookService';
import { computeCostMicros } from '../priceBook/price-book.resolution';
import { SPEND_CAP_CACHE_TTL_MS, capabilityOfCapService } from './provider-spend-cap.constants';

/** One cap with its month-to-date spend. */
export interface CapSpend {
  cap: ProviderSpendCapEntity;
  spentMicros: bigint;
  /** Whole percent of the cap spent (floor), uncapped above 100. */
  pct: number;
  reached: boolean;
}

export interface TenantSpendSnapshot {
  tenantId: string;
  /** `YYYY-MM` (UTC). */
  period: string;
  caps: CapSpend[];
  state: SpendCapState;
}

interface ConnectionRow {
  id: string;
  tenantId: string;
  service?: string;
  provider?: string;
  defaultForProvider?: string | null;
  enabled?: boolean;
  encryptedApiKey?: string | null;
  resourceStatus?: string;
}

/** `YYYY-MM` of an instant, UTC. */
export function spendPeriodOf(at: Date): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Whether a ledger quantity is billable — the invoice engine's rules (`billing.service.ts`), restated per row. */
function isBillable(row: Pick<ProviderSpendRow, 'capability' | 'unit' | 'operation'>): boolean {
  if (!(BILLABLE_UNITS[row.capability] ?? []).includes(row.unit)) return false;
  if (row.capability === AiCapability.LLM && NON_BILLABLE_LLM_OPERATIONS.includes(row.operation)) return false;
  // OQ1: streaming STT bills session seconds; audio seconds are billable only from batch.
  if (row.capability === AiCapability.STT && row.unit === AiUsageUnit.AUDIO_SECOND && row.operation !== STT_BATCH_OPERATION) return false;
  return true;
}

@Injectable()
export class ProviderSpendMeter implements SpendCapPort {
  /** Injected for tests. */
  clock: () => Date = () => new Date();
  private readonly cache = new Map<string, { at: number; snapshot: Promise<TenantSpendSnapshot> }>();

  constructor(
    private readonly caps: ProviderSpendCapRepository,
    private readonly spendReads: ProviderSpendReadRepository,
    private readonly connections: AiProviderConnectionRepository,
    private readonly tenants: TenantRepository,
    @Inject(IPriceBookService) private readonly priceBook: IPriceBookService,
  ) {}

  /** The gate's view (`SpendCapPort`). Read in the caller's tenant scope. */
  async reachedFor(tenantId: string): Promise<SpendCapState> {
    if (!tenantId || tenantId === SYSTEM_TENANT_ID) return emptySpendCapState();
    return (await this.snapshot(tenantId)).state;
  }

  /**
   * Caps, spend and state for one tenant. Cached per tenant; `fresh` bypasses (and refreshes) the cache
   * — the notice check runs right after a drain, when the cached spend is known to be stale.
   */
  async snapshot(tenantId: string, options: { fresh?: boolean } = {}): Promise<TenantSpendSnapshot> {
    const now = this.clock();
    const cached = this.cache.get(tenantId);
    if (!options.fresh && cached && now.getTime() - cached.at < SPEND_CAP_CACHE_TTL_MS) return cached.snapshot;

    const snapshot = this.compute(tenantId, now);
    this.cache.set(tenantId, { at: now.getTime(), snapshot });
    snapshot.catch(() => {
      if (this.cache.get(tenantId)?.snapshot === snapshot) this.cache.delete(tenantId);
    });
    return snapshot;
  }

  /** Drop a tenant's entry (a cap was written on this replica). Other replicas age out within the TTL. */
  invalidate(tenantId: string): void {
    this.cache.delete(tenantId);
  }

  private async compute(tenantId: string, now: Date): Promise<TenantSpendSnapshot> {
    const period = spendPeriodOf(now);
    const caps = (await this.caps.findEnabledByTenant(tenantId)).filter((cap) => capabilityOfCapService(cap.service) !== null);
    if (caps.length === 0) return { tenantId, period, caps: [], state: emptySpendCapState() };

    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const providerCaps = caps.filter((cap) => !cap.connectionId);
    const connectionCaps = caps.filter((cap) => !!cap.connectionId);
    const providers = uniqueBy(
      providerCaps.map((cap) => ({ capability: capabilityOfCapService(cap.service)!, provider: cap.provider })),
      (key) => `${key.capability}|${key.provider}`,
    );
    const services = [...new Set(caps.map((cap) => cap.service))];
    const providerIds = [...new Set(caps.map((cap) => cap.provider))];

    const [rows, tenant, systemRows, tenantRows] = await Promise.all([
      this.spendReads.monthToDate({
        tenantId,
        monthStart,
        dayStart,
        until: now,
        providers,
        connectionIds: [...new Set(connectionCaps.map((cap) => cap.connectionId!))],
      }),
      this.tenants.findById(tenantId),
      // SYSTEM rows reach any tenant scope through the shared-read widening.
      this.connections.findAll({
        filters: { tenantId: SYSTEM_TENANT_ID, service: { in: services }, provider: { in: providerIds } },
      } as never) as Promise<unknown[]>,
      this.connections.findAll({ filters: { tenantId, service: { in: services }, defaultForProvider: { in: providerIds } } } as never) as Promise<
        unknown[]
      >,
    ]);

    const billable = rows.filter(isBillable);
    const plan = ((tenant as { plan?: TenantPlan | null } | null)?.plan ?? null) as TenantPlan | null;
    const rate = await this.sellRates(tenantId, plan, now, billable);

    const capSpends: CapSpend[] = caps.map((cap) => {
      const capability = capabilityOfCapService(cap.service)!;
      const mine = cap.connectionId
        ? billable.filter((row) => row.connectionId === cap.connectionId && (row.source === 'today' || row.source === 'month-connection'))
        : billable.filter(
            (row) => row.capability === capability && row.provider === cap.provider && (row.source === 'rollup' || row.source === 'today'),
          );
      const spentMicros = priced(mine, rate);
      const pct = Number((spentMicros * 100n) / cap.monthlyCapMicros);
      return { cap, spentMicros, pct, reached: spentMicros >= cap.monthlyCapMicros };
    });

    return { tenantId, period, caps: capSpends, state: stateOf(tenantId, capSpends, systemRows as ConnectionRow[], tenantRows as ConnectionRow[]) };
  }

  /** One SELL lookup per distinct (capability, provider, unit), in parallel. Unpriced ⇒ counts 0. */
  private async sellRates(tenantId: string, planTier: TenantPlan | null, at: Date, rows: readonly ProviderSpendRow[]): Promise<Map<string, bigint>> {
    const keys = uniqueBy(rows, rateKey);
    const rates = new Map<string, bigint>();
    await Promise.all(
      keys.map(async (row) => {
        const price = await this.priceBook.resolveSellPrice({
          tenantId,
          capability: row.capability,
          unit: row.unit,
          occurredAt: at,
          provider: row.provider,
          model: null,
          contextBand: null,
          planTier,
        });
        if (price) rates.set(rateKey(row), price.unitPriceMicros);
      }),
    );
    return rates;
  }
}

function rateKey(row: Pick<ProviderSpendRow, 'capability' | 'provider' | 'unit'>): string {
  return `${row.capability}|${row.provider}|${row.unit}`;
}

/** Quantities summed per rate key first, then priced once (one rounding per key). */
function priced(rows: readonly ProviderSpendRow[], rates: ReadonlyMap<string, bigint>): bigint {
  const quantities = new Map<string, Decimal>();
  for (const row of rows) quantities.set(rateKey(row), (quantities.get(rateKey(row)) ?? new Decimal(0)).plus(new Decimal(row.quantity)));
  let total = 0n;
  for (const [key, quantity] of quantities) {
    const rate = rates.get(key);
    if (rate !== undefined) total += computeCostMicros(quantity, rate);
  }
  return total;
}

function stateOf(
  tenantId: string,
  capSpends: readonly CapSpend[],
  systemRows: readonly ConnectionRow[],
  tenantRows: readonly ConnectionRow[],
): SpendCapState {
  const cappedConnectionIds = new Set<string>();
  const cappedProviderKeys = new Set<string>();
  const system = systemRows.filter((row) => row.tenantId === SYSTEM_TENANT_ID);
  const tenantFunds = (service: string, provider: string): boolean =>
    tenantRows.some(
      (row) =>
        row.tenantId === tenantId &&
        row.service === service &&
        row.provider === provider &&
        row.defaultForProvider === provider &&
        row.enabled === true &&
        !!row.encryptedApiKey &&
        (row.resourceStatus ?? ResourceStatusType.ENABLED) === ResourceStatusType.ENABLED,
    );

  for (const { cap, reached } of capSpends) {
    if (!reached) continue;
    const ofProvider = system.filter((row) => row.service === cap.service && row.provider === cap.provider);
    const targets = cap.connectionId ? ofProvider.filter((row) => row.id === cap.connectionId) : ofProvider;
    // A connection cap names a SYSTEM connection (validated on write); keep it capped even if the row
    // was not read back (e.g. retired since).
    if (cap.connectionId) cappedConnectionIds.add(cap.connectionId);
    for (const row of targets) cappedConnectionIds.add(row.id);
    const coversDefault = cap.connectionId ? targets.some((row) => row.defaultForProvider === row.provider) : true;
    if (coversDefault && !tenantFunds(cap.service, cap.provider)) cappedProviderKeys.add(availabilityProviderKey(cap.service, cap.provider));
  }
  return { cappedConnectionIds, cappedProviderKeys };
}

function uniqueBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const item of items) if (!seen.has(keyOf(item))) seen.set(keyOf(item), item);
  return [...seen.values()];
}
