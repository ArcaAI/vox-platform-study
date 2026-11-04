/**
 * TASK-1149 — what the one Consultations list shows: the live groups from the monitor, then Finished
 * from the paged list. Pure, so the counts and the de-duplication can be read in one place.
 */
import { LIVE_GROUPS, groupSessions, type LiveAttention, type LiveGroupKey, type LiveRow, type LiveRowView } from '../live/live-model';
import { visitTypeOf } from '../api';
import type { Consultation, ConsultationStatus, ConsultationVisitType } from '../api';

export const LIST_SHOW = ['all', ...LIVE_GROUPS, 'done'] as const;
export type ListShow = (typeof LIST_SHOW)[number];
export type ListGroupKey = LiveGroupKey | 'done';

export const LIST_GROUP_TITLE: Record<ListGroupKey, string> = {
  attention: 'Needs attention',
  session: 'In session',
  after: 'After the session',
  done: 'Finished',
};

const FINISHED_STATUSES: ReadonlySet<string> = new Set<ConsultationStatus>(['APPROVED', 'CLOSED_COMPLETE', 'CLOSED_INCOMPLETE']);

export interface ListFilters {
  patientId?: string;
  doctorId?: string;
  departmentId?: string;
  status?: ConsultationStatus;
  type?: ConsultationVisitType;
}

/** One row of the table, whichever read it came from. */
export interface ListRow {
  id: string;
  /** Null in the flat list a caller with no live data sees. */
  group: ListGroupKey | null;
  live: boolean;
  patientId: string;
  doctor: Consultation['doctor'] | null;
  department: Consultation['department'] | null;
  status?: string;
  processing?: string;
  processingReason?: string | null;
  encounterSeq?: number | null;
  governingRunStatus?: string | null;
  encounterCount: number | null;
  autoCloseAt: string | null;
  lastActivityAt: string;
  attention: LiveAttention | null;
}

export interface ListLiveInput {
  rows: readonly LiveRow[];
  /** Active sessions in the tenant; above `rows.length` when `truncated`. */
  total: number;
  truncated: boolean;
  silentAfterMs: number;
  now: number;
}

export interface ConsultationsListModel {
  rows: ListRow[];
  /** Null where the number is not known. A wrong number is worse than none. */
  counts: Record<ListShow, number | null>;
  /** Rows the current filters leave, before the chip narrows them. */
  matched: number;
  active: number;
  attention: number;
}

function matchesLive(row: LiveRow, filters: ListFilters): boolean {
  if (filters.patientId && row.patientId !== filters.patientId) return false;
  if (filters.doctorId && row.doctorId !== filters.doctorId) return false;
  if (filters.departmentId && row.departmentId !== filters.departmentId) return false;
  if (filters.status && row.status !== filters.status) return false;
  // Type: a live session carries neither the parent link nor the metadata it derives from, so it stays.
  return true;
}

function fromLive({ row, attention }: LiveRowView, group: LiveGroupKey): ListRow {
  const lastSegment = row.lastSegmentAt ?? row.lastChangeAt;
  return {
    id: row.id,
    group,
    live: true,
    patientId: row.patientId,
    doctor: row.doctor,
    department: row.department,
    status: row.status,
    processing: row.processing,
    processingReason: row.processingReason,
    encounterSeq: row.currentEncounterSeq,
    governingRunStatus: row.governingRunStatus,
    encounterCount: row.encounterCount,
    autoCloseAt: row.autoCloseAt,
    lastActivityAt: Date.parse(lastSegment) > Date.parse(row.lastChangeAt) ? lastSegment : row.lastChangeAt,
    attention,
  };
}

function fromList(consultation: Consultation, group: ListGroupKey | null): ListRow {
  return {
    id: consultation.id,
    group,
    live: false,
    patientId: consultation.patientId,
    doctor: consultation.doctor ?? null,
    department: consultation.department ?? null,
    status: consultation.status,
    processing: consultation.processing,
    processingReason: consultation.processingReason,
    encounterSeq: consultation.currentEncounterSeq ?? consultation.encounters?.at(-1)?.seq,
    governingRunStatus: consultation.governingRun?.status,
    encounterCount: consultation.encounters?.length ?? null,
    autoCloseAt: consultation.autoCloseAt ?? null,
    lastActivityAt: consultation.updatedAt,
    attention: null,
  };
}

/**
 * `pageRows` is one server page and `total` that query's total, so a client filter (Type) or a truncated
 * live list leaves the Finished number unknown. With no `live`, every listed row shows, ungrouped.
 */
export function buildConsultationsList(input: {
  pageRows: readonly Consultation[];
  total: number | undefined;
  filters: ListFilters;
  show: ListShow;
  live: ListLiveInput | null;
}): ConsultationsListModel {
  const { pageRows, total, filters, show, live } = input;
  const byType = filters.type ? pageRows.filter((row) => visitTypeOf(row) === filters.type) : pageRows;

  if (!live) {
    const rows = byType.map((row) => fromList(row, null));
    const all = filters.type ? rows.length : (total ?? null);
    return { rows, counts: { all, attention: null, session: null, after: null, done: null }, matched: rows.length, active: 0, attention: 0 };
  }

  const matchedLive = live.rows.filter((row) => matchesLive(row, filters));
  const groups = groupSessions(matchedLive, live.now, live.silentAfterMs);
  const shownLive = new Set(live.rows.map((row) => row.id));
  const finished = byType.filter((row) => row.status !== undefined && FINISHED_STATUSES.has(row.status) && !shownLive.has(row.id));

  const byGroup: Record<ListGroupKey, ListRow[]> = {
    attention: groups.attention.map((view) => fromLive(view, 'attention')),
    session: groups.session.map((view) => fromLive(view, 'session')),
    after: groups.after.map((view) => fromLive(view, 'after')),
    done: finished.map((row) => fromList(row, 'done')),
  };
  const order: ListGroupKey[] = show === 'all' ? [...LIVE_GROUPS, 'done'] : [show];
  const matched = matchedLive.length + finished.length;
  const narrowsLive = Boolean(filters.patientId || filters.doctorId || filters.departmentId || filters.status);
  const knowsFinished = total !== undefined && !filters.type && !live.truncated;

  return {
    rows: order.flatMap((group) => byGroup[group]),
    counts: {
      all: filters.type ? matched : (total ?? null),
      attention: byGroup.attention.length,
      session: byGroup.session.length,
      after: byGroup.after.length,
      done: knowsFinished ? Math.max(0, total - matchedLive.length) : null,
    },
    matched,
    active: live.truncated && !narrowsLive ? live.total : matchedLive.length,
    attention: byGroup.attention.length,
  };
}
