/**
 * TASK-1188 C-4 — the month-to-date spend read behind provider caps: daily rollups for the days before
 * today + today's ledger (never today's rollup too), connection caps from the ledger, and only
 * platform-funded rows (no BYOK deployment — which also drops the BYO overhead — and INTERNAL basis).
 */
import { describe, expect, it, vi } from 'vitest';
import { AiCapability } from '../../../enums';
import { ProviderSpendReadRepository, providerSpendParts } from '../ProviderSpendReadRepository';

const base = {
  tenantId: 't-1',
  monthStart: new Date('2026-11-01T00:00:00Z'),
  dayStart: new Date('2026-11-23T00:00:00Z'),
  until: new Date('2026-11-23T10:00:00Z'),
};

describe('TASK-1188 C-4 providerSpendParts', () => {
  it('provider caps: the rollups before today, then today from the ledger; every part excludes BYOK', () => {
    const parts = providerSpendParts({ ...base, providers: [{ capability: AiCapability.LLM, provider: 'azure' }], connectionIds: [] });
    expect(parts).toHaveLength(2);
    const [rollup, today] = parts.map((p) => p.sql);
    expect(rollup).toContain('"core"."AiUsageRollupDaily"');
    expect(rollup).toContain('"bucketStart" < ?');
    expect(rollup).toContain(`"deployment" <> CAST('BYOK'`);
    expect(today).toContain('"core"."AiUsageEvent"');
    expect(today).toContain(`"deployment" <> CAST('BYOK'`);
    expect(today).toContain(`"costBasis" = CAST('INTERNAL'`);
    // Bound, never interpolated.
    expect(parts[0].values).toEqual(expect.arrayContaining(['t-1', 'LLM', 'azure', base.monthStart, base.dayStart]));
    expect(parts[1].values).toEqual(expect.arrayContaining(['t-1', base.dayStart, base.until]));
  });

  it('connection caps: today and the month before today from the ledger, by connection id', () => {
    const parts = providerSpendParts({ ...base, providers: [], connectionIds: ['conn-1'] });
    expect(parts).toHaveLength(2);
    expect(parts.every((p) => p.sql.includes('"core"."AiUsageEvent"') && p.sql.includes('"connectionId" IN'))).toBe(true);
    expect(parts.every((p) => p.sql.includes(`"costBasis" = CAST('INTERNAL'`))).toBe(true);
    expect(parts[1].values).toEqual(expect.arrayContaining(['conn-1', base.monthStart, base.dayStart]));
  });

  it('no caps: no query at all', async () => {
    const queryRaw = vi.fn();
    const repo = new ProviderSpendReadRepository({ getDatabaseService: () => ({ $queryRaw: queryRaw }) } as never);
    await expect(repo.monthToDate({ ...base, providers: [], connectionIds: [] })).resolves.toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('maps rows, keeping the quantity as text', async () => {
    const queryRaw = vi.fn(async () => [
      {
        source: 'today',
        capability: 'LLM',
        provider: 'azure',
        connectionId: null,
        operation: 'text.generate',
        unit: 'INPUT_TOKEN',
        quantity: '12.5',
      },
    ]);
    const repo = new ProviderSpendReadRepository({ getDatabaseService: () => ({ $queryRaw: queryRaw }) } as never);
    const rows = await repo.monthToDate({ ...base, providers: [{ capability: AiCapability.LLM, provider: 'azure' }], connectionIds: [] });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([
      {
        source: 'today',
        capability: 'LLM',
        provider: 'azure',
        connectionId: null,
        operation: 'text.generate',
        unit: 'INPUT_TOKEN',
        quantity: '12.5',
      },
    ]);
  });
});
