'use client';

import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { StatusBadge, type StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { MODEL_CATALOGUE_QUERY_KEY, useModelCatalogue } from '@/shared/catalog/hooks';
import { formatRelativeTime } from '@/shared/format';
import { providerConnectionKeys } from '../../api/keys';
import { discoverProviderModels, registerModelsFromProvider } from '../../api/provider-plane';
import { TENANT_SELF_HOST_PROVIDER_ID, type ProviderService } from '../../api/types';
import { capabilityLabel, requiresContextLength, type ProviderGroup } from '../../model/provider-catalogue';
import { modelIdKind, registerEntriesByService, picksProblem, type ModelPick } from '../../model/register-provider';

type ModelStatus = 'available' | 'missing' | 'discovered';

const MODEL_STATUS: Record<ModelStatus, { label: string; role: StatusColorRole; help: string }> = {
  available: { label: 'Available', role: 'success', help: 'Registered and served.' },
  discovered: { label: 'Discovered', role: 'neutral', help: 'On the provider, not registered. HOPE sends it no requests.' },
  missing: { label: 'Missing on provider', role: 'warning', help: 'Registered, but the provider no longer lists it. Requests go to the next candidate.' },
};

interface ModelLine {
  id: string;
  service: ProviderService;
  connectionId: string;
  status: ModelStatus;
  /** The registry row id, when registered. */
  modelId?: string;
}

/** The Models tab (board `AIProviders-Detail-Models`): what the provider serves, and registering what it lists. */
export function ProviderModelsTab({ group, tenantId }: { group: ProviderGroup; tenantId: string }) {
  const queryClient = useQueryClient();
  const results = useQueries({
    queries: group.rows.map((row) => ({
      queryKey: providerConnectionKeys.discover(row.service, group.slug, tenantId),
      queryFn: () => discoverProviderModels(row.service, group.slug, tenantId),
      staleTime: 0,
    })),
  });
  const catalogue = useModelCatalogue();
  /** The context window each registered model declares (the catalogue carries `capabilities.contextLength`). */
  const contextByModelId = useMemo(() => {
    const map = new Map<string, number>();
    for (const model of (catalogue.data?.models ?? []) as { id: string; capabilities?: { contextLength?: number } }[]) {
      const length = model.capabilities?.contextLength;
      if (typeof length === 'number' && length > 0) map.set(model.id, length);
    }
    return map;
  }, [catalogue.data]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [contexts, setContexts] = useState<Record<string, string>>({});
  const [registering, setRegistering] = useState(false);

  const lines = useMemo<ModelLine[]>(
    () =>
      results.flatMap((result) =>
        (result.data?.models ?? []).map((model) => ({
          id: model.id,
          service: (result.data?.service ?? 'llm') as ProviderService,
          connectionId: result.data?.connectionId ?? '',
          status: model.status === 'discovered' ? 'discovered' : model.listed ? 'available' : 'missing',
          modelId: model.modelId,
        })),
      ),
    [results],
  );

  // Same rule as the register wizard (F-8): unusable discovered ids are hidden, embeddings are provided by HOPE.
  // A registered row always shows, whatever its id looks like.
  const visibleLines = lines.filter((line) => line.status !== 'discovered' || modelIdKind(line.id) !== 'malformed');
  const hiddenCount = lines.length - visibleLines.length;
  const isHopeEmbedding = (line: ModelLine) => modelIdKind(line.id) === 'embeddings';
  const registrable = group.provider === TENANT_SELF_HOST_PROVIDER_ID;
  const failed = results.find((result) => result.isError);
  const unanswered = results.find((result) => result.data && !result.data.ok);
  const loading = results.some((result) => result.isLoading);
  const readAt = results.map((result) => result.dataUpdatedAt).filter(Boolean).sort().at(-1);
  const key = (line: Pick<ModelLine, 'service' | 'id'>) => `${line.service}\u0000${line.id}`;
  const picks: ModelPick[] = lines
    .filter((line) => line.status === 'discovered' && modelIdKind(line.id) === 'model')
    .map((line) => ({ wireModelId: line.id, selected: Boolean(selected[key(line)]), service: line.service, contextLength: contexts[key(line)] ?? '' }));
  const selectedCount = picks.filter((pick) => pick.selected).length;
  const problem = picksProblem(group.providerType, picks);

  async function register() {
    setRegistering(true);
    let registered = 0;
    for (const [service, models] of registerEntriesByService(picks, [])) {
      const connectionId = lines.find((line) => line.service === service)?.connectionId ?? group.rows.find((row) => row.service === service)?.id;
      if (!connectionId) continue;
      try {
        registered += (await registerModelsFromProvider({ connectionId, models })).models.length;
      } catch (error) {
        toast.error(`Couldn’t register ${models.map((model) => model.wireModelId).join(', ')}. ${error instanceof Error ? error.message : ''}`);
      }
    }
    setRegistering(false);
    setSelected({});
    if (registered > 0) toast.success(`${registered} ${registered === 1 ? 'model is' : 'models are'} registered.`);
    void queryClient.invalidateQueries({ queryKey: providerConnectionKeys.tenant(tenantId) });
    void queryClient.invalidateQueries({ queryKey: MODEL_CATALOGUE_QUERY_KEY });
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-sm">Models this provider serves. Discovered models are on the provider, but HOPE sends them no requests until you register them.</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs">{readAt ? `Last read from /v1/models ${formatRelativeTime(new Date(readAt))}` : 'Reading /v1/models…'}</span>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => results.forEach((result) => void result.refetch())}>
            Discover again
          </Button>
          {registrable ? (
            <Button size="sm" disabled={selectedCount === 0 || problem !== null || registering} onClick={() => void register()}>
              {registering ? <Spinner /> : null}
              Register {selectedCount} {selectedCount === 1 ? 'model' : 'models'}
            </Button>
          ) : null}
        </div>
      </div>
      {problem && selectedCount > 0 ? <p className="text-muted-foreground text-xs">{problem}</p> : null}
      {!registrable ? (
        <p role="note" className="bg-muted rounded-md p-3 text-sm">
          Models of this provider are registered one by one in Model registry.
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="bg-destructive/10 rounded-md p-3 text-sm">
          The model list didn’t load. {failed.error instanceof Error ? failed.error.message : ''}
        </p>
      ) : unanswered?.data ? (
        <p role="alert" className="bg-warning/10 rounded-md p-3 text-sm">
          The provider didn’t answer: {unanswered.data.message}
        </p>
      ) : null}

      {hiddenCount > 0 ? (
        <p className="text-muted-foreground text-xs">
          {hiddenCount} {hiddenCount === 1 ? 'id' : 'ids'} hidden: the provider listed {hiddenCount === 1 ? 'it' : 'them'} with a name that cannot be used.
        </p>
      ) : null}

      {loading && lines.length === 0 ? (
        <div className="flex flex-col gap-2" aria-hidden>
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
      ) : visibleLines.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-center text-sm">No models are listed or registered on this provider.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table aria-label="Models on this provider">
            <TableHeader>
              <TableRow>
                {registrable ? <TableHead>Select</TableHead> : null}
                <TableHead>Model</TableHead>
                <TableHead>Capability</TableHead>
                <TableHead>Context length</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleLines.map((line) => {
                const embedding = isHopeEmbedding(line);
                const discovered = line.status === 'discovered' && !embedding;
                return (
                  <TableRow key={key(line)}>
                    {registrable ? (
                      <TableCell>
                        {discovered ? (
                          <Checkbox aria-label={`Select ${line.id}`} checked={Boolean(selected[key(line)])} onCheckedChange={(checked) => setSelected((current) => ({ ...current, [key(line)]: checked === true }))} />
                        ) : null}
                      </TableCell>
                    ) : null}
                    <TableCell className="font-mono text-xs">{line.id}</TableCell>
                    <TableCell>{embedding ? 'Embeddings' : capabilityLabel(line.service)}</TableCell>
                    <TableCell>
                      {discovered && registrable ? (
                        <Input
                          aria-label={`Context length for ${line.id}`}
                          inputMode="numeric"
                          className="w-28"
                          placeholder={requiresContextLength(group.providerType) ? 'Required' : 'Optional'}
                          value={contexts[key(line)] ?? ''}
                          onChange={(event) => setContexts((current) => ({ ...current, [key(line)]: event.target.value }))}
                        />
                      ) : line.modelId && contextByModelId.has(line.modelId) ? (
                        <span>{contextByModelId.get(line.modelId)!.toLocaleString('en-US')}</span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {embedding && line.status === 'discovered' ? (
                        <StatusBadge label="Provided by HOPE" colorRole="neutral" />
                      ) : (
                        <StatusBadge label={MODEL_STATUS[line.status].label} colorRole={MODEL_STATUS[line.status].role} />
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="grid gap-2 rounded-md border p-3 text-xs sm:grid-cols-3">
        {(Object.keys(MODEL_STATUS) as ModelStatus[]).map((status) => (
          <div key={status} className="flex flex-col gap-1">
            <Badge variant="outline" className="w-fit">
              {MODEL_STATUS[status].label}
            </Badge>
            <span className="text-muted-foreground">{MODEL_STATUS[status].help}</span>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">Registered models are built-in for every tenant it is published to (Settings), unless limited to plans in Model registry. Tenant admins can switch a model off for their own tenant.</p>
    </div>
  );
}
