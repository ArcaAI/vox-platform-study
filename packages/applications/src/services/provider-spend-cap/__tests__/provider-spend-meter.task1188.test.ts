/**
 * TASK-1188 C-4 / H2 / C3 — `ProviderSpendMeter`: the month-to-date PLATFORM-FUNDED spend of a tenant
 * against each of its caps (SELL side), and the gate's `SpendCapState`.
 *
 *  - spend = this month's daily rollups (days before today) + today's ledger, priced at the SELL rate;
 *    a connection cap reads its own connection's ledger rows only;
 *  - only billable units count (no GPU seconds, no guardrail/harness LLM operations, streaming STT
 *    audio seconds are not billed);
 *  - BYO spend never counts (the read excludes it; a tenant BYO default keeps legacy candidates out of
 *    the capped provider keys);
 *  - one read when the tenant has no caps; cached per tenant, briefly.
 */
import { describe, expect, it, vi } from 'vitest';
import { AiCapability, AiUsageUnit, ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ProviderSpendMeter } from '../provider-spend-meter';

const T1 = 'tenant-1';
const NOW = new Date('2026-11-23T10:00:00Z');

interface CapRow {
  id: string;
  tenantId: string;
  service: string;
  provider: string;
  connectionId: string | null;
  monthlyCapMicros: bigint;
  notifyAtPct: number[];
}

const cap = (over: Partial<CapRow> = {}): CapRow => ({
  id: 'cap-azure',
  tenantId: T1,
  service: 'llm',
  provider: 'azure',
  connectionId: null,
  monthlyCapMicros: 1_000n,
  notifyAtPct: [80, 100],
  ...over,
});

const usage = (over: Record<string, unknown>) => ({
  source: 'today',
  capability: AiCapability.LLM,
  provider: 'azure',
  connectionId: 'sys-azure',
  operation: 'text.generate',
  unit: AiUsageUnit.INPUT_TOKEN,
  quantity: '0',
  ...over,
});

const SYSTEM_ROWS = [
  { id: 'sys-azure', tenantId: SYSTEM_TENANT_ID, service: 'llm', provider: 'azure', defaultForProvider: 'azure', enabled: true, encryptedApiKey: 'k' },
  { id: 'sys-azure-eu', tenantId: SYSTEM_TENANT_ID, service: 'llm', provider: 'azure', defaultForProvider: null, enabled: true, encryptedApiKey: 'k' },
];

function make(opts: { caps?: CapRow[]; rows?: unknown[]; tenantRows?: unknown[]; prices?: Record<string, bigint | null> } = {}) {
  const caps = { findEnabledByTenant: vi.fn(async () => opts.caps ?? []) };
  const spendReads = { monthToDate: vi.fn(async () => opts.rows ?? []) };
  const connections = {
    findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) =>
      filters.tenantId === SYSTEM_TENANT_ID ? SYSTEM_ROWS : (opts.tenantRows ?? []),
    ),
  };
  const tenants = { findById: vi.fn(async () => ({ id: T1, plan: 'PRO' })) };
  // 1 micro per unit unless overridden (key: `${unit}`).
  const priceBook = {
    resolveSellPrice: vi.fn(async ({ unit }: { unit: string }) => {
      const price = opts.prices && unit in opts.prices ? opts.prices[unit] : 1n;
      return price === null ? null : { priceBookId: 'p', unitPriceMicros: price, bookVersion: 'v1', currency: 'USD' };
    }),
  };
  const meter = new ProviderSpendMeter(caps as never, spendReads as never, connections as never, tenants as never, priceBook as never);
  meter.clock = () => NOW;
  return { meter, caps, spendReads, connections, tenants, priceBook };
}

describe('TASK-1188 C-4 ProviderSpendMeter — no caps', () => {
  it('one read, nothing capped, no spend query', async () => {
    const { meter, caps, spendReads, connections } = make();
    const state = await meter.reachedFor(T1);
    expect(state.cappedConnectionIds.size).toBe(0);
    expect(state.cappedProviderKeys.size).toBe(0);
    expect(caps.findEnabledByTenant).toHaveBeenCalledTimes(1);
    expect(spendReads.monthToDate).not.toHaveBeenCalled();
    expect(connections.findAll).not.toHaveBeenCalled();
  });
});

describe('TASK-1188 C-4 ProviderSpendMeter — provider-wide cap', () => {
  it('reads the month before today from the rollups and today from the ledger, for the capped (capability, provider)', async () => {
    const { meter, spendReads } = make({ caps: [cap()] });
    await meter.reachedFor(T1);
    expect(spendReads.monthToDate).toHaveBeenCalledTimes(1);
    expect(spendReads.monthToDate).toHaveBeenCalledWith({
      tenantId: T1,
      monthStart: new Date('2026-11-01T00:00:00Z'),
      dayStart: new Date('2026-11-23T00:00:00Z'),
      until: NOW,
      providers: [{ capability: AiCapability.LLM, provider: 'azure' }],
      connectionIds: [],
    });
  });

  it('at 100 %: every SYSTEM connection of the provider and the legacy provider key are capped', async () => {
    const { meter } = make({
      caps: [cap()],
      rows: [
        usage({ source: 'rollup', connectionId: null, quantity: '600' }),
        usage({ source: 'today', quantity: '400', unit: AiUsageUnit.OUTPUT_TOKEN }),
      ],
    });
    const snapshot = await meter.snapshot(T1);
    expect(snapshot.caps[0]).toMatchObject({ spentMicros: 1_000n, pct: 100, reached: true });
    expect([...snapshot.state.cappedConnectionIds].sort()).toEqual(['sys-azure', 'sys-azure-eu']);
    expect([...snapshot.state.cappedProviderKeys]).toEqual(['llm|azure']);
  });

  it('below the cap: nothing is capped, and the percent is reported', async () => {
    const { meter } = make({ caps: [cap()], rows: [usage({ quantity: '850' })] });
    const snapshot = await meter.snapshot(T1);
    expect(snapshot.caps[0]).toMatchObject({ spentMicros: 850n, pct: 85, reached: false });
    expect(snapshot.state.cappedConnectionIds.size).toBe(0);
  });

  it('prices at the SELL rate of (capability, provider, unit) for the tenant plan', async () => {
    const { meter, priceBook } = make({ caps: [cap()], rows: [usage({ quantity: '10' })], prices: { INPUT_TOKEN: 30n } });
    const snapshot = await meter.snapshot(T1);
    expect(snapshot.caps[0].spentMicros).toBe(300n);
    expect(priceBook.resolveSellPrice).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: T1, capability: AiCapability.LLM, provider: 'azure', unit: AiUsageUnit.INPUT_TOKEN, planTier: 'PRO', occurredAt: NOW }),
    );
  });

  it('only billable units count: no GPU seconds, no guardrail/harness LLM operations; an unpriced unit counts 0', async () => {
    const { meter } = make({
      caps: [cap()],
      rows: [
        usage({ unit: AiUsageUnit.GPU_SECOND, quantity: '5000' }),
        usage({ operation: 'guardrail.validate', quantity: '5000' }),
        usage({ operation: 'harness.step', quantity: '5000' }),
        usage({ unit: AiUsageUnit.REASONING_TOKEN, quantity: '7' }),
        usage({ unit: AiUsageUnit.CACHE_READ_TOKEN, quantity: '5000' }),
      ],
      prices: { CACHE_READ_TOKEN: null },
    });
    expect((await meter.snapshot(T1)).caps[0].spentMicros).toBe(7n);
  });

  it('STT: streaming audio seconds are not billed (session seconds are); batch audio seconds are', async () => {
    const stt = cap({ id: 'cap-stt', service: 'stt', provider: 'azure-speech' });
    const row = (over: Record<string, unknown>) => usage({ capability: AiCapability.STT, provider: 'azure-speech', connectionId: null, ...over });
    const { meter } = make({
      caps: [stt],
      rows: [
        row({ unit: AiUsageUnit.AUDIO_SECOND, operation: 'transcribe.stream', quantity: '100' }),
        row({ unit: AiUsageUnit.SESSION_SECOND, operation: 'transcribe.stream', quantity: '20' }),
        row({ unit: AiUsageUnit.AUDIO_SECOND, operation: 'transcribe.batch', quantity: '3' }),
      ],
    });
    expect((await meter.snapshot(T1)).caps[0].spentMicros).toBe(23n);
  });

  it("a tenant holding its own keyed DEFAULT row for the provider keeps legacy candidates out (they are tenant-funded)", async () => {
    const { meter } = make({
      caps: [cap()],
      rows: [usage({ quantity: '2000' })],
      tenantRows: [
        { id: 'own-azure', tenantId: T1, service: 'llm', provider: 'azure', defaultForProvider: 'azure', enabled: true, encryptedApiKey: 'k', resourceStatus: ResourceStatusType.ENABLED },
      ],
    });
    const state = await meter.reachedFor(T1);
    expect(state.cappedProviderKeys.size).toBe(0);
    expect([...state.cappedConnectionIds].sort()).toEqual(['sys-azure', 'sys-azure-eu']);
    expect(state.cappedConnectionIds.has('own-azure')).toBe(false);
  });

  it('a keyless or disabled tenant default does not fund the provider: legacy candidates stay capped', async () => {
    const { meter } = make({
      caps: [cap()],
      rows: [usage({ quantity: '2000' })],
      tenantRows: [{ id: 'own-azure', tenantId: T1, service: 'llm', provider: 'azure', defaultForProvider: 'azure', enabled: true, encryptedApiKey: null }],
    });
    expect([...(await meter.reachedFor(T1)).cappedProviderKeys]).toEqual(['llm|azure']);
  });
});

describe('TASK-1188 C-4 ProviderSpendMeter — connection cap', () => {
  it("counts only that connection's rows (today + the month before today) and caps only that connection", async () => {
    const { meter, spendReads } = make({
      caps: [cap({ id: 'cap-eu', connectionId: 'sys-azure-eu' })],
      rows: [
        usage({ source: 'month-connection', connectionId: 'sys-azure-eu', quantity: '700' }),
        usage({ source: 'today', connectionId: 'sys-azure-eu', quantity: '300' }),
        usage({ source: 'today', connectionId: 'sys-azure', quantity: '9000' }),
      ],
    });
    const snapshot = await meter.snapshot(T1);
    expect(snapshot.caps[0]).toMatchObject({ spentMicros: 1_000n, reached: true });
    expect([...snapshot.state.cappedConnectionIds]).toEqual(['sys-azure-eu']);
    // Not the default row, so legacy (connection-less) candidates are not capped by it.
    expect(snapshot.state.cappedProviderKeys.size).toBe(0);
    expect(spendReads.monthToDate).toHaveBeenCalledWith(expect.objectContaining({ providers: [], connectionIds: ['sys-azure-eu'] }));
  });

  it('a reached cap on the SYSTEM default row also caps the legacy provider key', async () => {
    const { meter } = make({ caps: [cap({ id: 'cap-def', connectionId: 'sys-azure' })], rows: [usage({ connectionId: 'sys-azure', quantity: '1000' })] });
    expect([...(await meter.reachedFor(T1)).cappedProviderKeys]).toEqual(['llm|azure']);
  });
});

describe('TASK-1188 C-4 ProviderSpendMeter — cache', () => {
  it('per tenant, briefly: a second read inside the window reads nothing; invalidate or expiry reads again', async () => {
    const { meter, caps } = make({ caps: [cap()] });
    await meter.reachedFor(T1);
    await meter.reachedFor(T1);
    expect(caps.findEnabledByTenant).toHaveBeenCalledTimes(1);
    meter.invalidate(T1);
    await meter.reachedFor(T1);
    expect(caps.findEnabledByTenant).toHaveBeenCalledTimes(2);
    meter.clock = () => new Date(NOW.getTime() + 60_000);
    await meter.reachedFor(T1);
    expect(caps.findEnabledByTenant).toHaveBeenCalledTimes(3);
  });

  it('a fresh snapshot bypasses the cache (the notice check after a drain)', async () => {
    const { meter, caps } = make({ caps: [cap()] });
    await meter.reachedFor(T1);
    await meter.snapshot(T1, { fresh: true });
    expect(caps.findEnabledByTenant).toHaveBeenCalledTimes(2);
  });

  it('another tenant is never served from this tenant’s entry', async () => {
    const { meter, caps } = make({ caps: [cap()] });
    await meter.reachedFor(T1);
    await meter.reachedFor('tenant-2');
    expect(caps.findEnabledByTenant).toHaveBeenCalledTimes(2);
  });

  it('a failed load is not cached', async () => {
    const { meter, caps } = make({ caps: [cap()] });
    caps.findEnabledByTenant.mockRejectedValueOnce(new Error('db down'));
    await expect(meter.reachedFor(T1)).rejects.toThrow('db down');
    await expect(meter.reachedFor(T1)).resolves.toBeDefined();
  });
});
