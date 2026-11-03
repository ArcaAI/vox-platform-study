'use client';

import { useCallback, useId, useLayoutEffect, useRef } from 'react';
import Link from 'next/link';
import { StatusDot } from '@arcaai/ui/components/metrics/status-dot';
import type { StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { cn } from '@arcaai/ui';
import { consultationStatusMeta } from '../components/consultation-status-badge';
import { doctorDisplayName } from '../lib/doctor-name';
import { governingRunChip } from '../lib/governing-run-chip';
import { maskPatientId } from '../lib/mask-patient-id';
import { formatAge, formatStateDuration } from './live-format';
import { LIVE_GROUPS, type LiveGroupKey, type LiveRowView } from './live-model';

export const LIVE_GROUP_TITLE: Record<LiveGroupKey, string> = {
  attention: 'Needs attention',
  session: 'In session',
  after: 'After the session',
};

/** How long a row stays marked after it changed. A static tint, so nothing moves. */
const CHANGED_FOR_MS = 4_000;

/** The second line of a row: why it needs attention, or where it has got to. */
export function sessionStage({ row, attention }: LiveRowView): string {
  const meta = consultationStatusMeta(row.status, row.processing, row.processingReason, row.currentEncounterSeq);
  const run = row.processing === 'FAILED' ? null : governingRunChip(row.governingRunStatus);
  const words = [meta.processing?.label, meta.reason?.label, run?.label].filter(Boolean);
  if (attention?.kind === 'silent') words.unshift(`No transcript for ${formatAge(attention.silentForMs)}`);
  if (words.length > 0) return words.join(' · ');
  if (row.status === 'RECORDING') return 'Listening';
  return row.status === 'OPEN' ? 'Waiting to record' : '';
}

function dotRole({ row, attention }: LiveRowView): StatusColorRole {
  if (attention?.kind === 'failed') return 'destructive';
  if (attention?.kind === 'workflow') return governingRunChip(row.governingRunStatus)?.role ?? 'warning';
  if (attention) return 'warning';
  if (row.status === 'RECORDING') return 'success';
  return row.status === 'PAUSED' ? 'warning' : 'neutral';
}

function lastSignal({ row }: LiveRowView, now: number): string {
  if (row.status === 'RECORDING') {
    return row.lastSegmentAt ? `Transcript ${formatAge(now - Date.parse(row.lastSegmentAt))} ago` : 'No transcript yet';
  }
  return `Update ${formatAge(now - Date.parse(row.lastChangeAt))} ago`;
}

interface RowFocus {
  /** Called as a row that holds focus is about to go. */
  onRowLeaving: (rowId: string) => void;
}

/**
 * A row is remounted when it changes group and removed when it leaves, and focus on it would fall to
 * the page. So focus follows the session to its new row, or goes to the table, or, with no table left,
 * to the view around it. Reading focus while the row is leaving is the one moment that says it was
 * the row that lost it, and not the person who moved it elsewhere.
 */
export function useLiveRowFocus(): RowFocus & { rootRef: React.RefObject<HTMLDivElement | null> } {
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
    const target =
      root?.querySelector<HTMLElement>(`[data-session-link="${CSS.escape(rowId)}"]`) ??
      root?.querySelector<HTMLElement>('[data-slot="live-sessions-table"]') ??
      root;
    target?.focus();
  });
  return { rootRef, onRowLeaving };
}

function SessionRow({ view, now, current, onRowLeaving }: { view: LiveRowView; now: number; current: boolean } & RowFocus) {
  const { row, attention } = view;
  const linkRef = useRef<HTMLAnchorElement>(null);
  const rowId = row.id;
  useLayoutEffect(() => {
    const link = linkRef.current;
    return () => {
      if (link && document.activeElement === link) onRowLeaving(rowId);
    };
  }, [rowId, onRowLeaving]);
  const meta = consultationStatusMeta(row.status);
  const stage = sessionStage(view);
  const doctor = doctorDisplayName(row.doctor);
  const role = dotRole(view);
  const recently = now - Date.parse(row.lastChangeAt) < CHANGED_FOR_MS;
  return (
    <TableRow data-changed={recently || undefined} className="data-[changed]:bg-accent/50 relative">
      <TableCell className="py-2">
        <Link
          ref={linkRef}
          data-session-link={row.id}
          href={`/consultations/${encodeURIComponent(row.id)}`}
          className="focus-visible:after:ring-ring font-mono text-xs underline-offset-2 after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset"
        >
          {maskPatientId(row.patientId)}
          <span className="sr-only">, open this session</span>
        </Link>
      </TableCell>
      <TableCell className="py-2 whitespace-normal">
        <span className="flex items-center gap-2">
          <StatusDot size="sm" colorRole={current || role !== 'success' ? role : 'neutral'} pulse={current && role === 'success'} />
          <span className="text-sm">{meta.status.label}</span>
        </span>
        {stage ? (
          <span
            className={cn(
              'mt-0.5 block text-xs',
              role === 'destructive' ? 'text-destructive' : attention ? 'text-warning-strong' : 'text-muted-foreground',
            )}
          >
            {stage}
          </span>
        ) : null}
      </TableCell>
      <TableCell className="hidden py-2 whitespace-normal md:table-cell">
        <span className="block text-sm" title={doctor?.secondary}>
          {doctor?.label ?? 'Unknown doctor'}
        </span>
        {row.department ? <span className="text-muted-foreground block text-xs">{row.department.name ?? row.department.code}</span> : null}
      </TableCell>
      <TableCell className="hidden py-2 tabular-nums lg:table-cell">{row.encounterCount}</TableCell>
      <TableCell className="py-2 tabular-nums">{formatStateDuration(now - Date.parse(row.stateSince))}</TableCell>
      <TableCell className={cn('hidden py-2 text-xs sm:table-cell', attention?.kind === 'silent' ? 'text-warning-strong' : 'text-muted-foreground')}>
        {lastSignal(view, now)}
      </TableCell>
    </TableRow>
  );
}

function SessionGroup({ group, views, now, current, onRowLeaving }: { group: LiveGroupKey; views: readonly LiveRowView[]; now: number; current: boolean } & RowFocus) {
  const titleId = useId();
  return (
    <TableBody aria-labelledby={titleId}>
      <TableRow className="hover:bg-transparent">
        <th id={titleId} colSpan={6} scope="rowgroup" className="text-muted-foreground px-2 pt-3 pb-1 text-left text-xs font-medium">
          {LIVE_GROUP_TITLE[group]} <span className="tabular-nums">{views.length}</span>
        </th>
      </TableRow>
      {views.map((view) => (
        <SessionRow key={view.row.id} view={view} now={now} current={current} onRowLeaving={onRowLeaving} />
      ))}
    </TableBody>
  );
}

/** One table, one row per session, grouped. Each row is one link: the keyboard stops once per session. */
export function LiveSessionsTable({
  groups,
  filter,
  now,
  current,
  onRowLeaving,
}: {
  groups: Record<LiveGroupKey, LiveRowView[]>;
  filter: LiveGroupKey | null;
  now: number;
  /** False while paused or disconnected: the data on screen is not this moment's. */
  current: boolean;
} & RowFocus) {
  return (
    <div data-slot="live-sessions-table" tabIndex={-1} className="bg-card focus-visible:ring-ring min-w-0 rounded-md border focus-visible:ring-2 focus-visible:outline-none">
      <Table>
        <caption className="sr-only">Active consultation sessions</caption>
        <TableHeader>
          <TableRow>
            <TableHead>Patient</TableHead>
            <TableHead>Session</TableHead>
            <TableHead className="hidden md:table-cell">Doctor</TableHead>
            <TableHead className="hidden lg:table-cell">Enc.</TableHead>
            <TableHead>In state</TableHead>
            <TableHead className="hidden sm:table-cell">Last signal</TableHead>
          </TableRow>
        </TableHeader>
        {LIVE_GROUPS.filter((group) => (filter === null || filter === group) && groups[group].length > 0).map((group) => (
          <SessionGroup key={group} group={group} views={groups[group]} now={now} current={current} onRowLeaving={onRowLeaving} />
        ))}
      </Table>
    </div>
  );
}
