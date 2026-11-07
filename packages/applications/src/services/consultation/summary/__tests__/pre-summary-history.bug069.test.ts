/**
 * BUG-069 — the integrator controls WHICH previous visits feed one pre-summary call.
 * `previousConsultationIds` on the request: absent ⇒ the visits named at open; `[]` ⇒ none; a list ⇒
 * exactly those (same guards as open: tenant/soft-delete 404, other patient 400, at most 5, never itself).
 */
import { describe, expect, it } from 'vitest';
import { ContextItemType } from '@arcaai/domains';

import { resolvePreSummaryHistory } from '../pre-summary-history';

const TENANT = 't-1';
const PATIENT = 'p-1';
const CID = 'c-now';

interface Row {
  id: string;
  tenantId: string;
  patientId: string;
  appointmentDate: Date;
  parentConsultationId?: string | null;
  status?: string;
  metadata?: unknown;
}
const row = (id: string, day: number, extra: Partial<Row> = {}): Row => ({
  id,
  tenantId: TENANT,
  patientId: PATIENT,
  appointmentDate: new Date(Date.UTC(2026, 8, day)),
  parentConsultationId: null,
  status: 'CLOSED_COMPLETE',
  ...extra,
});

function readers(rows: Row[]) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    consultationRepository: {
      findById: async (id: string) => {
        const found = byId.get(id);
        return found ? { ...found } : null;
      },
    },
    contextItemRepository: {
      findByType: async (id: string, type: ContextItemType) =>
        type === ContextItemType.SIGNED_NOTE && byId.has(id) ? [{ content: `NOTE-${id}`, createdAt: new Date() }] : [],
    },
  };
}

// The consultation opened with v3 as parent and v2 as a recorded reference.
const opened = (): Row => row(CID, 25, { parentConsultationId: 'v3', metadata: { previousVisitRefs: ['v2'] } });
const all = () => [opened(), row('v1', 1), row('v2', 10), row('v3', 20), row('other', 5, { patientId: 'p-2' })];
const run = (request: { previousConsultationIds?: string[] }, rows = all()) =>
  resolvePreSummaryHistory(readers(rows), TENANT, rows[0]!, request, {});

describe('resolvePreSummaryHistory (BUG-069 per-call selection)', () => {
  it('absent: the visits named at open', async () => {
    const { history } = await run({});
    expect(history.previousVisits.join('|')).toContain('NOTE-v3');
    expect(history.previousVisits.join('|')).toContain('NOTE-v2');
    expect(history.previousVisits.join('|')).not.toContain('NOTE-v1');
  });

  it('a list replaces the open-time selection, newest first', async () => {
    const { history } = await run({ previousConsultationIds: ['v1', 'v2'] });
    const text = history.previousVisits.join('|');
    expect(text).not.toContain('NOTE-v3');
    expect(text.indexOf('NOTE-v2')).toBeLessThan(text.indexOf('NOTE-v1'));
  });

  it('an empty list uses no previous visit at all', async () => {
    const result = await run({ previousConsultationIds: [] });
    expect(result.history.previousVisits).toEqual([]);
    expect(result.history.prequel.hasSameDayPrequel).toBe(false);
    expect(result.namesPreviousVisit).toBe(false);
  });

  it("another patient's visit is refused 400, an unknown one 404, itself 400, over five 400", async () => {
    await expect(run({ previousConsultationIds: ['other'] })).rejects.toMatchObject({ status: 400 });
    await expect(run({ previousConsultationIds: ['missing'] })).rejects.toMatchObject({ status: 404 });
    await expect(run({ previousConsultationIds: [CID] })).rejects.toMatchObject({ status: 400 });
    await expect(run({ previousConsultationIds: ['a', 'b', 'c', 'd', 'e', 'f'] })).rejects.toMatchObject({ status: 400 });
  });
});
