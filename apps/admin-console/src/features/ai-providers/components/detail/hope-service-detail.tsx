'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { formatDateTime, formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { ErrorState } from '@/shared/state/error-state';
import { HOPE_SERVICE_LABEL, hopeStatusKey, useHopeServices, useRefreshHopeServices, type HopeService, type HopeServiceId } from '../../api/hope-services';
import { providerHref } from '../../model/provider-catalogue';
import { ProviderStatusBadge } from '../shared/provider-badges';
import { GuardrailConfigurationPanel, NlpModelHealthPanel, ReadinessPanel } from './hope-service-panels';

const NOT_REPORTED = 'Not reported';

function NotReported() {
  return <span className="text-muted-foreground">{NOT_REPORTED}</span>;
}

function lastCheck(checkedAt: string | null): ReactNode {
  if (!checkedAt) return <span className="text-muted-foreground">Never</span>;
  return `${formatDateTime(checkedAt)} · ${formatRelativeTime(checkedAt)}`;
}

function formatAge(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

function Card({ id, title, children, footer }: { id: string; title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <section aria-labelledby={id} className="bg-card flex flex-col gap-2 rounded-lg border p-4">
      <h2 id={id} className="text-sm font-medium">
        {title}
      </h2>
      <dl className="flex flex-col divide-y text-sm">{children}</dl>
      {footer}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

function HealthRows({ service }: { service: HopeService }) {
  return (
    <>
      <Row label="Status">
        <ProviderStatusBadge status={hopeStatusKey(service.status)} />
      </Row>
      <Row label="Version">{service.version ?? <NotReported />}</Row>
      <Row label="Last check">{lastCheck(service.checkedAt)}</Row>
    </>
  );
}

/** Degraded, unreachable or never checked: what the operator needs to read first (board `-States`). */
function StateBanner({ service }: { service: HopeService }) {
  if (service.status === 'HEALTHY') return null;
  const text = service.status === 'NOT_CHECKED' ? 'No check yet. Refresh to run one.' : service.detail;
  return (
    <div role="status" aria-label="Service state" className="bg-muted flex flex-wrap items-center gap-3 rounded-md px-4 py-2 text-sm">
      <ProviderStatusBadge status={hopeStatusKey(service.status)} />
      {text ? <span className="min-w-0 flex-1">{text}</span> : null}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div role="status" aria-label="Loading the service" className="flex flex-col gap-4">
      <Skeleton className="h-8 w-56" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    </div>
  );
}

/**
 * TASK-1168 AC-13 — one HOPE service (`/ai-providers/hope/<id>`, platform admins only; the
 * `(global)` route group 404s anyone else). Overview: health, version, last check, Refresh, and on
 * Speech-to-text the worker and its queue. Models: the registered models the service runs.
 */
export function HopeServiceDetail({ id, initialTab }: { id: Exclude<HopeServiceId, 'stt-worker'>; initialTab?: string }) {
  const hope = useHopeServices();
  const refresh = useRefreshHopeServices();
  const tabs = ['overview', 'models', ...(id === 'guardrail' ? ['configuration'] : []), 'readiness'];
  const [tab, setTab] = useState(initialTab && tabs.includes(initialTab) ? initialTab : 'overview');
  const label = HOPE_SERVICE_LABEL[id];
  const service = hope.data?.services.find((entry) => entry.id === id);
  const worker = id === 'stt' ? hope.data?.services.find((entry) => entry.id === 'stt-worker') : undefined;

  function runRefresh() {
    refresh.mutate(undefined, {
      onSuccess: () => toast.success(`Checked ${label}.`),
      onError: (error) => toast.error(`The check didn’t run. ${error.message}`),
    });
  }

  if (hope.isPending) return <DetailSkeleton />;
  if (hope.isError) return <ErrorState title={`Couldn’t load ${label}`} error={hope.error} onRetry={() => void hope.refetch()} />;

  return (
    <Tabs value={tab} onValueChange={setTab} className="contents">
      <ScreenTemplate
        header={
          <PageHeader
            title={label}
            meta={
              service ? (
                <>
                  <ProviderStatusBadge status={hopeStatusKey(service.status)} />
                  <span>
                    HOPE service · Version {service.version ?? NOT_REPORTED} · Last check {service.checkedAt ? formatRelativeTime(service.checkedAt) : 'never'}
                  </span>
                </>
              ) : (
                <span>HOPE service</span>
              )
            }
            actions={
              <Button variant="outline" size="sm" onClick={runRefresh} disabled={refresh.isPending}>
                {refresh.isPending ? <Spinner /> : null}
                Refresh
              </Button>
            }
          />
        }
        statusBanner={service ? <StateBanner service={service} /> : undefined}
        tabs={
          <TabsList variant="line">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="models">
              Models <span className="text-muted-foreground ml-1 tabular-nums">{service?.models.length ?? 0}</span>
            </TabsTrigger>
            {id === 'guardrail' ? <TabsTrigger value="configuration">Configuration</TabsTrigger> : null}
            <TabsTrigger value="readiness">Readiness</TabsTrigger>
          </TabsList>
        }
        footer={<StatusFooter start={<span>HOPE service · Read-only · Platform admins only</span>} />}
      >
        {!service ? (
          <p className="text-muted-foreground text-sm">{label} has not reported to HOPE yet. Refresh to run a check.</p>
        ) : (
          <>
            <TabsContent value="overview" className="grid gap-4 lg:grid-cols-2">
              <Card id="hope-service-card" title="Service">
                <HealthRows service={service} />
              </Card>
              {worker ? (
                <Card id="hope-worker-card" title="Worker">
                  <HealthRows service={worker} />
                  {worker.queue ? (
                    <>
                      <Row label="Worker queue">
                        <span className="font-mono">{worker.queue.name}</span>
                      </Row>
                      <Row label="Jobs waiting">{worker.queue.depth ?? <NotReported />}</Row>
                      <Row label="Oldest job">{worker.queue.oldestAgeMs === null ? <NotReported /> : formatAge(worker.queue.oldestAgeMs)}</Row>
                    </>
                  ) : null}
                </Card>
              ) : null}
              <Card
                id="hope-reached-card"
                title="Reached through"
                footer={
                  service.reachedThrough ? (
                    <div>
                      <Button asChild variant="outline" size="sm">
                        <Link href={providerHref(service.reachedThrough.slug)}>Open {service.reachedThrough.name}</Link>
                      </Button>
                    </div>
                  ) : null
                }
              >
                <Row label="Provider">{service.reachedThrough?.name ?? 'HOPE only'}</Row>
              </Card>
            </TabsContent>
            <TabsContent value="models" className="flex flex-col gap-2">
              {id === 'nlp' ? <NlpModelHealthPanel /> : null}
              {service.models.length === 0 ? (
                <p className="text-muted-foreground text-sm">{label} runs no registered model.</p>
              ) : (
                <div className="bg-card overflow-x-auto rounded-lg border">
                  <Table aria-label={`Models ${label} runs`}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Model</TableHead>
                        <TableHead>Name</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {service.models.map((model) => (
                        <TableRow key={model.id}>
                          <TableCell className="font-mono">{model.slug}</TableCell>
                          <TableCell>{model.name ?? <span className="text-muted-foreground">—</span>}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              <div>
                <Button asChild variant="outline" size="sm">
                  <Link href="/ai-models">Open Model registry</Link>
                </Button>
              </div>
            </TabsContent>
            {id === 'guardrail' ? (
              <TabsContent value="configuration">
                <GuardrailConfigurationPanel />
              </TabsContent>
            ) : null}
            <TabsContent value="readiness">
              <ReadinessPanel service={service} />
            </TabsContent>
          </>
        )}
      </ScreenTemplate>
    </Tabs>
  );
}
