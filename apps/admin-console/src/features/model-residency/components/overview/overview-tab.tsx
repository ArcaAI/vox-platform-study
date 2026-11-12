'use client';

import { useState, type ReactNode } from 'react';
import { IconAlertTriangle, IconServerOff } from '@tabler/icons-react';
import { parseAsString, useQueryStates } from 'nuqs';
import { cn } from '@arcaai/ui';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Progress } from '@arcaai/ui/components/shadcn/progress';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { ToggleGroup, ToggleGroupItem } from '@arcaai/ui/components/shadcn/toggle-group';
import { ErrorBanner, ErrorState } from '@/shared/state/error-state';
import { useModelResidencyCapacity } from '../../api/capacity';
import { useModelResidencyServices } from '../../api/services';
import type { CapacityNode, CapacityResponse, CapacityWindow, ServiceRow } from '../../api/workspace-types';
import { GpuCapacityCard } from './gpu-card';
import {
  allCards,
  busiestServices,
  clockFormat,
  combineSeries,
  deriveOverviewAttention,
  gib,
  hasNoGpuNodes,
  inFlightText,
  instanceCounts,
  integerFormat,
  percent,
  totalRequestsPerMinute,
  type OverviewAttentionItem,
} from './overview-display';
import { Sparkline } from './sparkline';

const WINDOWS: Array<{ value: CapacityWindow; label: string }> = [
  { value: '1h', label: '1 h' },
  { value: '6h', label: '6 h' },
  { value: '24h', label: '24 h' },
];

/** Rule 10: mirrors the loaded layout (tiles, attention, cards, hosts) so nothing jumps when data lands. */
export function OverviewSkeleton() {
  return (
    <div data-testid="overview-skeleton" aria-hidden className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex flex-col gap-2 rounded-xl border p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-7 w-24" />
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-6 w-full" />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-2 rounded-xl border p-4">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
      <Skeleton className="h-5 w-40" />
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="flex flex-col gap-3 rounded-xl border p-4">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-4 w-full" />
            {Array.from({ length: 3 }, (__, line) => (
              <Skeleton key={line} className="h-3 w-3/4" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

interface TileProps {
  label: string;
  value: ReactNode;
  unit?: ReactNode;
  detail: ReactNode;
  series?: number[];
  max?: number;
  muted?: boolean;
}

function KpiTile({ label, value, unit, detail, series, max, muted }: TileProps) {
  return (
    <li aria-label={label} className="bg-card flex min-w-0 flex-col gap-1 rounded-xl border p-4">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className={cn('font-mono text-2xl tabular-nums', muted && 'text-muted-foreground')}>
        {value}
        {unit ? <span className="text-muted-foreground ml-1 text-sm">{unit}</span> : null}
      </span>
      <span className="text-muted-foreground text-xs">{detail}</span>
      {series ? <Sparkline values={series} max={max} /> : <span aria-hidden className="h-6" />}
    </li>
  );
}

function KpiTiles({ capacity, services }: { capacity: CapacityResponse; services: ServiceRow[] | undefined }) {
  const { totals, sources } = capacity;
  const cards = allCards(capacity);
  const gpuUnavailable = sources.gpu === 'unavailable';
  const noGpu = hasNoGpuNodes(capacity);
  const gpuGap = gpuUnavailable ? 'Unavailable' : noGpu ? 'No GPU nodes' : null;
  const hostGap = sources.host === 'unavailable' ? 'Unavailable' : null;
  const cpuPct = percent(totals.cpuUsedCores, totals.cpuTotalCores);
  const hostPct = percent(totals.hostMemUsedMiB, totals.hostMemTotalMiB);
  const instances = services ? instanceCounts(services) : null;

  return (
    <ul aria-label="Capacity totals" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      {gpuGap || totals.gpuMemUsedMiB === null || totals.gpuMemTotalMiB === null ? (
        <KpiTile label="GPU memory" value="—" detail={gpuGap ?? 'Unavailable'} muted />
      ) : (
        <KpiTile
          label="GPU memory"
          value={gib(totals.gpuMemUsedMiB)}
          unit={`/ ${gib(totals.gpuMemTotalMiB)} GiB`}
          detail={`${percent(totals.gpuMemUsedMiB, totals.gpuMemTotalMiB)} % · ${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`}
          series={combineSeries(cards.map((card) => card.series.usedMiB))}
        />
      )}
      {gpuGap || totals.gpuUtilPct === null ? (
        <KpiTile label="GPU busy" value="—" detail={gpuGap ?? 'Unavailable'} muted />
      ) : (
        <KpiTile
          label="GPU busy"
          value={Math.round(totals.gpuUtilPct)}
          unit="%"
          detail="mean of all cards"
          series={combineSeries(
            cards.map((card) => card.series.utilPct),
            'mean',
          )}
          max={100}
        />
      )}
      {hostGap || cpuPct === null ? (
        <KpiTile label="CPU" value="—" detail={hostGap ?? 'Unavailable'} muted />
      ) : (
        <KpiTile
          label="CPU"
          value={cpuPct}
          unit="%"
          detail={`of ${integerFormat.format(totals.cpuTotalCores ?? 0)} cores`}
          series={combineSeries(capacity.nodes.map((node) => node.cpu.series))}
        />
      )}
      {hostGap || totals.hostMemUsedMiB === null || totals.hostMemTotalMiB === null ? (
        <KpiTile label="Host memory" value="—" detail={hostGap ?? 'Unavailable'} muted />
      ) : (
        <KpiTile
          label="Host memory"
          value={gib(totals.hostMemUsedMiB)}
          unit={`/ ${gib(totals.hostMemTotalMiB)} GiB`}
          detail={`${hostPct} %`}
          series={combineSeries(capacity.nodes.map((node) => node.memory.series))}
        />
      )}
      {instances ? (
        <KpiTile
          label="Instances"
          value={instances.ready}
          unit="ready"
          detail={instances.starting > 0 ? `${instances.starting} starting` : 'none starting'}
        />
      ) : (
        <KpiTile label="Instances" value="—" detail="Services not reported" muted />
      )}
      {services ? (
        <KpiTile label="Requests" value={integerFormat.format(totalRequestsPerMinute(services))} unit="/min" detail="all services" />
      ) : (
        <KpiTile label="Requests" value="—" detail="Services not reported" muted />
      )}
    </ul>
  );
}

function AttentionList({
  items,
  onOpenService,
  onPlaceInstance,
}: {
  items: OverviewAttentionItem[];
  onOpenService: (key: string) => void;
  onPlaceInstance?: (cardIndex: number) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="overview-attention-heading" className="bg-card flex flex-col gap-3 rounded-xl border p-4">
      <h3 id="overview-attention-heading" className="flex items-center gap-2 font-medium">
        Needs attention <Badge variant="secondary">{items.length}</Badge>
      </h3>
      <ul className="flex flex-col divide-y">
        {items.map((item) => (
          <li key={item.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0">
            <Badge
              variant="outline"
              className={cn(item.severity === 'critical' ? 'border-destructive/60 text-destructive-strong' : 'border-warning-strong/50 text-warning-strong')}
            >
              {item.severity === 'critical' ? 'Critical' : 'Warning'}
            </Badge>
            <div className="flex min-w-0 flex-1 flex-col">
              <span data-slot="attention-title" className="font-medium">
                {item.title}
              </span>
              <span className="text-muted-foreground text-sm">{item.detail}</span>
            </div>
            {item.serviceKey ? (
              <Button variant="outline" size="sm" onClick={() => onOpenService(item.serviceKey!)}>
                Open service
              </Button>
            ) : null}
            {item.placeCard !== null && onPlaceInstance ? (
              <Button variant="outline" size="sm" onClick={() => onPlaceInstance(item.placeCard!)}>
                Place instance on GPU {item.placeCard}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function nodeSummary(node: CapacityNode): string {
  const parts = [
    node.cpu.totalCores === null ? null : `${integerFormat.format(node.cpu.totalCores)} cores`,
    node.memory.totalMiB === null ? null : `${gib(node.memory.totalMiB)} GiB RAM`,
    node.cards.length === 0 ? 'no GPU' : `${node.cards.length} ${node.cards.length === 1 ? 'GPU' : 'GPUs'}`,
  ];
  return parts.filter(Boolean).join(' · ');
}

function GpuUnavailable({ reason }: { reason: string | null }) {
  return (
    <Alert variant="destructive">
      <IconAlertTriangle aria-hidden />
      <AlertTitle>GPU figures unavailable</AlertTitle>
      <AlertDescription>
        <p>{reason ?? 'Prometheus returned no GPU series.'}</p>
        <p>GPU memory, utilisation and temperature can’t be shown. Host and service figures below are still live.</p>
      </AlertDescription>
    </Alert>
  );
}

function CapacityByNode({
  capacity,
  services,
  onPlaceInstance,
}: {
  capacity: CapacityResponse;
  services: ServiceRow[];
  onPlaceInstance?: (cardIndex: number) => void;
}) {
  const gpuNodes = capacity.nodes.filter((node) => node.cards.length > 0);
  return (
    <section aria-labelledby="overview-nodes-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="overview-nodes-heading" className="font-medium">
          Capacity by node
        </h3>
        <span className="text-muted-foreground text-xs">Used / total · dashed line marks each card’s headroom line</span>
      </div>
      {capacity.sources.gpu === 'unavailable' ? <GpuUnavailable reason={capacity.sources.reason} /> : null}
      {hasNoGpuNodes(capacity) ? (
        <div className="bg-card flex items-start gap-3 rounded-xl border p-4">
          <IconServerOff aria-hidden className="text-muted-foreground mt-0.5 size-5 shrink-0" />
          <div className="flex flex-col gap-1">
            <p className="font-medium">No GPU nodes in this cluster</p>
            <p className="text-muted-foreground text-sm">vLLM needs a GPU node. Services keep running on CPU and send model calls to cloud providers.</p>
          </div>
        </div>
      ) : null}
      {gpuNodes.map((node) => (
        <div key={node.node} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-sm">{node.node}</span>
            <span className="text-muted-foreground text-xs">{nodeSummary(node)}</span>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {node.cards.map((card) => (
              <GpuCapacityCard key={card.uuid} card={card} services={services} onPlaceInstance={onPlaceInstance} />
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

function HostCapacity({ capacity }: { capacity: CapacityResponse }) {
  return (
    <section aria-labelledby="overview-hosts-heading" className="bg-card flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="overview-hosts-heading" className="font-medium">
          CPU &amp; host memory
        </h3>
        <span className="text-muted-foreground text-xs">Per node · measured</span>
      </div>
      <ul className="flex flex-col gap-3">
        {capacity.nodes.map((node) => {
          const cpuPct = percent(node.cpu.usedCores, node.cpu.totalCores);
          const memPct = percent(node.memory.usedMiB, node.memory.totalMiB);
          return (
            <li key={node.node} aria-label={node.node} className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_1fr_1fr] sm:items-center">
              <span className="truncate font-mono text-sm">{node.node}</span>
              <div className="flex flex-col gap-1">
                <span className="text-sm">
                  CPU <span className="font-mono tabular-nums">{cpuPct === null ? '—' : `${cpuPct} %`}</span>
                  {node.cpu.totalCores === null ? null : (
                    <span className="text-muted-foreground"> of {integerFormat.format(node.cpu.totalCores)} cores</span>
                  )}
                </span>
                <Progress value={cpuPct ?? 0} aria-label={`CPU on ${node.node}`} />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-sm">
                  Memory{' '}
                  <span className="font-mono tabular-nums">
                    {node.memory.usedMiB === null || node.memory.totalMiB === null ? '—' : `${gib(node.memory.usedMiB)} / ${gib(node.memory.totalMiB)} GiB`}
                  </span>
                </span>
                <Progress value={memPct ?? 0} aria-label={`Host memory on ${node.node}`} />
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-muted-foreground text-xs">CPU time is measured per service; it cannot be split per model.</p>
    </section>
  );
}

function BusiestNow({ services }: { services: ServiceRow[] }) {
  const busiest = busiestServices(services);
  return (
    <section aria-labelledby="overview-busiest-heading" className="bg-card flex flex-col gap-3 rounded-xl border p-4">
      <h3 id="overview-busiest-heading" className="font-medium">
        Busiest now
      </h3>
      {busiest.length === 0 ? (
        <p className="text-muted-foreground text-sm">No service reports a request rate right now.</p>
      ) : (
        <Table aria-labelledby="overview-busiest-heading">
          <TableHeader>
            <TableRow>
              <TableHead>Service</TableHead>
              <TableHead className="text-right">Load now</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {busiest.map(({ row }) => (
              <TableRow key={row.key}>
                <TableCell>
                  <div className="flex flex-col">
                    <span className="flex items-center gap-2">
                      {row.name}
                      {row.health === 'stale' ? (
                        <Badge variant="outline" className="border-warning-strong/50 text-warning-strong">
                          Stale
                        </Badge>
                      ) : null}
                    </span>
                    {inFlightText(row) ? <span className="text-muted-foreground text-xs">{inFlightText(row)}</span> : null}
                  </div>
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">
                  {row.load!.value} {row.load!.unit}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/**
 * Overview tab (TASK-1178 AC-1, AC-2): six KPI tiles, what needs attention, capacity by node down to
 * each GPU card, CPU and host memory per node and the busiest services. Two reads, both polled every
 * 10 s: C-1 capacity (window 1 h / 6 h / 24 h) and C-2 services. Missing GPU metrics never take the
 * page down — the tab says why and keeps the host and service figures.
 */
export interface OverviewTabProps {
  /** "Place instance here": opens New vLLM instance on that GPU card. Without it the action is not offered. */
  onPlaceInstance?: (cardIndex: number) => void;
}

export function OverviewTab({ onPlaceInstance }: OverviewTabProps = {}) {
  const [range, setRange] = useState<CapacityWindow>('1h');
  const capacity = useModelResidencyCapacity(range);
  const services = useModelResidencyServices();
  const [, setNavigation] = useQueryStates({ tab: parseAsString, sheet: parseAsString });

  if (capacity.isLoading) return <OverviewSkeleton />;
  if (capacity.error && !capacity.data) return <ErrorState error={capacity.error} onRetry={() => void capacity.refetch()} />;
  const data = capacity.data;
  if (!data) return null;

  const rows = services.data?.data;
  const attention = deriveOverviewAttention(data, rows ?? []);

  return (
    <div className="flex flex-col gap-4">
      {capacity.error ? <ErrorBanner error={capacity.error} onRetry={() => void capacity.refetch()} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground text-sm">Observed {clockFormat.format(new Date(data.observedAt))}</span>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="Time window"
          value={range}
          onValueChange={(next) => {
            if (next) setRange(next as CapacityWindow);
          }}
        >
          {WINDOWS.map((option) => (
            <ToggleGroupItem key={option.value} value={option.value}>
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <KpiTiles capacity={data} services={rows} />
      <AttentionList items={attention} onOpenService={(key) => void setNavigation({ tab: 'services', sheet: key })} onPlaceInstance={onPlaceInstance} />
      <CapacityByNode capacity={data} services={rows ?? []} onPlaceInstance={onPlaceInstance} />
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <HostCapacity capacity={data} />
        {rows ? <BusiestNow services={rows} /> : null}
      </div>
    </div>
  );
}
