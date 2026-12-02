/**
 * TASK-1188 H1 / H5 / OD-19 — the price rows the Phase 3 metering needs, as static assertions over
 * the EXPORTED seed rows (no live DB), like `task-959-compute-network-storage-price-rows.test.ts`.
 *
 * Two things are pinned:
 *
 *  1. OVERHEAD SELL rows. A call a tenant funds (BYOK) still spends platform CPU and network; the
 *     owner decided (OD-19) those are invoiced as an OVERHEAD line. The invoice engine prices that
 *     line per (capability, unit) on the SELL plane with a provider-agnostic lookup, so each
 *     capability a tenant can fund (LLM, STT, TTS) needs one provider-wildcard row per overhead unit.
 *     They are PLACEHOLDERS under their own book version (the platform admin sets the real rate),
 *     and a byte can only be priced at 0 in integer micros (1µ/byte would be $1/MB).
 *  2. Internal-engine network on NLP (H1: internal self-hosted calls carry network per call). NLP's
 *     EGRESS/INGRESS rows drained UNRATED because no COST row existed for the capability.
 */
import { describe, expect, it } from 'vitest';

import { AiCapability, AiPriceBookPlane, AiUsageUnit } from '../../../../generated/core-prisma-client/client.js';
import { PRICE_BOOK_SEED_ROWS } from '../20-ai-price-book';

const OVERHEAD_UNITS = [AiUsageUnit.CPU_SECOND, AiUsageUnit.EGRESS_BYTE, AiUsageUnit.INGRESS_BYTE] as const;
const BYO_CAPABILITIES = [AiCapability.LLM, AiCapability.STT, AiCapability.TTS] as const;

const sell = PRICE_BOOK_SEED_ROWS.filter((row) => row.plane === AiPriceBookPlane.SELL);
const cost = PRICE_BOOK_SEED_ROWS.filter((row) => row.plane === AiPriceBookPlane.COST);

describe('OVERHEAD SELL rows (H5, OD-19)', () => {
  for (const capability of BYO_CAPABILITIES) {
    it.each(OVERHEAD_UNITS)(`prices %s under ${capability} with one provider-wildcard, tier-agnostic row`, (unit) => {
      const rows = sell.filter((row) => row.capability === capability && row.unit === unit);
      expect(rows, `no SELL ${unit} row for ${capability} — its BYO overhead would stay notional`).toHaveLength(1);
      expect(rows[0]!.provider ?? null).toBeNull();
      expect(rows[0]!.planTier ?? null).toBeNull();
    });
  }

  it('prices CPU at the book’s 5× markup over the COST placeholder, and bytes at 0 (the integer-micro floor)', () => {
    for (const capability of BYO_CAPABILITIES) {
      const costCpu = cost.find((row) => row.capability === capability && row.unit === AiUsageUnit.CPU_SECOND && (row.provider ?? null) === null)!;
      const sellCpu = sell.find((row) => row.capability === capability && row.unit === AiUsageUnit.CPU_SECOND)!;
      expect(sellCpu.unitPriceMicros).toBe(costCpu.unitPriceMicros * 5n);
      for (const unit of [AiUsageUnit.EGRESS_BYTE, AiUsageUnit.INGRESS_BYTE]) {
        expect(sell.find((row) => row.capability === capability && row.unit === unit)!.unitPriceMicros).toBe(0n);
      }
    }
  });

  it('files every overhead row under its own PLACEHOLDER book version, with its arithmetic in the note', () => {
    const rows = sell.filter((row) => (OVERHEAD_UNITS as readonly AiUsageUnit[]).includes(row.unit as AiUsageUnit));
    expect(rows.length).toBe(BYO_CAPABILITIES.length * OVERHEAD_UNITS.length);
    for (const row of rows) {
      expect(row.bookVersion, row.id).toMatch(/placeholder/);
      expect(row.note, row.id).toMatch(/PLACEHOLDER/);
    }
  });

  it('still sells no GPU second and no storage GB-day', () => {
    expect(sell.filter((row) => row.unit === AiUsageUnit.GPU_SECOND || row.unit === AiUsageUnit.STORAGE_GB_DAY)).toEqual([]);
  });
});

describe('NLP network on the COST plane (H1)', () => {
  it.each([AiUsageUnit.EGRESS_BYTE, AiUsageUnit.INGRESS_BYTE])('rates %s under NLP at 0, so internal-engine bytes never drain unrated', (unit) => {
    const rows = cost.filter((row) => row.capability === AiCapability.NLP && row.unit === unit);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.unitPriceMicros).toBe(0n);
  });
});
