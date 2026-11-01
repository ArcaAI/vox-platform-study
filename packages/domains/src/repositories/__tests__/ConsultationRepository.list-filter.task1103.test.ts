/**
 * TASK-1103 T5 — the consultation list WHERE is built ONCE and used by both the page and the count,
 * so the two can never disagree about which rows exist. The Prisma delegate is mocked; the
 * assertions are on the WHERE / ORDER BY that reach it.
 */
import { describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import {
  ConsultationRepository,
  buildConsultationListOrderBy,
  buildConsultationListWhere,
  type ConsultationListFilter,
  type ConsultationListScope,
} from '../generated/core/ConsultationRepository';
import { ConsultationProcessing, ConsultationStatus, ResourceStatusType } from '../../enums';

const T = 'tenant-1';
const D = 'doctor-1';

function make(delegate: Record<string, unknown>) {
  const uow = { getDatabaseService: () => ({ consultation: delegate }) };
  return new ConsultationRepository(uow as never);
}

const FILTERS: Array<[string, ConsultationListFilter]> = [
  ['none', {}],
  ['patient', { patientId: 'MRN-1' }],
  ['date range', { from: new Date('2026-01-01'), to: new Date('2026-01-31') }],
  ['department', { departmentId: 'dept-1' }],
  ['status[]', { status: [ConsultationStatus.STOPPED, ConsultationStatus.APPROVED] }],
  ['processing', { processing: ConsultationProcessing.AWAITING_REVIEW }],
  ['visitType', { visitType: 'revisit' }],
  ['q', { q: 'card' }],
  [
    'everything',
    {
      patientId: 'MRN-1',
      from: new Date('2026-01-01'),
      to: new Date('2026-01-31'),
      departmentId: 'dept-1',
      status: [ConsultationStatus.STOPPED],
      processing: ConsultationProcessing.IDLE,
      visitType: 'new-visit',
      q: 'card',
    },
  ],
];

const SCOPES: Array<[string, ConsultationListScope]> = [
  ['own + shared', { tenantId: T, access: { doctorId: D, sharedPatientIds: ['MRN-1', 'MRN-2'] } }],
  ['own only', { tenantId: T, access: { doctorId: D, sharedPatientIds: [] } }],
  ['tenant (history after the relationship gate)', { tenantId: T }],
];

describe('ConsultationRepository list — one WHERE for page and count', () => {
  for (const [scopeName, scope] of SCOPES) {
    for (const [filterName, filter] of FILTERS) {
      it(`page and count receive the identical WHERE (${scopeName} / ${filterName})`, async () => {
        const findMany = vi.fn().mockResolvedValue([]);
        const count = vi.fn().mockResolvedValue(0);
        const repo = make({ findMany, count });

        await repo.findListPage({ scope, filter, page: 2, limit: 25 });
        await repo.countList({ scope, filter });

        const pageWhere = findMany.mock.calls[0][0].where;
        const countWhere = count.mock.calls[0][0].where;
        expect(pageWhere).toEqual(countWhere);
        expect(pageWhere).toEqual(buildConsultationListWhere(scope, filter));
      });
    }
  }

  it('the shared-access wrappers route through the same builder', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const count = vi.fn().mockResolvedValue(0);
    const repo = make({ findMany, count });
    const filter: ConsultationListFilter = { visitType: 'revisit', q: 'ab' };

    await repo.findPaginatedWithSharedAccess({ tenantId: T, doctorId: D, sharedPatientIds: ['MRN-9'], patientIdFilter: 'MRN-9', filter });
    await repo.countWithSharedAccess({ tenantId: T, doctorId: D, sharedPatientIds: ['MRN-9'], patientIdFilter: 'MRN-9', filter });

    expect(findMany.mock.calls[0][0].where).toEqual(count.mock.calls[0][0].where);
    expect(findMany.mock.calls[0][0].where).toEqual(
      buildConsultationListWhere({ tenantId: T, access: { doctorId: D, sharedPatientIds: ['MRN-9'] } }, { ...filter, patientId: 'MRN-9' }),
    );
  });
});

describe('buildConsultationListWhere', () => {
  it('always pins the tenant and the ENABLED rows; owner-or-shared is an OR inside AND', () => {
    const where = buildConsultationListWhere({ tenantId: T, access: { doctorId: D, sharedPatientIds: ['MRN-1'] } }, {});
    expect(where).toMatchObject({ tenantId: T, resourceStatus: ResourceStatusType.ENABLED });
    expect(where.AND).toEqual([{ OR: [{ doctorId: D }, { patientId: { in: ['MRN-1'] } }] }]);
  });

  it('own only: no shared-patient branch at all', () => {
    const where = buildConsultationListWhere({ tenantId: T, access: { doctorId: D, sharedPatientIds: [] } }, {});
    expect(where.AND).toEqual([{ OR: [{ doctorId: D }] }]);
  });

  it('date range is inclusive on appointmentDate', () => {
    const from = new Date('2026-01-01');
    const to = new Date('2026-01-31');
    expect(buildConsultationListWhere({ tenantId: T }, { from, to }).appointmentDate).toEqual({ gte: from, lte: to });
    expect(buildConsultationListWhere({ tenantId: T }, { from }).appointmentDate).toEqual({ gte: from });
  });

  it('status is an IN over the given values; department / processing / patient are equality', () => {
    const where = buildConsultationListWhere(
      { tenantId: T },
      {
        status: [ConsultationStatus.STOPPED, ConsultationStatus.APPROVED],
        departmentId: 'dept-1',
        processing: ConsultationProcessing.FAILED,
        patientId: 'MRN-1',
      },
    );
    expect(where.status).toEqual({ in: [ConsultationStatus.STOPPED, ConsultationStatus.APPROVED] });
    expect(where.departmentId).toBe('dept-1');
    expect(where.processing).toBe(ConsultationProcessing.FAILED);
    expect(where.patientId).toBe('MRN-1');
  });

  it('visitType becomes Encounters.some.visitType (OD-4 b) — present ONLY when set', () => {
    expect(buildConsultationListWhere({ tenantId: T }, { visitType: 'revisit' }).Encounters).toEqual({ some: { visitType: 'revisit' } });
    expect(buildConsultationListWhere({ tenantId: T }, {})).not.toHaveProperty('Encounters');
    expect(JSON.stringify(buildConsultationListWhere({ tenantId: T, access: { doctorId: D, sharedPatientIds: [] } }, { q: 'ab' }))).not.toContain(
      'visitType',
    );
  });

  it('q touches ONLY the plaintext non-PHI columns (OD-3 b), case-insensitively', () => {
    const where = buildConsultationListWhere({ tenantId: T }, { q: 'card' });
    const contains = { contains: 'card', mode: 'insensitive' };
    expect(where.AND).toEqual([
      {
        OR: [
          { externalRef: contains },
          { Encounters: { some: { externalRef: contains } } },
          { patientId: contains },
          { Department: { name: contains } },
          { Doctor: { UserProfile: { firstName: contains } } },
          { Doctor: { UserProfile: { lastName: contains } } },
        ],
      },
    ]);
    // Never a note-content column: those are Vault-Transit ciphertext.
    const text = JSON.stringify(where);
    expect(text).not.toMatch(/ContextItems|content|encrypted/i);
  });

  // W2 review — Prisma's `contains` becomes `LIKE '%…%'` WITHOUT escaping, so `q=__` matched every
  // row. The LIKE metacharacters (and the escape char itself) are escaped before `contains`.
  it('q escapes the LIKE metacharacters % _ and \\ so they match literally', () => {
    const needles = (where: unknown): string[] => {
      const out: string[] = [];
      JSON.stringify(where, (k, v) => {
        if (k === 'contains') out.push(v);
        return v;
      });
      return out;
    };
    const escaped = needles(buildConsultationListWhere({ tenantId: T }, { q: '50%_a\\b' }));
    expect(escaped).toHaveLength(6);
    expect(new Set(escaped)).toEqual(new Set(['50\\%\\_a\\\\b']));
    expect(new Set(needles(buildConsultationListWhere({ tenantId: T }, { q: '__' })))).toEqual(new Set(['\\_\\_']));
  });

  it('access scope and q combine as two AND terms (never two OR keys)', () => {
    const where = buildConsultationListWhere({ tenantId: T, access: { doctorId: D, sharedPatientIds: [] } }, { q: 'ab' });
    expect(where).not.toHaveProperty('OR');
    expect((where.AND as unknown[]).length).toBe(2);
  });

  it('a patient filter does NOT widen past the access scope', () => {
    const where = buildConsultationListWhere({ tenantId: T, access: { doctorId: D, sharedPatientIds: [] } }, { patientId: 'MRN-7' });
    expect(where.patientId).toBe('MRN-7');
    expect(where.AND).toEqual([{ OR: [{ doctorId: D }] }]);
  });
});

describe('buildConsultationListOrderBy', () => {
  it('defaults to appointmentDate desc with a stable id tie-break', () => {
    expect(buildConsultationListOrderBy()).toEqual([{ appointmentDate: 'desc' }, { id: 'desc' }]);
  });

  it('a column sort orders by that column, then id', () => {
    expect(buildConsultationListOrderBy({ field: 'status', direction: 'asc' })).toEqual([{ status: 'asc' }, { id: 'asc' }]);
  });

  it('departmentName orders through the Department relation', () => {
    expect(buildConsultationListOrderBy({ field: 'departmentName', direction: 'desc' })).toEqual([{ Department: { name: 'desc' } }, { id: 'desc' }]);
  });

  it('the page applies skip/take from the 1-based page', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    await make({ findMany }).findListPage({ scope: { tenantId: T }, filter: {}, sort: { field: 'createdAt', direction: 'asc' }, page: 3, limit: 20 });
    const arg = findMany.mock.calls[0][0];
    expect(arg.skip).toBe(40);
    expect(arg.take).toBe(20);
    expect(arg.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
  });
});

describe('findLatestNoteVersionRefs', () => {
  it('reads the newest version of each consultation`s note in ONE query, never selecting content', async () => {
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 'c1',
        ContextItems: [
          { id: 'raw-new', type: 'RAW_SUMMARY', guardrailStatus: 'CLEAN', Versions: [{ id: 'v-raw', versionNumber: 1 }] },
          { id: 'mod', type: 'MODIFIED_SUMMARY', guardrailStatus: 'CLEAN', Versions: [{ id: 'v-mod', versionNumber: 4 }] },
        ],
      },
      {
        id: 'c2',
        ContextItems: [
          { id: 'raw-withheld', type: 'RAW_SUMMARY', guardrailStatus: 'WITHHELD', Versions: [{ id: 'v-w', versionNumber: 1 }] },
          { id: 'raw-shown', type: 'RAW_SUMMARY', guardrailStatus: 'CLEAN', Versions: [{ id: 'v-shown', versionNumber: 2 }] },
        ],
      },
      { id: 'c3', ContextItems: [] },
    ]);
    const refs = await make({ findMany }).findLatestNoteVersionRefs(T, ['c1', 'c2', 'c3']);

    expect(findMany).toHaveBeenCalledTimes(1);
    const arg = findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ tenantId: T, id: { in: ['c1', 'c2', 'c3'] } });
    expect(JSON.stringify(arg.select)).not.toMatch(/encrypted|content/i);
    // MODIFIED wins over RAW; a WITHHELD raw draft is never "the note".
    expect(refs.get('c1')).toEqual({ contextItemId: 'mod', versionId: 'v-mod', versionNumber: 4 });
    expect(refs.get('c2')).toEqual({ contextItemId: 'raw-shown', versionId: 'v-shown', versionNumber: 2 });
    expect(refs.has('c3')).toBe(false);
  });

  it('an empty id list issues no query', async () => {
    const findMany = vi.fn();
    expect((await make({ findMany }).findLatestNoteVersionRefs(T, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});
