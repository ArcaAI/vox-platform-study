'use client';

import Link from 'next/link';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { useId } from 'react';
import { useModelCatalogue } from '@/shared/catalog/hooks';
import { humanizeEnum } from './model-meta';
import { TASK_REASON_TEXT } from './tenant-model-reasons';

/**
 * TASK-1150 — the models this tenant declared on its own connections. The registry grids below read
 * only the platform tier, and they offer actions a tenant row must not have, so these sit beside
 * them. The tenant catalogue is the one read that holds both tiers for the caller's tenant; with no
 * tenant in context it holds no tenant rows, and this renders nothing.
 */
export function TenantModelsPanel() {
  const uid = useId();
  const { data, error } = useModelCatalogue();

  if (error) {
    return (
      <p className="text-destructive shrink-0 px-1 text-xs" role="alert">
        Could not load your tenant&apos;s own models. The platform catalogue below is unaffected.
      </p>
    );
  }

  const connections = new Map((data?.providers ?? []).filter((provider) => provider.group === 'byo').map((provider) => [provider.id, provider]));
  const models = (data?.models ?? []).filter((model) => connections.has(model.providerId));
  if (models.length === 0) return null;

  return (
    <section aria-labelledby={`${uid}-title`} className="flex shrink-0 flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col">
          <h2 id={`${uid}-title`} className="text-sm font-medium">
            Your tenant&apos;s own models ({models.length})
          </h2>
          <p className="text-muted-foreground text-xs">
            Served by this tenant&apos;s own connections, so agents here can bind them. Other tenants never see them.
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href="/ai-providers">Manage on AI providers</Link>
        </Button>
      </div>
      <div className="max-h-48 overflow-y-auto" tabIndex={0} role="group" aria-labelledby={`${uid}-title`}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Model</TableHead>
              <TableHead>Model id</TableHead>
              <TableHead>Task</TableHead>
              <TableHead>Connection</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {models.map((model) => {
              const connection = connections.get(model.providerId);
              return (
                <TableRow key={model.id}>
                  <TableCell className="font-medium">{model.name}</TableCell>
                  <TableCell className="font-mono text-xs">{model.providerModelId ?? '—'}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{humanizeEnum(model.taskType)}</Badge>
                  </TableCell>
                  <TableCell>{connection?.connectionName || connection?.connectionSlug || connection?.name}</TableCell>
                  <TableCell>{model.providerClass === 'tenant-self-host' ? 'Self-hosted' : 'Cloud'}</TableCell>
                  <TableCell>
                    {model.usable ? <Badge variant="outline">Usable</Badge> : <span className="text-xs">{model.unusableReason ? (TASK_REASON_TEXT[model.unusableReason] ?? model.unusableReason) : 'Not usable'}</span>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
