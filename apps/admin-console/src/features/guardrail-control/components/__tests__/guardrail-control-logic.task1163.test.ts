/** TASK-1163 — the pure rules behind the Monitoring overview: the previous window, the changes, and tenant names. */

import { describe, expect, it } from 'vitest';
import type { GuardrailActivity } from '../../api/types';
import {
  GUARDRAIL_CHECK_MONITOR_ONLY_LABEL,
  GUARDRAIL_CHECK_OFF_LABEL,
  checkActivityRows,
  formatChange,
  formatRateChange,
  monitorOnlyDirections,
  postureCheckState,
  previousWindow,
  rateChange,
  tenantActivityRows,
  tenantLabel,
} from '../guardrail-control-logic';

const row = (tenantId: string, evaluations: number, warn: number, block: number, unverified = 0) => ({ tenantId, evaluations, warn, block, unverified });
const check = (checkId: string, count: number, verdict = 'flag'): GuardrailActivity['checks'][number] => ({
  checkId,
  direction: 'inbound',
  verdict,
  actionTaken: 'warn',
  count,
});

describe('GUARDRAIL_CHECK_OFF_LABEL', () => {
  it('is the exact wording TASK-1161 reuses', () => {
    expect(GUARDRAIL_CHECK_OFF_LABEL).toBe('Off, not protecting');
  });
});

describe('postureCheckState', () => {
  const on = { enabled: true };
  const off = { enabled: false };

  it('has the exact monitor-only wording', () => {
    expect(GUARDRAIL_CHECK_MONITOR_ONLY_LABEL).toBe('Monitor only: recorded, not acted on');
  });

  it('is monitor only when every direction of the check is off', () => {
    expect(postureCheckState({ enabled: true, directions: ['inbound'] }, { inbound: off, outbound: on })).toBe('monitor');
    expect(postureCheckState({ enabled: true, directions: ['inbound', 'outbound'] }, { inbound: off, outbound: off })).toBe('monitor');
  });

  it('stays on while any direction of the check still acts', () => {
    expect(postureCheckState({ enabled: true, directions: ['inbound', 'outbound'] }, { inbound: off, outbound: on })).toBe('on');
    expect(postureCheckState({ enabled: true, directions: ['outbound'] }, { inbound: off, outbound: on })).toBe('on');
  });

  it('a disabled check is off, even in a monitor-only direction', () => {
    expect(postureCheckState({ enabled: false, directions: ['inbound'] }, { inbound: off, outbound: on })).toBe('off');
  });
});

describe('monitorOnlyDirections', () => {
  it('lists the directions that are off', () => {
    expect(monitorOnlyDirections({ inbound: { enabled: false }, outbound: { enabled: true } })).toEqual(['inbound']);
    expect(monitorOnlyDirections({ inbound: { enabled: true }, outbound: { enabled: true } })).toEqual([]);
  });
});

describe('previousWindow', () => {
  it('is the equal window that ends where this one starts, same bucket and tenant', () => {
    expect(previousWindow({ from: '2026-11-05T12:00:00.000Z', to: '2026-11-06T12:00:00.000Z', bucket: '1h', tenantId: 't-1' })).toEqual({
      from: '2026-11-04T12:00:00.000Z',
      to: '2026-11-05T12:00:00.000Z',
      bucket: '1h',
      tenantId: 't-1',
    });
  });
});

describe('tenantLabel', () => {
  const names = new Map([['aaaaaaaa-0000-4000-8000-000000000001', 'Acme Hospital']]);

  it('names a known tenant, and falls back to a short id', () => {
    expect(tenantLabel('aaaaaaaa-0000-4000-8000-000000000001', names)).toBe('Acme Hospital');
    expect(tenantLabel('bbbbbbbb-0000-4000-8000-000000000002', names)).toBe('bbbbbbbb');
  });
});

describe('tenantActivityRows', () => {
  it('sorts by block count, highest first, then by evaluations', () => {
    const rows = tenantActivityRows([row('quiet', 100, 1, 0), row('busy', 10, 0, 5), row('tied', 50, 0, 5)]);
    expect(rows.map((value) => value.tenantId)).toEqual(['tied', 'busy', 'quiet']);
  });

  it('computes the flag rate as (warn + block) / evaluations, and none for no evaluations', () => {
    expect(tenantActivityRows([row('t', 10, 1, 1)])[0]!.flagRate).toBeCloseTo(0.2);
    expect(tenantActivityRows([row('t', 0, 0, 0)])[0]!.flagRate).toBeNull();
  });

  it('carries no change without a previous window', () => {
    expect(tenantActivityRows([row('t', 10, 1, 1)])[0]!.change).toBeNull();
  });

  it('compares each tenant with its previous window', () => {
    const [value] = tenantActivityRows([row('t', 10, 2, 1, 1)], [row('t', 5, 3, 1, 0)]);
    expect(value!.change).toMatchObject({ evaluations: 5, warn: -1, block: 0, unverified: 1 });
    expect(value!.change!.flagRate).toBeCloseTo(-50);
  });

  it('treats a tenant new in this window as up from zero, with no rate to compare', () => {
    const [value] = tenantActivityRows([row('t', 10, 1, 1)], []);
    expect(value!.change).toMatchObject({ evaluations: 10, warn: 1, block: 1, flagRate: null });
  });

  it('keeps a tenant that went quiet, at zero, so the drop is visible', () => {
    const rows = tenantActivityRows([row('t', 10, 0, 1)], [row('gone', 8, 0, 4)]);
    expect(rows.map((value) => value.tenantId)).toEqual(['t', 'gone']);
    expect(rows[1]).toMatchObject({ evaluations: 0, block: 0, flagRate: null, change: { evaluations: -8, block: -4 } });
  });
});

describe('checkActivityRows', () => {
  it('compares a row with the same check, direction, verdict and action', () => {
    expect(checkActivityRows([check('a', 7)], [check('a', 3), check('a', 9, 'pass')])[0]).toMatchObject({ count: 7, change: 4 });
  });

  it('keeps a row that fell to zero, and no change without a previous window', () => {
    expect(checkActivityRows([], [check('a', 3)])).toEqual([{ ...check('a', 0), change: -3 }]);
    expect(checkActivityRows([check('a', 3)])[0]!.change).toBeNull();
  });
});

describe('rateChange', () => {
  it('is in percentage points, to one decimal', () => {
    expect(rateChange(0.105, 0.08)).toBe(2.5);
    expect(rateChange(0.08, 0.105)).toBe(-2.5);
  });
});

describe('formatChange', () => {
  it('always shows the sign, with a true minus', () => {
    expect(formatChange(1234)).toBe('+1,234');
    expect(formatChange(-2)).toBe('−2');
    expect(formatChange(0)).toBe('0');
  });

  it('formats a rate in points', () => {
    expect(formatRateChange(2.5)).toBe('+2.5 pts');
    expect(formatRateChange(-0.5)).toBe('−0.5 pts');
  });
});
