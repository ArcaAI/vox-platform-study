'use client';

import Link from 'next/link';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { ErrorState } from '@/shared/state/error-state';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { StatusBadge } from '@/shared/ai-platform/badges';
import { formatLatency, formatPercent } from '@/shared/ai-platform/format';
import { formatDateTime, formatNumber } from '@/shared/format';
import { useModel } from '../api/hooks';
import { useAvailabilityImpact, useModelUsage7d } from '../api/platform-hooks';
import { availabilityLabel } from '../api/platform-models';
import type { AiModel } from '../api/types';
import { AVAILABILITY_META } from './availability-badge';
import { LIFECYCLE_META } from './lifecycle-badge';
import { DEPLOYMENT_KIND_LABELS, TASK_KIND_LABELS, humanizeEnum } from './model-meta';

export interface ModelDetailActions {
  onEdit: (model: AiModel) => void;
  onChangeAvailability: (model: AiModel) => void;
  onUnregister: (model: AiModel) => void;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] items-baseline gap-3 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col rounded-md border p-3">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="text-lg font-semibold">{value}</span>
    </div>
  );
}

function Usage({ model }: { model: AiModel }) {
  const usage = useModelUsage7d(model.wireModelId ?? model.slug);
  if (usage.isPending) {
    return (
      <div role="status" aria-label="Loading usage" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-16 w-full" />
        ))}
      </div>
    );
  }
  if (usage.isError) return <p className="text-muted-foreground text-sm">Usage is not available right now.</p>;
  const data = usage.data;
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Attempts" value={formatNumber(data.attempts)} />
        <Tile label="Failed" value={formatPercent(data.failurePct)} />
        <Tile label="p95 latency" value={formatLatency(data.p95LatencyMs)} />
        <Tile label="As a fallback" value={formatNumber(data.fallbackServed)} />
      </div>
      <Link className="text-sm underline" href={`/ai-activity?model=${encodeURIComponent(model.wireModelId ?? model.slug)}`}>
        Open in Inference activity
      </Link>
    </div>
  );
}

/**
 * The registry's detail drawer: what the model is, who serves it, who can use it, where it is the default, and how it has
 * been doing. Editing, limiting availability and unregistering are separate surfaces that open from here.
 */
export function ModelDetailDrawer({
  modelId,
  open,
  onOpenChange,
  actions,
}: {
  modelId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: ModelDetailActions;
}) {
  const query = useModel(open && modelId ? modelId : '');
  const model = query.data?.data ?? null;
  // The registry list does not carry the plan limit, so read today's setting from the dry run (it writes nothing).
  const limitRead = useAvailabilityImpact(model && model.limitedToPlans === undefined ? model.id : null, []);
  const limitedToPlans = model?.limitedToPlans ?? limitRead.data?.previousLimitedToPlans;
  const availability = model ? AVAILABILITY_META[model.availability] : null;
  const lifecycle = model?.lifecycle ? LIFECYCLE_META[model.lifecycle.status] : null;

  return (
    <DetailDrawer
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={model?.name ?? 'Model'}
      badges={availability ? <StatusBadge tone={model?.availability === 'AVAILABLE' ? 'ok' : model?.availability === 'MISSING' ? 'warn' : 'neutral'}>{availability.label}</StatusBadge> : null}
      meta={
        model ? (
          <span>
            {humanizeEnum(model.taskType)} · {model.servedBy} · {DEPLOYMENT_KIND_LABELS[model.deploymentKind]}
          </span>
        ) : null
      }
      footer={
        model ? (
          <div className="flex w-full items-center justify-between gap-2">
            <Button type="button" variant="outline" className="text-destructive" onClick={() => actions.onUnregister(model)}>
              Unregister
            </Button>
            <Button type="button" onClick={() => actions.onEdit(model)}>
              Edit
            </Button>
          </div>
        ) : null
      }
    >
      {query.isPending ? (
        <div role="status" aria-label="Loading model" className="flex flex-col gap-3">
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : query.error || !model ? (
        <ErrorState error={query.error ?? new Error('This model is not in the registry.')} onRetry={() => void query.refetch()} />
      ) : (
        <div className="flex flex-col gap-6">
          <section aria-labelledby="model-detail-model" className="flex flex-col gap-2">
            <h3 id="model-detail-model" className="text-sm font-medium">
              Model
            </h3>
            <dl className="flex flex-col gap-2">
              <Row label="Capability">{humanizeEnum(model.taskType)}</Row>
              <Row label="Served by">
                <Link className="underline" href="/ai-providers">
                  {model.provider ?? model.servedBy}
                </Link>
              </Row>
              <Row label="Model id on provider">
                <span className="font-mono">{model.wireModelId ?? model.slug}</span>
              </Row>
              {typeof model.contextLength === 'number' ? <Row label="Context length">{formatNumber(model.contextLength)} tokens</Row> : null}
              <Row label="Billing">{model.deploymentKind === 'SELF_HOSTED' ? 'Self-hosted · billed to each tenant per use' : 'Cloud · billed through the vendor account'}</Row>
              <Row label="Registered">{formatDateTime(model.createdAt, 'date')}</Row>
            </dl>
          </section>

          <section aria-labelledby="model-detail-availability" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 id="model-detail-availability" className="text-sm font-medium">
                Availability
              </h3>
              <Button type="button" variant="outline" size="sm" onClick={() => actions.onChangeAvailability(model)}>
                Change
              </Button>
            </div>
            <p className="text-sm">{limitedToPlans ? availabilityLabel(limitedToPlans) : limitRead.isPending ? 'Reading who can use this model…' : 'Who can use this model could not be read. Open Change to see it.'}</p>
          </section>

          <section aria-labelledby="model-detail-defaults" className="flex flex-col gap-2">
            <h3 id="model-detail-defaults" className="text-sm font-medium">
              Task defaults that use it
            </h3>
            {model.isPlatformDefaultFor.length === 0 ? (
              <p className="text-muted-foreground text-sm">It is not the default for any task.</p>
            ) : (
              <table aria-label="Task defaults that use this model" className="text-sm">
                <thead>
                  <tr className="text-muted-foreground text-left text-xs">
                    <th className="pb-1 font-medium">Task</th>
                    <th className="pb-1 font-medium">Tier</th>
                  </tr>
                </thead>
                <tbody>
                  {model.isPlatformDefaultFor.map((task) => (
                    <tr key={task}>
                      <td>
                        <Link className="underline" href="/task-defaults">
                          {TASK_KIND_LABELS[task] ?? task}
                        </Link>
                      </td>
                      <td>Platform default</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section aria-labelledby="model-detail-residency" className="flex items-center justify-between gap-2">
            <div className="flex flex-col gap-1">
              <h3 id="model-detail-residency" className="text-sm font-medium">
                Residency
              </h3>
              <p className="text-muted-foreground text-sm">{lifecycle ? lifecycle.label : 'No residency reported'}</p>
            </div>
            <Button asChild variant="outline" size="sm">
              <Link href="/model-residency">Open in Model residency</Link>
            </Button>
          </section>

          <section aria-labelledby="model-detail-usage" className="flex flex-col gap-2">
            <h3 id="model-detail-usage" className="text-sm font-medium">
              Usage, last 7 days
            </h3>
            <Usage model={model} />
          </section>

          <section aria-labelledby="model-detail-switched-off" className="flex flex-col gap-1">
            <h3 id="model-detail-switched-off" className="text-sm font-medium">
              Tenants that switched it off
            </h3>
            <p className="text-muted-foreground text-sm">
              The platform does not report these yet. A tenant that switches this model off sees it as Off in its own Models list.
            </p>
          </section>
        </div>
      )}
    </DetailDrawer>
  );
}
