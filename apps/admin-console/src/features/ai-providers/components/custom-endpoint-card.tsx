'use client';

import { useId, useRef, useState } from 'react';
import { IconPencil, IconStar, IconTestPipe, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { useDeleteProviderConnection, useProviderConnection, usePutProviderConnection, useTestProviderConnection } from '../api/hooks';
import { authModeOf, connectionIsDefault, connectionSlugOf, gatewayErrorCode, type ProviderConnection, type ProviderService } from '../api/types';
import { ConnectionModelsEditor } from './connection-models-editor';
import { SELF_HOST_SERVICE_LABEL } from './self-host-labels';

/**
 * TASK-1150 AC-35/37 — one of the tenant's own custom endpoints, for ONE service.
 *
 * An endpoint is a connection per service (the form writes one for each ticked), so this card is the
 * endpoint as the current service tab sees it: where it is, how it authenticates, what it is called,
 * and the models it serves for that service. Remove acts on this service only, which is also the only
 * way to stop serving one — the form adds services, it does not take them away.
 *
 * "Default" is the gateway's multiplicity rule (every provider keeps exactly one default connection),
 * not a routing choice: nothing resolves through it here. It surfaces only because the gateway
 * refuses to remove the default while siblings remain, and "Make default" is the way out of that.
 */
export function CustomEndpointCard({
  service,
  row,
  tenantId,
  siblingCount,
  onEdit,
}: {
  service: ProviderService;
  row: ProviderConnection;
  tenantId?: string;
  /** How many endpoints the tenant holds for this service, this one included. */
  siblingCount: number;
  onEdit: (trigger: HTMLElement) => void;
}) {
  const uid = useId();
  const slug = connectionSlugOf(row);
  const title = row.name?.trim() || slug;
  const detail = useProviderConnection(service, slug, tenantId);
  const probe = useTestProviderConnection();
  const put = usePutProviderConnection();
  const remove = useDeleteProviderConnection({ onRemoved: () => toast.success(`Removed ${title}`) });
  const [confirming, setConfirming] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const removeRef = useRef<HTMLButtonElement>(null);

  const authMode = authModeOf(row);
  const isDefault = connectionIsDefault(row);
  const multiple = siblingCount > 1;

  const result = probe.data;
  const probeText = probe.error
    ? `Could not run the test: ${probe.error.message}`
    : result
      ? !result.ok
        ? `Could not connect: ${result.message}`
        : result.discoveredModels && result.discoveredModels.length > 0
          ? `Reachable. ${result.discoveredModels.length} model${result.discoveredModels.length === 1 ? '' : 's'} listed.`
          : 'Reachable, but this server does not list its models.'
      : null;

  function confirmRemove() {
    setConfirming(false);
    setRefusal(null);
    remove.mutate(
      { service, slug, tenantId },
      {
        onError: (error) =>
          setRefusal(
            gatewayErrorCode(error) === 'CONNECTION_IS_DEFAULT'
              ? 'This is the default endpoint and others remain. Make another endpoint the default first, then remove this one.'
              : error.message,
          ),
      },
    );
  }

  return (
    <article aria-labelledby={`${uid}-title`} className="bg-card text-card-foreground flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={`${uid}-title`} className="text-sm font-medium">
          {title}
        </h4>
        <Badge variant={row.enabled ? 'secondary' : 'outline'}>{row.enabled ? 'Enabled' : 'Off'}</Badge>
        <Badge variant="outline">{authMode === 'none' ? 'No key' : row.hasKey ? 'Bearer token' : 'Bearer token missing'}</Badge>
        {multiple && isDefault ? (
          <Badge variant="outline" className="gap-1">
            <IconStar aria-hidden className="size-3" />
            Default
          </Badge>
        ) : null}
      </div>
      <div className="flex flex-col gap-0.5">
        {row.name?.trim() ? <span className="text-muted-foreground font-mono text-xs">{slug}</span> : null}
        <span className="text-sm break-all">{row.baseUrl}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => probe.mutate({ service, slug, body: {}, tenantId })} disabled={probe.isPending} aria-label={`Test ${title}`}>
          {probe.isPending ? <Spinner /> : <IconTestPipe aria-hidden />}
          Test connection
        </Button>
        <Button variant="outline" size="sm" onClick={(event) => onEdit(event.currentTarget)} aria-label={`Edit ${title}`}>
          <IconPencil aria-hidden />
          Edit
        </Button>
        {multiple && !isDefault ? (
          <Button
            variant="outline"
            size="sm"
            disabled={put.isPending}
            onClick={() =>
              put.mutate(
                { service, slug, body: { isDefault: true }, etag: `"${row.version}"`, tenantId },
                { onSuccess: () => toast.success(`${title} is now the default`), onError: (error) => toast.error(error.message) },
              )
            }
            aria-label={`Make ${title} the default`}
          >
            <IconStar aria-hidden />
            Make default
          </Button>
        ) : null}
        <Button ref={removeRef} variant="ghost" size="sm" onClick={() => setConfirming(true)} disabled={remove.isPending} aria-label={`Remove ${title}`}>
          <IconTrash aria-hidden />
          Remove
        </Button>
      </div>
      {probeText ? (
        <p role="status" aria-label={`Test result for ${title}`} className="text-muted-foreground text-xs">
          {probeText}
        </p>
      ) : null}
      {refusal ? (
        <p role="alert" className="text-destructive text-xs">
          {refusal}
        </p>
      ) : null}

      {detail.isPending ? (
        <div aria-hidden className="flex flex-col gap-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : detail.error ? (
        <p role="alert" className="text-destructive text-xs">
          The models for this endpoint could not be read: {detail.error.message}
        </p>
      ) : (
        <ConnectionModelsEditor
          service={service}
          slug={slug}
          label={title}
          tenantId={tenantId}
          models={detail.data?.data.models ?? []}
          discoveredModels={result?.discoveredModels}
          discoveredCapabilities={result?.discoveredCapabilities}
          listingMissing={Boolean(result?.ok && !(result.discoveredModels && result.discoveredModels.length > 0))}
          selfHost
        />
      )}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        destructive
        title={`Remove ${title}?`}
        description={`This endpoint stops serving ${SELF_HOST_SERVICE_LABEL[service as 'llm'] ?? service}. Its models are withdrawn, and an agent still bound to one fails its next publish. Its other services are not touched.`}
        confirmLabel="Remove endpoint"
        onConfirm={confirmRemove}
      />
    </article>
  );
}
