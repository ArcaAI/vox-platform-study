'use client';

import Link from 'next/link';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatRelativeTime } from '@/shared/format';
import { HOPE_SERVICE_LABEL, hopeServiceHref, hopeStatusKey, useHopeServices, type HopeService } from '../../api/hope-services';
import { providerHref } from '../../model/provider-catalogue';
import { ProviderStatusBadge } from '../shared/provider-badges';
import { ListError } from './built-in-providers-tab';

export const NOT_REPORTED = 'Not reported';

function ModelsCell({ service }: { service: HopeService }) {
  if (service.models.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex flex-col">
      {service.models.map((model) => (
        <span key={model.id} className="font-mono text-sm">
          {model.slug}
        </span>
      ))}
    </span>
  );
}

function ReachedCell({ service }: { service: HopeService }) {
  if (service.reachedThrough) {
    return (
      <Link href={providerHref(service.reachedThrough.slug)} className="underline-offset-4 hover:underline">
        {service.reachedThrough.name}
      </Link>
    );
  }
  // The worker runs no model of its own; every other service without a provider is served by HOPE itself.
  return <span className="text-muted-foreground">{service.models.length === 0 ? '—' : 'HOPE only'}</span>;
}

function SectionSkeleton() {
  return (
    <div role="status" aria-label="Loading HOPE services" className="flex flex-col gap-2">
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}

/**
 * TASK-1168 AC-12 — HOPE's own services above the provider table on Providers › Built-in. The
 * platform view only renders it; the gateway route behind it is super-admin only.
 */
export function HopeServicesSection() {
  const hope = useHopeServices();
  const services = hope.data?.services ?? [];
  return (
    <section aria-labelledby="hope-services-title" className="flex flex-col gap-2">
      <div>
        <h2 id="hope-services-title" className="text-sm font-medium">
          HOPE services
        </h2>
        <p className="text-muted-foreground text-xs">HOPE&rsquo;s own services. Only platform admins see them.</p>
      </div>
      {hope.isPending ? (
        <SectionSkeleton />
      ) : hope.isError ? (
        <ListError title="HOPE services didn’t load" onRetry={() => void hope.refetch()} />
      ) : services.length === 0 ? (
        <p className="text-muted-foreground text-sm">No HOPE service has reported yet.</p>
      ) : (
        <div className="bg-card overflow-x-auto rounded-lg border">
          <Table aria-label="HOPE services" className="[&_td]:whitespace-normal">
            <TableHeader>
              <TableRow>
                <TableHead>Service</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Models it runs</TableHead>
                <TableHead>Reached through</TableHead>
                <TableHead>Last check</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {services.map((service) => (
                <TableRow key={service.id}>
                  <TableCell>
                    <div className="flex flex-col">
                      <Link href={hopeServiceHref(service.id)} className="font-medium underline-offset-4 hover:underline">
                        {HOPE_SERVICE_LABEL[service.id] ?? service.id}
                      </Link>
                      {service.queue ? (
                        <span className="text-muted-foreground text-xs">
                          Queue <span className="font-mono">{service.queue.name}</span>: {service.queue.depth === null ? NOT_REPORTED : service.queue.depth}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <ProviderStatusBadge status={hopeStatusKey(service.status)} />
                      {service.detail ? <span className="text-muted-foreground text-xs">{service.detail}</span> : null}
                    </div>
                  </TableCell>
                  <TableCell>{service.version ?? <span className="text-muted-foreground">{NOT_REPORTED}</span>}</TableCell>
                  <TableCell>
                    <ModelsCell service={service} />
                  </TableCell>
                  <TableCell>
                    <ReachedCell service={service} />
                  </TableCell>
                  <TableCell>{service.checkedAt ? formatRelativeTime(service.checkedAt) : <span className="text-muted-foreground">Never</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
