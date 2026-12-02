/**
 * TASK-1188 H2 — the 80 % / 100 % notices. Runs on the usage drain (`USAGE_LEDGER_APPENDED_EVENT`), not
 * on a request: when new ledger rows land for a tenant, its spend is re-read FRESH and each cap whose
 * spend crossed a threshold notifies the tenant's admins ONCE per cap per threshold per month. The
 * guarded claim (`claimNotice`) decides who sends when drains race; the notice itself is idempotent
 * per (cap, month, threshold) through its dedupe key.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCategory, ProviderSpendCapEntityMapper, ResourceStatusType } from '@arcaai/domains';
import { ProviderSpendCapNotifier } from '../provider-spend-cap.notifier';
import { USAGE_LEDGER_APPENDED_EVENT } from '../../usageLedger/usage-ledger.constants';

const T1 = 'tenant-1';

const capEntity = (over: Record<string, unknown> = {}) =>
  ProviderSpendCapEntityMapper.getInstance().toDomainEntity({
    id: 'cap-1',
    tenantId: T1,
    service: 'llm',
    provider: 'azure',
    connectionId: null,
    monthlyCapMicros: 1000n,
    notifyAtPct: [80, 100],
    lastNotifiedPct: null,
    lastNotifiedPeriod: null,
    resourceStatus: ResourceStatusType.ENABLED,
    version: 1,
    ...over,
  } as never);

function make(spends: Array<{ cap: ReturnType<typeof capEntity>; pct: number; spentMicros?: bigint }>, opts: { claim?: boolean; admins?: string[] } = {}) {
  const meter = {
    snapshot: vi.fn(async (tenantId: string) => ({
      tenantId,
      period: '2026-11',
      caps: spends.map((s) => ({ cap: s.cap, pct: s.pct, spentMicros: s.spentMicros ?? BigInt(s.pct * 10), reached: s.pct >= 100 })),
      state: {},
    })),
  };
  const caps = { claimNotice: vi.fn(async () => opts.claim ?? true) };
  const assignments = { findAll: vi.fn(async () => (opts.admins ?? ['admin-a', 'admin-b']).map((userId) => ({ userId }))) };
  const inbox = { createSystem: vi.fn(async () => ({ id: 'n', created: true })) };
  const moduleRef = { get: vi.fn(() => inbox) };
  const store = new Map<string, unknown>();
  const cls = {
    run: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    set: vi.fn((k: string, v: unknown) => store.set(k, v)),
    get: vi.fn((k: string) => store.get(k)),
  };
  const notifier = new ProviderSpendCapNotifier(meter as never, caps as never, assignments as never, moduleRef as never, cls as never);
  (notifier as unknown as { logger: unknown }).logger = { warn: vi.fn(), debug: vi.fn(), log: vi.fn() };
  return { notifier, meter, caps, inbox, cls, store };
}

describe('TASK-1188 H2 ProviderSpendCapNotifier', () => {
  beforeEach(() => vi.clearAllMocks());

  it('listens to the drain event', () => {
    const meta = Reflect.getMetadata('EVENT_LISTENER_METADATA', ProviderSpendCapNotifier.prototype.onUsageAppended) as Array<{ event: string }>;
    expect(meta.map((m) => m.event)).toContain(USAGE_LEDGER_APPENDED_EVENT);
  });

  it("crossing 80 %: claims 80 for the month and notifies each of the tenant's admins once", async () => {
    const cap = capEntity();
    const { notifier, meter, caps, inbox, store } = make([{ cap, pct: 85 }]);
    await notifier.onUsageAppended({ tenantIds: [T1] });
    expect(meter.snapshot).toHaveBeenCalledWith(T1, { fresh: true });
    expect(caps.claimNotice).toHaveBeenCalledWith('cap-1', '2026-11', 80);
    expect(inbox.createSystem).toHaveBeenCalledTimes(2);
    expect(inbox.createSystem).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: T1,
        targetUserId: 'admin-a',
        category: NotificationCategory.PLATFORM_ALERT,
        dedupeKey: 'provider-spend-cap:cap-1:2026-11:80',
        data: expect.objectContaining({ kind: 'provider-spend-cap', capId: 'cap-1', thresholdPct: 80, spentPct: 85, service: 'llm', provider: 'azure' }),
      }),
    );
    expect(store.get('tenantId')).toBe(T1);
  });

  it('jumping past both thresholds sends one notice, for 100 %', async () => {
    const { notifier, caps, inbox } = make([{ cap: capEntity(), pct: 130 }]);
    await notifier.onUsageAppended({ tenantIds: [T1] });
    expect(caps.claimNotice).toHaveBeenCalledTimes(1);
    expect(caps.claimNotice).toHaveBeenCalledWith('cap-1', '2026-11', 100);
    expect(inbox.createSystem.mock.calls.every(([input]) => (input as { dedupeKey: string }).dedupeKey.endsWith(':100'))).toBe(true);
  });

  it('already notified at this threshold this month: no claim, no notice', async () => {
    const { notifier, caps, inbox } = make([{ cap: capEntity({ lastNotifiedPct: 80, lastNotifiedPeriod: '2026-11' }), pct: 95 }]);
    await notifier.onUsageAppended({ tenantIds: [T1] });
    expect(caps.claimNotice).not.toHaveBeenCalled();
    expect(inbox.createSystem).not.toHaveBeenCalled();
  });

  it('notified at 80 last month: 80 notifies again this month', async () => {
    const { notifier, caps } = make([{ cap: capEntity({ lastNotifiedPct: 100, lastNotifiedPeriod: '2026-10' }), pct: 81 }]);
    await notifier.onUsageAppended({ tenantIds: [T1] });
    expect(caps.claimNotice).toHaveBeenCalledWith('cap-1', '2026-11', 80);
  });

  it('a lost claim (another drain won the race) sends nothing', async () => {
    const { notifier, inbox } = make([{ cap: capEntity(), pct: 100 }], { claim: false });
    await notifier.onUsageAppended({ tenantIds: [T1] });
    expect(inbox.createSystem).not.toHaveBeenCalled();
  });

  it('below every threshold: nothing', async () => {
    const { notifier, caps } = make([{ cap: capEntity(), pct: 79 }]);
    await notifier.onUsageAppended({ tenantIds: [T1] });
    expect(caps.claimNotice).not.toHaveBeenCalled();
  });

  it('best effort: a failing tenant is logged and never thrown into the drain; the next tenant still runs', async () => {
    const { notifier, meter, caps } = make([{ cap: capEntity(), pct: 100 }]);
    meter.snapshot.mockRejectedValueOnce(new Error('db down'));
    await expect(notifier.onUsageAppended({ tenantIds: ['broken', T1] })).resolves.toBeUndefined();
    expect(caps.claimNotice).toHaveBeenCalledTimes(1);
  });
});
