'use client';

import { useId, useMemo, useState } from 'react';
import { IconCpu, IconFilterOff } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { StatusBadge, type StatusTone } from '@/shared/ai-platform/badges';
import { useAiScope } from '@/shared/ai-platform/use-ai-scope';
import { useModelCatalogue, type CatalogueModel, type CatalogueProvider } from '@/shared/catalog';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { ErrorState } from '@/shared/state/error-state';
import { EmptyState } from '@/shared/state/empty-state';
import { useSetTenantOptOut, useTenantOptOuts } from '../api/platform-hooks';
import { TASK_REASON_TEXT } from './tenant-model-reasons';
import { TenantModelsPanel } from './tenant-models-panel';
import { humanizeEnum } from './model-meta';

/** The catalogue rows carry the two W2 flags; the shared type predates them. */
export type TenantCatalogueModel = CatalogueModel & { notInPlan?: boolean; optedOut?: boolean };

const CAPABILITY_LABEL: Record<string, string> = {
  TEXT_GENERATION: 'LLM',
  AUTOMATIC_SPEECH_RECOGNITION: 'Speech-to-text',
  TEXT_TO_SPEECH: 'Text-to-speech',
  FEATURE_EXTRACTION: 'Embeddings',
};

export function capabilityLabel(taskType: string): string {
  return CAPABILITY_LABEL[taskType] ?? humanizeEnum(taskType);
}

/** HOPE always chooses the embeddings model for search, so a hospital cannot switch it off. */
function isManagedByHope(model: CatalogueModel): boolean {
  return model.taskType === 'FEATURE_EXTRACTION';
}

type RowState =
  | { kind: 'available'; tone: StatusTone; label: string; note: string | null }
  | { kind: 'not-in-plan'; tone: StatusTone; label: string; note: string }
  | { kind: 'off'; tone: StatusTone; label: string; note: string; byProvider: boolean }
  | { kind: 'unusable'; tone: StatusTone; label: string; note: string };

/** One status per row, with the words that explain it. Never colour alone. */
export function rowStateOf(model: TenantCatalogueModel, modelLevelOptOut: boolean): RowState {
  if (model.notInPlan) return { kind: 'not-in-plan', tone: 'neutral', label: 'Not in your plan', note: 'Your plan does not include this model.' };
  if (model.optedOut) {
    return {
      kind: 'off',
      tone: 'neutral',
      label: 'Off',
      note: modelLevelOptOut ? 'Switched off for your hospital.' : 'Switched off with its provider.',
      byProvider: !modelLevelOptOut,
    };
  }
  if (!model.usable) {
    const reason = model.unusableReason ?? 'unavailable';
    return { kind: 'unusable', tone: 'warn', label: reason === 'spend-cap-reached' ? 'Spend cap reached' : 'Unavailable', note: TASK_REASON_TEXT[reason] ?? reason };
  }
  return { kind: 'available', tone: 'ok', label: 'Available', note: null };
}

function UseSwitch({
  model,
  tenantLabel,
  state,
  readOnlyReason,
}: {
  model: TenantCatalogueModel;
  tenantLabel: string;
  state: RowState;
  readOnlyReason: string | null;
}) {
  const mutation = useSetTenantOptOut();
  const hopeManaged = isManagedByHope(model);
  const disabledReason =
    state.kind === 'not-in-plan'
      ? 'Not in your plan'
      : hopeManaged
        ? 'Always managed by HOPE'
        : state.kind === 'off' && state.byProvider
          ? 'Turn its provider back on in Providers'
          : readOnlyReason;
  const on = state.kind !== 'off' && state.kind !== 'not-in-plan';

  function change(next: boolean) {
    mutation.mutate(
      { modelId: model.id, optedOut: !next },
      {
        onSuccess: () => toast.success(next ? `${model.name} is on for ${tenantLabel}` : `${model.name} is off for ${tenantLabel}`),
        onError: (error) => toast.error(error.message),
      },
    );
  }

  return (
    <span className="flex items-center gap-2">
      <Switch
        checked={on}
        disabled={disabledReason !== null || mutation.isPending}
        onCheckedChange={change}
        aria-label={`Use ${model.name} for ${tenantLabel}`}
      />
      <span className="text-xs">{disabledReason ?? (on ? 'On' : 'Off')}</span>
    </span>
  );
}

/**
 * /ai-models for a tenant admin (label "Models", D-3): the built-in models with a switch that stops THIS tenant
 * using one (every candidate, fallbacks included), a "Not in your plan" row shown disabled with its reason, and
 * "Your models" on the tenant's own endpoints.
 */
export function TenantModelsScreen() {
  const uid = useId();
  const scope = useAiScope();
  const catalogue = useModelCatalogue();
  const optOuts = useTenantOptOuts();
  const [search, setSearch] = useState('');
  const [capability, setCapability] = useState('all');

  const providers = useMemo(() => new Map((catalogue.data?.providers ?? []).map((provider) => [provider.id, provider as CatalogueProvider])), [catalogue.data]);
  const builtIn = useMemo(
    () => ((catalogue.data?.models ?? []) as TenantCatalogueModel[]).filter((model) => providers.get(model.providerId)?.group === 'hope'),
    [catalogue.data, providers],
  );
  const modelLevel = useMemo(() => new Set((optOuts.data ?? []).filter((row) => row.optedOut && row.modelId).map((row) => row.modelId as string)), [optOuts.data]);
  const capabilities = useMemo(() => [...new Set(builtIn.map((model) => model.taskType))], [builtIn]);
  const rows = builtIn.filter(
    (model) =>
      (capability === 'all' || model.taskType === capability) &&
      (search.trim() === '' || `${model.name} ${model.slug}`.toLowerCase().includes(search.trim().toLowerCase())),
  );
  const filtered = search.trim() !== '' || capability !== 'all';
  // A platform admin working as a tenant cannot switch off on the tenant's behalf (the API answers 403).
  const readOnlyReason = scope.elevated ? 'Only a tenant admin can switch models off for their hospital' : null;

  return (
    <ScreenTemplate
      contentMode="scroll"
      header={<PageHeader title="Models" meta={<span>Models your agents and task defaults can use. Built-in models come with your plan; your models run on your own endpoints.</span>} />}
    >
      <div className="flex flex-col gap-6">
        <section aria-labelledby={`${uid}-builtin`} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id={`${uid}-builtin`} className="text-base font-medium">
              Built-in models{catalogue.data ? ` (${builtIn.length})` : ''}
            </h2>
            <p className="text-muted-foreground text-sm">
              Registered by HOPE for every hospital. Switch one off to stop your hospital using it, fallbacks included. Tasks that use it skip to the next step.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${uid}-search`}>Search models</Label>
              <Input id={`${uid}-search`} value={search} onChange={(event) => setSearch(event.target.value)} className="w-64 max-w-full" />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${uid}-capability`}>Capability</Label>
              <NativeSelect id={`${uid}-capability`} value={capability} onChange={(event) => setCapability(event.target.value)}>
                <NativeSelectOption value="all">All</NativeSelectOption>
                {capabilities.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {capabilityLabel(value)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          </div>
          {catalogue.isPending ? (
            <div role="status" aria-label="Loading models" className="flex flex-col gap-2">
              <Skeleton className="h-9 w-full" />
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-10 w-full" />
              ))}
            </div>
          ) : catalogue.isError ? (
            <ErrorState error={catalogue.error} onRetry={() => void catalogue.refetch()} />
          ) : builtIn.length === 0 ? (
            <EmptyState icon={IconCpu} title="No built-in models yet" description="HOPE has not registered any models for your hospital." />
          ) : rows.length === 0 && filtered ? (
            <EmptyState
              icon={IconFilterOff}
              title="No models match your filters"
              description="Try a different search or clear the filters."
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearch('');
                    setCapability('all');
                  }}
                >
                  Clear filters
                </Button>
              }
            />
          ) : (
            <Table aria-label="Built-in models">
              <TableHeader>
                <TableRow>
                  <TableHead>Model</TableHead>
                  <TableHead>Capability</TableHead>
                  <TableHead>Provider</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>{`Use at ${scope.label}`}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((model) => {
                  const state = rowStateOf(model, modelLevel.has(model.id));
                  return (
                    <TableRow key={model.id}>
                      <TableCell>
                        <span className="flex min-w-0 flex-col">
                          <span className="font-medium">{model.name}</span>
                          <span className="text-muted-foreground font-mono text-xs">{model.slug}</span>
                        </span>
                      </TableCell>
                      <TableCell>{capabilityLabel(model.taskType)}</TableCell>
                      <TableCell>
                        <span className="flex flex-col">
                          <span>{model.provider ?? '—'}</span>
                          <span className="text-muted-foreground text-xs">{model.providerClass === 'cloud-platform' ? 'Cloud' : 'Self-hosted'}</span>
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className="flex flex-col items-start gap-1">
                          <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                          {state.note ? <span className="text-muted-foreground text-xs">{state.note}</span> : null}
                        </span>
                      </TableCell>
                      <TableCell>
                        <UseSwitch model={model} tenantLabel={scope.label} state={state} readOnlyReason={readOnlyReason} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </section>

        {catalogue.isError ? null : <TenantModelsPanel />}
      </div>
    </ScreenTemplate>
  );
}
