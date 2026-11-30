import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { AiCapability, AiDeploymentKind, AiUsageUnit, BillingLineKind } from '@arcaai/domains';

import { BILLABLE_UNITS } from '../billable-usage';
import {
  CurrencyMismatchError,
  OVERHEAD_UNITS,
  OverheadRateResolver,
  OverheadUsage,
  ResolvedSellRate,
  computeInvoiceTotals,
  computeOverheadLines,
} from '../invoice-math';

/**
 * TASK-1188 H5 / OD-19 — the BYO platform-overhead line, golden style.
 *
 * A call a tenant funds (deployment BYOK: its own cloud key or its own self-hosted endpoint) still
 * spends PLATFORM resources: the gateway/guardrail CPU that made and screened the call, and the bytes
 * that crossed the platform's network. The owner decided (OD-19) those are invoiced as a separate
 * OVERHEAD line — never as provider spend, never against an allowance — and shown as notional while
 * the SELL card holds no rate for the unit. Every number is derived by hand next to it.
 */

const day = (d: number): Date => new Date(Date.UTC(2026, 7, d));

function rate(unitPriceMicros: bigint, priceBookId = 'oh-1', currency = 'USD'): ResolvedSellRate {
  return { priceBookId, unitPriceMicros, bookVersion: 'overhead-book', currency };
}

function row(d: number, capability: AiCapability, unit: AiUsageUnit, quantity: Decimal.Value, deployment = AiDeploymentKind.BYOK): OverheadUsage {
  return { day: day(d), capability, unit, deployment, quantity: new Decimal(quantity) };
}

const flat =
  (rates: Partial<Record<AiUsageUnit, bigint>>): OverheadRateResolver =>
  (_capability, unit) =>
    rates[unit] === undefined ? null : rate(rates[unit]!, `oh-${unit}`);

describe('computeOverheadLines (H5, OD-19)', () => {
  it('bills a BYO call’s platform CPU and bytes as OVERHEAD lines, one per (capability, unit, rate row)', () => {
    // CPU: 12.5 s + 7.5 s = 20 s × 50µ = 1,000µ. Egress 4,096 B × 0µ = 0µ (a rate of zero is a rate).
    const result = computeOverheadLines(
      [
        row(3, AiCapability.LLM, AiUsageUnit.CPU_SECOND, '12.5'),
        row(9, AiCapability.LLM, AiUsageUnit.CPU_SECOND, '7.5'),
        row(9, AiCapability.LLM, AiUsageUnit.EGRESS_BYTE, 4096),
      ],
      flat({ [AiUsageUnit.CPU_SECOND]: 50n, [AiUsageUnit.EGRESS_BYTE]: 0n }),
    );

    expect(
      result.lines.map((line) => [line.kind, line.capability, line.unit, line.quantity?.toString(), line.unitPriceMicros, line.amountMicros]),
    ).toEqual([
      [BillingLineKind.OVERHEAD, AiCapability.LLM, AiUsageUnit.CPU_SECOND, '20', 50n, 1000n],
      [BillingLineKind.OVERHEAD, AiCapability.LLM, AiUsageUnit.EGRESS_BYTE, '4096', 0n, 0n],
    ]);
    // No allowance is involved: overhead is not usage the plan bundles.
    expect(result.lines.every((line) => line.includedAllowance === null && line.overageQuantity === null)).toBe(true);
    expect(result.notional).toEqual([]);
  });

  it('ignores platform-funded rows — SELF_HOSTED and CLOUD CPU is platform COGS, not a tenant overhead', () => {
    const result = computeOverheadLines(
      [
        row(3, AiCapability.LLM, AiUsageUnit.CPU_SECOND, 100, AiDeploymentKind.SELF_HOSTED),
        row(3, AiCapability.LLM, AiUsageUnit.CPU_SECOND, 100, AiDeploymentKind.CLOUD),
        row(3, AiCapability.STT, AiUsageUnit.INGRESS_BYTE, 100, AiDeploymentKind.CLOUD),
      ],
      flat({ [AiUsageUnit.CPU_SECOND]: 50n, [AiUsageUnit.INGRESS_BYTE]: 1n }),
    );
    expect(result.lines).toEqual([]);
    expect(result.notional).toEqual([]);
  });

  it('never bills a provider unit (tokens, GPU) — BYO provider cost stays notional (H3), and no GPU is ours on a BYO call', () => {
    const result = computeOverheadLines(
      [
        row(3, AiCapability.LLM, AiUsageUnit.INPUT_TOKEN, 5000),
        row(3, AiCapability.LLM, AiUsageUnit.GPU_SECOND, 9),
        row(3, AiCapability.STORAGE, AiUsageUnit.STORAGE_GB_DAY, 1),
      ],
      flat({ [AiUsageUnit.INPUT_TOKEN]: 2n, [AiUsageUnit.GPU_SECOND]: 550n, [AiUsageUnit.STORAGE_GB_DAY]: 2667n }),
    );
    expect(result.lines).toEqual([]);
  });

  it('shows a unit with no SELL rate as NOTIONAL instead of failing the draft (OD-19: "until a price-book rate exists")', () => {
    const result = computeOverheadLines(
      [
        row(3, AiCapability.STT, AiUsageUnit.CPU_SECOND, '2.25'),
        row(4, AiCapability.STT, AiUsageUnit.CPU_SECOND, '0.75'),
        row(4, AiCapability.LLM, AiUsageUnit.CPU_SECOND, 10),
      ],
      (capability) => (capability === AiCapability.LLM ? rate(50n) : null),
    );
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ capability: AiCapability.LLM, amountMicros: 500n });
    expect(result.notional.map((entry) => [entry.capability, entry.unit, entry.quantity.toString()])).toEqual([
      [AiCapability.STT, AiUsageUnit.CPU_SECOND, '3'],
    ]);
  });

  it('splits a mid-month reprice into one line per rate row, each HALF-UP once', () => {
    // 1.5 s × 3µ = 4.5 → 5µ (old row) · 1.5 s × 7µ = 10.5 → 11µ (new row).
    const resolver: OverheadRateResolver = (_capability, _unit, at) => (at.getTime() < day(15).getTime() ? rate(3n, 'old') : rate(7n, 'new'));
    const result = computeOverheadLines(
      [row(2, AiCapability.TTS, AiUsageUnit.CPU_SECOND, '1.5'), row(20, AiCapability.TTS, AiUsageUnit.CPU_SECOND, '1.5')],
      resolver,
    );
    expect(result.lines.map((line) => [line.unitPriceMicros, line.amountMicros])).toEqual([
      [3n, 5n],
      [7n, 11n],
    ]);
    expect(result.bookVersions).toEqual(['overhead-book']);
  });

  it('refuses a computation that crosses currencies', () => {
    const resolver: OverheadRateResolver = (capability) => rate(1n, `r-${capability}`, capability === AiCapability.LLM ? 'USD' : 'EUR');
    expect(() =>
      computeOverheadLines([row(2, AiCapability.LLM, AiUsageUnit.CPU_SECOND, 1), row(2, AiCapability.TTS, AiUsageUnit.CPU_SECOND, 1)], resolver),
    ).toThrow(CurrencyMismatchError);
  });

  it('adds into the subtotal like any priced line', () => {
    const { lines } = computeOverheadLines([row(3, AiCapability.LLM, AiUsageUnit.CPU_SECOND, 20)], flat({ [AiUsageUnit.CPU_SECOND]: 50n }));
    expect(computeInvoiceTotals(lines)).toEqual({ subtotalMicros: 1000n, totalMicros: 1000n });
  });
});

describe('no double counting with OVERAGE (H5)', () => {
  it('no overhead unit is a billable allowance unit of any capability', () => {
    for (const [capability, units] of Object.entries(BILLABLE_UNITS)) {
      for (const unit of OVERHEAD_UNITS) expect(units, `${unit} is billable under ${capability}`).not.toContain(unit);
    }
  });

  it('is exactly the platform-side units of a BYO call — CPU and the two byte directions, never GPU', () => {
    expect([...OVERHEAD_UNITS].sort()).toEqual([AiUsageUnit.CPU_SECOND, AiUsageUnit.EGRESS_BYTE, AiUsageUnit.INGRESS_BYTE].sort());
  });
});
