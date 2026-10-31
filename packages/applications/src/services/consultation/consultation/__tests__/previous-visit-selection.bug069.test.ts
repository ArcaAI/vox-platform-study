/**
 * BUG-069 (OD-1..OD-4, 2026-10-31, orchestrator under owner delegation) — a revisit may name SEVERAL
 * previous visits. One stays the parent (the newest selected, OD-2); the others ride the consultation's
 * metadata as context references (OD-1). Every id passes the parent's own guards: tenant (404), soft
 * delete (the repository throws → 404) and patient (400 `PARENT_PATIENT_MISMATCH`). At most
 * {@link PREVIOUS_VISIT_SELECTION_MAX} visits (OD-3, the existing depth cap).
 */
import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataNotFoundException } from '@arcaai/exceptions';

import { PREVIOUS_VISIT_SELECTION_MAX, resolvePreviousVisitSelection } from '../previous-visit-selection';
import { readPreviousVisitRefs, withPreviousVisitRefs } from '../previous-visit-refs';

const TENANT = 't-1';
const PATIENT = 'p-1';

const visit = (id: string, day: string, overrides: Record<string, unknown> = {}) => ({
  id,
  tenantId: TENANT,
  patientId: PATIENT,
  appointmentDate: new Date(`${day}T00:00:00.000Z`),
  createdAt: new Date(`${day}T08:00:00.000Z`),
  ...overrides,
});

function repository(rows: Array<ReturnType<typeof visit>>) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    findById: vi.fn(async (id: string) => {
      const row = byId.get(id);
      if (!row) throw new DataNotFoundException('Consultation not found');
      return row;
    }),
  };
}

describe('BUG-069 — resolvePreviousVisitSelection', () => {
  it('makes the newest selected visit the parent and keeps the others, newest first, de-duplicated', async () => {
    const repo = repository([visit('v-old', '2026-08-01'), visit('v-new', '2026-10-01'), visit('v-mid', '2026-09-01')]);

    const selection = await resolvePreviousVisitSelection(repo, TENANT, PATIENT, {
      parentConsultationId: 'v-old',
      previousConsultationIds: ['v-mid', 'v-new', 'v-old'],
    });

    expect(selection).toEqual({ parentConsultationId: 'v-new', previousVisitRefs: ['v-mid', 'v-old'] });
  });

  it('answers the request unchanged when only a parent (or nothing) is named', async () => {
    const repo = repository([visit('v-1', '2026-10-01')]);

    expect(await resolvePreviousVisitSelection(repo, TENANT, PATIENT, { parentConsultationId: 'v-1' })).toEqual({
      parentConsultationId: 'v-1',
      previousVisitRefs: [],
    });
    expect(await resolvePreviousVisitSelection(repo, TENANT, PATIENT, {})).toEqual({ parentConsultationId: null, previousVisitRefs: [] });
    expect(repo.findById).not.toHaveBeenCalled();
  });

  it('refuses more than the cap (400 PREVIOUS_VISITS_TOO_MANY)', async () => {
    const ids = Array.from({ length: PREVIOUS_VISIT_SELECTION_MAX + 1 }, (_, index) => `v-${index}`);
    const repo = repository(ids.map((id, index) => visit(id, `2026-09-${String(index + 1).padStart(2, '0')}`)));

    const failure = await resolvePreviousVisitSelection(repo, TENANT, PATIENT, { previousConsultationIds: ids }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    expect((failure as BadRequestException).getResponse()).toMatchObject({ code: 'PREVIOUS_VISITS_TOO_MANY' });
  });

  it('counts the parent: the cap of previous ids plus a distinct parent is too many (BUG-093)', async () => {
    const previous = Array.from({ length: PREVIOUS_VISIT_SELECTION_MAX }, (_, index) => `v-${index}`);
    const repo = repository([...previous, 'parent'].map((id, index) => visit(id, `2026-09-${String(index + 1).padStart(2, '0')}`)));

    const failure = await resolvePreviousVisitSelection(repo, TENANT, PATIENT, { parentConsultationId: 'parent', previousConsultationIds: previous }).catch(
      (error: unknown) => error,
    );

    expect((failure as BadRequestException).getResponse()).toMatchObject({ code: 'PREVIOUS_VISITS_TOO_MANY' });
  });

  it("is 404 for a deleted or another tenant's visit and 400 for another patient's", async () => {
    const repo = repository([
      visit('v-1', '2026-10-01'),
      visit('v-foreign', '2026-09-01', { tenantId: 't-2' }),
      visit('v-other', '2026-09-02', { patientId: 'p-2' }),
    ]);

    await expect(resolvePreviousVisitSelection(repo, TENANT, PATIENT, { previousConsultationIds: ['v-1', 'v-deleted'] })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(resolvePreviousVisitSelection(repo, TENANT, PATIENT, { previousConsultationIds: ['v-1', 'v-foreign'] })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const mismatch = await resolvePreviousVisitSelection(repo, TENANT, PATIENT, { previousConsultationIds: ['v-1', 'v-other'] }).catch(
      (error: unknown) => error,
    );
    expect(mismatch).toBeInstanceOf(BadRequestException);
    expect((mismatch as BadRequestException).getResponse()).toMatchObject({ code: 'PARENT_PATIENT_MISMATCH' });
  });
});

describe('BUG-069 — the previousVisitRefs marker', () => {
  it('round-trips, keeps every other key, and reads garbage as none', () => {
    const metadata = withPreviousVisitRefs({ visitType: 'revisit' }, ['v-1', 'v-2']);

    expect(metadata).toEqual({ visitType: 'revisit', previousVisitRefs: ['v-1', 'v-2'] });
    expect(readPreviousVisitRefs(metadata)).toEqual(['v-1', 'v-2']);
    expect(readPreviousVisitRefs({ previousVisitRefs: 'v-1' })).toEqual([]);
    expect(readPreviousVisitRefs({ previousVisitRefs: ['v-1', 7, ''] })).toEqual(['v-1']);
    expect(readPreviousVisitRefs(null)).toEqual([]);
  });
});
