'use client';

import { Fragment, useState } from 'react';
import { IconChevronRight } from '@tabler/icons-react';
import { parseAsString, useQueryState, useQueryStates } from 'nuqs';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Progress } from '@arcaai/ui/components/shadcn/progress';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { ErrorBanner, ErrorState } from '@/shared/state/error-state';
import { useModelResidencyServices } from '../../api/services';
import type { ReleaseTarget, ServiceKind, ServiceRow } from '../../api/workspace-types';
import { AttachModelSheet } from '../attach/attach-model-sheet';
import { ReleaseDialog } from '../release/release-dialogs';
import { ServiceSheet } from './service-sheet';
import {
  cardsText,
  concurrencyPercent,
  concurrencyText,
  coresText,
  HEALTH_LABEL,
  HEALTH_TONE,
  healthDetail,
  healthSummary,
  KIND_LABEL,
  loadLimitText,
  loadText,
  recommendationChip,
  replicasText,
  reservedText,
  scalingText,
  usesText,
} from './services-display';

const KINDS: ServiceKind[] = ['model-server', 'service'];
const COLUMNS = 7;

/** Rule 10: header, group rows and body rows in the loaded table's shape. */
function ServicesSkeleton() {
  return (
    <div data-testid="services-skeleton" aria-hidden className="flex flex-col gap-3 rounded-xl border p-4">
      <Skeleton className="h-4 w-80" />
      <Skeleton className="h-8 w-full" />
      {Array.from({ length: 8 }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}

function ServiceTableRow({ row, all, onOpen }: { row: ServiceRow; all: ServiceRow[]; onOpen: (key: string) => void }) {
  const detail = healthDetail(row);
  const cards = cardsText(row);
  const reserved = reservedText(row);
  const cores = coresText(row);
  const uses = usesText(row, all);
  const limit = loadLimitText(row);
  const chip = recommendationChip(row.scaling.recommendation);
  const inFlight = concurrencyText(row);
  const inFlightPct = concurrencyPercent(row);
  return (
    <TableRow data-service={row.key} className="cursor-pointer" onClick={() => onOpen(row.key)}>
      <th scope="row" className="p-2 text-left align-top font-normal">
        <button
          type="button"
          className="focus-visible:ring-ring flex items-center gap-1 rounded-sm text-left font-medium focus-visible:ring-2 focus-visible:outline-hidden"
          onClick={(event) => {
            event.stopPropagation();
            onOpen(row.key);
          }}
        >
          {row.name}
          <IconChevronRight aria-hidden className="text-muted-foreground size-4" />
        </button>
        <span className="text-muted-foreground block font-mono text-xs"> {row.key}</span>
      </th>
      <TableCell className="align-top">
        <Badge variant="outline" className={HEALTH_TONE[row.health]}>
          {HEALTH_LABEL[row.health]}
        </Badge>
        {detail ? <span className="text-muted-foreground block text-xs">{detail}</span> : null}
      </TableCell>
      <TableCell className="text-right align-top font-mono tabular-nums">{replicasText(row)}</TableCell>
      <TableCell className="align-top">
        {cards ? <span className="block">{cards}</span> : null}
        {reserved ? <span className="text-muted-foreground block text-xs">{reserved}</span> : null}
        {cores ? <span className="text-muted-foreground block text-xs">{cores}</span> : null}
        {!cards && !reserved && !cores ? '—' : null}
      </TableCell>
      {/* Wraps within a bound width so a long "Uses …" list never pushes Load and Scaling off a desktop screen. */}
      <TableCell className="max-w-72 align-top whitespace-normal">
        {row.models.map((model) => (
          <span key={model.modelKey} className="block font-mono text-xs">
            {model.modelKey}
          </span>
        ))}
        {uses ? <span className="text-muted-foreground block text-xs">{uses}</span> : null}
        {row.models.length === 0 && !uses ? <span className="text-muted-foreground text-xs">No local models</span> : null}
      </TableCell>
      <TableCell className="text-right align-top">
        {row.load ? <span className="block font-mono tabular-nums">{loadText(row)}</span> : null}
        {limit ? <span className="text-muted-foreground block text-xs">{limit}</span> : null}
        {inFlight ? (
          <span className="mt-1 ml-auto flex w-28 flex-col gap-1">
            <span className="text-muted-foreground text-xs tabular-nums">{inFlight}</span>
            {inFlightPct !== null ? <Progress value={inFlightPct} aria-label={`In flight on ${row.name}`} /> : null}
          </span>
        ) : null}
        {!row.load && !inFlight ? '—' : null}
      </TableCell>
      <TableCell className="align-top">
        <span className="block">{scalingText(row)}</span>
        {chip ? (
          <Badge variant="outline" className="border-warning-strong/50 text-warning-strong">
            {chip}
          </Badge>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

/**
 * Services tab (TASK-1178 AC-3): every built-in inference service and model server from the C-2 read,
 * grouped Model servers then Services in contract order (rows never re-order while values refresh).
 * A row opens the service sheet; the open sheet is in the URL (`?sheet=<key>`) so it can be linked.
 */
export function ServicesTab() {
  const services = useModelResidencyServices();
  const [sheetKey, setSheetKey] = useQueryState('sheet', parseAsString);
  const [, setNavigation] = useQueryStates({ tab: parseAsString, sheet: parseAsString });
  const [releaseTarget, setReleaseTarget] = useState<ReleaseTarget | null>(null);
  const [attachKey, setAttachKey] = useState<string | null>(null);

  if (services.isLoading) return <ServicesSkeleton />;
  if (services.error && !services.data) return <ErrorState error={services.error} onRetry={() => void services.refetch()} />;
  const rows = services.data?.data;
  if (!rows) return null;

  const open = (key: string) => void setSheetKey(key);
  const selected = sheetKey ? (rows.find((row) => row.key === sheetKey) ?? null) : null;

  return (
    <div className="flex flex-col gap-3">
      {services.error ? <ErrorBanner error={services.error} onRetry={() => void services.refetch()} /> : null}
      <p className="text-muted-foreground text-sm">{healthSummary(rows)}</p>
      <div className="bg-card rounded-xl border">
        <Table aria-label="Services">
          <TableHeader>
            <TableRow>
              <TableHead>Service</TableHead>
              <TableHead>Health</TableHead>
              <TableHead className="text-right">Replicas</TableHead>
              <TableHead>Resources</TableHead>
              <TableHead>Models</TableHead>
              <TableHead className="text-right">Load now</TableHead>
              <TableHead>Scaling</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {KINDS.map((kind) => {
              const group = rows.filter((row) => row.kind === kind);
              if (group.length === 0) return null;
              return (
                <Fragment key={kind}>
                  <TableRow data-group={kind} className="bg-muted/40 hover:bg-muted/40">
                    <th scope="row" colSpan={COLUMNS} className="text-muted-foreground p-2 text-left text-xs font-medium">
                      {KIND_LABEL[kind]} <span className="font-mono">{group.length}</span>
                    </th>
                  </TableRow>
                  {group.map((row) => (
                    <ServiceTableRow key={row.key} row={row} all={rows} onOpen={open} />
                  ))}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <p className="text-muted-foreground text-xs">Load is measured over the last 5 min · rows keep their order while values refresh.</p>

      <ServiceSheet
        service={selected}
        services={rows}
        onOpenChange={(next) => {
          if (!next) void setSheetKey(null);
        }}
        onRelease={setReleaseTarget}
        onAttach={setAttachKey}
        onOpenOperations={() => void setNavigation({ tab: 'operations', sheet: null })}
      />
      <ReleaseDialog
        open={releaseTarget !== null}
        onOpenChange={(next) => {
          if (!next) setReleaseTarget(null);
        }}
        target={releaseTarget}
      />
      <AttachModelSheet
        open={attachKey !== null}
        onOpenChange={(next) => {
          if (!next) setAttachKey(null);
        }}
        serviceKey={attachKey}
      />
    </div>
  );
}
