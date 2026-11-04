'use client';

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { StatusDot } from '@arcaai/ui/components/metrics/status-dot';
import type { StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import { cn, type ColumnDef } from '@arcaai/ui';
import type { FilterOption } from '@/shared/data/filter-bar';
import { formatDateTime, formatRelativeTime } from '@/shared/format';
import { CONSULTATION_STATUSES } from '../api';
import { doctorDisplayName } from '../lib/doctor-name';
import { governingRunChip } from '../lib/governing-run-chip';
import { maskPatientId } from '../lib/mask-patient-id';
import { formatAge } from '../live/live-format';
import { STATUS_META, consultationStatusMeta } from './consultation-status-badge';
import type { ListRow } from './consultations-list-model';

const EM_DASH = '—';

/** How long a row stays marked after it changed. A static tint, so nothing moves. */
const CHANGED_FOR_MS = 4_000;

/** A deadline this close is worth noticing. */
const CLOSING_SOON_MS = 60 * 60_000;

/** Under this width only Patient, Status and Last activity keep their place. */
const ALL_COLUMNS_FROM_PX = 900;

/** The column widths' sum at scale 1. Wider tables share the extra out, so the table fills its width. */
const BASE_WIDTH_PX = 1004;

/** Room kept for a vertical scrollbar and the grid's border, so filling never makes a sideways one. */
const WIDTH_RESERVE_PX = 18;

const TYPE_OPTIONS: FilterOption[] = [
  { value: 'new', label: 'New' },
  { value: 'revisit', label: 'Revisit' },
];

const STATUS_OPTIONS: FilterOption[] = CONSULTATION_STATUSES.map((status) => ({ value: status, label: STATUS_META[status].label }));

interface ListContextValue {
  now: number;
  /** False while paused or disconnected, and with no live data: what is on screen is not this moment's. */
  current: boolean;
  /** Called as a row that holds focus is about to go. */
  onRowLeaving: (rowId: string) => void;
}

export const ConsultationsListContext = createContext<ListContextValue>({ now: 0, current: false, onRowLeaving: () => undefined });

/**
 * A row is removed when its session leaves, and focus on it would fall to the page. So focus follows
 * the session if it still has a row, or goes to the table. Reading focus while the row is leaving is
 * the one moment that says it was the row that lost it, and not the person who moved it elsewhere.
 */
export function useListRowFocus(): { rootRef: React.RefObject<HTMLDivElement | null>; onRowLeaving: (rowId: string) => void } {
  const rootRef = useRef<HTMLDivElement>(null);
  const leavingId = useRef<string | null>(null);
  const onRowLeaving = useCallback((rowId: string) => {
    leavingId.current = rowId;
  }, []);
  useLayoutEffect(() => {
    const rowId = leavingId.current;
    if (rowId === null) return;
    leavingId.current = null;
    const root = rootRef.current;
    const target = root?.querySelector<HTMLElement>(`[data-session-link="${CSS.escape(rowId)}"]`) ?? root?.querySelector<HTMLElement>('[role="grid"]');
    target?.focus();
  });
  return { rootRef, onRowLeaving };
}

/** The second line of a row: why it needs attention, or where it has got to. */
function statusReason(row: ListRow): string {
  const meta = consultationStatusMeta(row.status, row.processing, row.processingReason, row.encounterSeq);
  const run = row.processing === 'FAILED' ? null : governingRunChip(row.governingRunStatus);
  const words = [meta.processing?.label, meta.reason?.label, run?.label].filter(Boolean);
  if (row.attention?.kind === 'silent') words.unshift(`No transcript for ${formatAge(row.attention.silentForMs)}`);
  if (words.length > 0) return words.join(' · ');
  if (row.status === 'RECORDING') return 'Listening';
  return row.status === 'OPEN' ? 'Waiting to record' : '';
}

function dotRole({ status, attention, governingRunStatus, processing, processingReason }: ListRow): StatusColorRole {
  if (attention?.kind === 'failed') return 'destructive';
  if (attention?.kind === 'workflow') return governingRunChip(governingRunStatus)?.role ?? 'warning';
  if (attention) return 'warning';
  if (status === 'RECORDING') return 'success';
  if (status === 'PAUSED') return 'warning';
  if (status === 'OPEN' || status === 'STOPPED') return 'neutral';
  return consultationStatusMeta(status, processing, processingReason).status.role;
}

function PatientCell({ row }: { row: ListRow }) {
  const { onRowLeaving } = useContext(ConsultationsListContext);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const rowId = row.id;
  useLayoutEffect(() => {
    const link = linkRef.current;
    return () => {
      if (link && document.activeElement === link) onRowLeaving(rowId);
    };
  }, [rowId, onRowLeaving]);
  // The link's box covers the whole row (see LIST_GRID_CLASS), so a row is one link and one tab stop.
  return (
    <Link
      ref={linkRef}
      data-session-link={row.id}
      data-group={row.group ?? undefined}
      href={`/consultations/${encodeURIComponent(row.id)}`}
      className="focus-visible:after:ring-ring truncate font-mono text-xs underline-offset-2 after:absolute after:inset-0 after:z-10 hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset"
    >
      {maskPatientId(row.patientId)}
      <span className="sr-only">, open this consultation</span>
    </Link>
  );
}

function StatusCell({ row }: { row: ListRow }) {
  const { now, current } = useContext(ConsultationsListContext);
  const reason = statusReason(row);
  const role = dotRole(row);
  const recording = row.status === 'RECORDING';
  const changed = row.live && now - Date.parse(row.lastActivityAt) < CHANGED_FOR_MS;
  return (
    <span data-changed={changed || undefined} className="flex min-w-0 flex-col gap-0.5">
      <span className="flex items-center gap-2">
        <StatusDot size="sm" colorRole={recording && !current && role === 'success' ? 'neutral' : role} pulse={current && recording && role === 'success'} />
        <span className="truncate text-sm">{consultationStatusMeta(row.status).status.label}</span>
      </span>
      {reason ? (
        <span title={reason} className={cn('truncate text-xs', role === 'destructive' ? 'text-destructive' : row.attention ? 'text-warning-strong' : 'text-muted-foreground')}>
          {reason}
        </span>
      ) : null}
    </span>
  );
}

function DoctorCell({ row }: { row: ListRow }) {
  const doctor = doctorDisplayName(row.doctor);
  const department = row.department?.name ?? row.department?.code;
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-sm" title={doctor?.secondary}>
        {doctor?.label ?? 'Unknown doctor'}
      </span>
      {department ? <span className="text-muted-foreground truncate text-xs">{department}</span> : null}
    </span>
  );
}

function AutoCloseCell({ row }: { row: ListRow }) {
  const { now } = useContext(ConsultationsListContext);
  if (!row.autoCloseAt) return <span className="text-muted-foreground">{EM_DASH}</span>;
  const soon = Date.parse(row.autoCloseAt) - now <= CLOSING_SOON_MS;
  return (
    <span className={cn('text-xs whitespace-nowrap', soon ? 'text-warning-strong' : 'text-muted-foreground')} title={`Auto-closes ${formatDateTime(row.autoCloseAt)}`}>
      {formatRelativeTime(row.autoCloseAt, new Date(now))}
    </span>
  );
}

function LastActivityCell({ row }: { row: ListRow }) {
  const { now } = useContext(ConsultationsListContext);
  return (
    <span className={cn('text-xs whitespace-nowrap', row.attention?.kind === 'silent' ? 'text-warning-strong' : 'text-muted-foreground')} title={formatDateTime(row.lastActivityAt)}>
      {row.live ? `${formatAge(now - Date.parse(row.lastActivityAt))} ago` : formatRelativeTime(row.lastActivityAt, new Date(now))}
    </span>
  );
}

function consultationColumns(width: number | null): ColumnDef<ListRow>[] {
  const narrow = Boolean(width) && (width as number) < ALL_COLUMNS_FROM_PX;
  const scale = width && !narrow ? Math.max(1, (width - WIDTH_RESERVE_PX) / BASE_WIDTH_PX) : 1;
  const size = (px: number) => Math.floor(px * scale);

  const patient: ColumnDef<ListRow> = {
    accessorKey: 'patientId',
    header: 'Patient',
    enableSorting: false,
    enableHiding: false,
    size: size(narrow ? 130 : 140),
    meta: { label: 'Patient', variant: 'text' },
    cell: ({ row }) => <PatientCell row={row.original} />,
  };
  const status: ColumnDef<ListRow> = {
    accessorKey: 'status',
    header: 'Status',
    // The gateway's allow-list covers `status` and `updatedAt`, and no other column here.
    enableSorting: true,
    enableHiding: false,
    size: size(narrow ? 190 : 254),
    meta: { label: 'Status', variant: 'select', options: STATUS_OPTIONS },
    cell: ({ row }) => <StatusCell row={row.original} />,
  };
  const lastActivity: ColumnDef<ListRow> = {
    id: 'updatedAt',
    accessorFn: (row) => row.lastActivityAt,
    header: 'Last activity',
    enableSorting: true,
    size: size(narrow ? 100 : 130),
    meta: { label: 'Last activity' },
    cell: ({ row }) => <LastActivityCell row={row.original} />,
  };
  // These two only drive a filter chip, so nothing reads their value: filtering is manual. Department
  // shares the Doctor column, and Type has no column.
  const filterOnly: ColumnDef<ListRow>[] = [
    { id: 'departmentId', accessorFn: () => null, enableSorting: false, meta: { label: 'Department', variant: 'text', filterOnly: true } },
    { id: 'type', accessorFn: () => null, enableSorting: false, meta: { label: 'Type', variant: 'select', options: TYPE_OPTIONS, filterOnly: true } },
  ];

  const doctor: ColumnDef<ListRow> = {
    id: 'doctorId',
    accessorFn: (row) => row.doctor?.id ?? null,
    header: 'Doctor',
    enableSorting: false,
    size: size(190),
    meta: { label: 'Doctor', variant: 'text' },
    cell: ({ row }) => <DoctorCell row={row.original} />,
  };
  if (narrow) return [patient, status, lastActivity, { ...doctor, meta: { label: 'Doctor', variant: 'text', filterOnly: true } }, ...filterOnly];

  return [
    patient,
    status,
    doctor,
    {
      id: 'encounters',
      accessorFn: (row) => row.encounterCount,
      header: 'Enc.',
      enableSorting: false,
      size: size(80),
      meta: { label: 'Enc.' },
      cell: ({ row }) => <span className="tabular-nums">{row.original.encounterCount ?? EM_DASH}</span>,
    },
    {
      id: 'autoCloseAt',
      accessorFn: (row) => row.autoCloseAt,
      header: 'Auto-close',
      enableSorting: false,
      size: size(110),
      meta: { label: 'Auto-close' },
      cell: ({ row }) => <AutoCloseCell row={row.original} />,
    },
    lastActivity,
    {
      accessorKey: 'id',
      header: 'Consult',
      enableSorting: false,
      size: size(100),
      meta: { label: 'Consult' },
      cell: ({ row }) => (
        <span className="text-muted-foreground truncate font-mono text-xs" title={row.original.id}>
          {row.original.id.length > 8 ? `${row.original.id.slice(0, 8)}…` : row.original.id}
        </span>
      ),
    },
    ...filterOnly,
  ];
}

export function useConsultationColumns(width: number | null): ColumnDef<ListRow>[] {
  return useMemo(() => consultationColumns(width), [width]);
}

/**
 * The grid's cells are `position: relative`, which would keep the patient link's covering box inside
 * its own cell. Making that one cell static hands the box to the row, so the whole row is the link.
 * A row whose status cell says it just changed takes the tint the old table gave it.
 */
export const LIST_GRID_CLASS =
  '[&_[data-slot=data-grid-cell]:has([data-session-link])]:static! [&_[data-slot=data-grid-row]:has([data-changed])]:bg-accent/50';
