'use client';

import { useId, useState, type FormEvent } from 'react';
import { IconRefresh } from '@tabler/icons-react';
import { toast } from 'sonner';
import { PROVIDER_TYPES, isProviderTypeId, providerTypeOfLegacyProvider, type ProviderTypeId } from '@arcaai/types';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { GatewayError } from '@/shared/api';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import { HealthBadge } from '@/shared/ai-platform/badges';
import { providerKindLabel, providerTypeLabel, useProviderDirectory, type ProviderEntry } from '@/shared/ai-platform/use-provider-directory';
import { gatewayErrorCode } from '../api/errors';
import { useDiscoverProviderModels, useRegisterFromProvider } from '../api/platform-hooks';
import type { AiPlan, RegisterConflict, RegisterProviderModelEntry } from '../api/platform-models';
import { ALL_TENANTS, AvailabilityField, availabilityChoiceError, plansOfChoice, type AvailabilityChoice } from './availability-field';
import { Field } from './register-parts';

/** What each provider capability registers as. */
const TASK_BY_SERVICE: Record<string, string> = { llm: 'TEXT_GENERATION', stt: 'AUTOMATIC_SPEECH_RECOGNITION', tts: 'TEXT_TO_SPEECH' };
const TASK_LABEL: Record<string, string> = {
  TEXT_GENERATION: 'LLM',
  AUTOMATIC_SPEECH_RECOGNITION: 'Speech-to-text',
  TEXT_TO_SPEECH: 'Text-to-speech',
};

/** The provider type a row is presented as: stored, or derived from a legacy engine id (`lm-studio`, `vllm`, …). */
function typeOfEntry(entry: ProviderEntry): ProviderTypeId | null {
  if (entry.providerType && isProviderTypeId(entry.providerType)) return entry.providerType;
  if (entry.provider === 'openai-compatible') return 'custom';
  return providerTypeOfLegacyProvider(entry.provider);
}

/** Every platform self-hosted provider whose models can be listed (LM Studio, vLLM, Ollama, llama.cpp, custom); cloud vendors use the other tab. */
export function isRegistrableProvider(entry: ProviderEntry): boolean {
  const type = typeOfEntry(entry);
  return entry.kind === 'built-in' && TASK_BY_SERVICE[entry.service] !== undefined && type !== null && PROVIDER_TYPES[type].discoverable;
}

/** The option text; the capability is appended only when the same name · type · kind would otherwise appear twice (vLLM serves LLM and STT). */
export function providerOptionLabel(entry: ProviderEntry, all: readonly ProviderEntry[]): string {
  const base = `${entry.name} · ${providerTypeLabel(entry)} · ${providerKindLabel(entry)}`;
  const repeats = all.some((other) => other.id !== entry.id && `${other.name} · ${providerTypeLabel(other)} · ${providerKindLabel(other)}` === base);
  const task = TASK_BY_SERVICE[entry.service];
  return repeats && task ? `${base} · ${TASK_LABEL[task]}` : base;
}

interface ModelDraft {
  name: string;
  slug: string;
  taskType: string;
  contextLength: string;
  streaming: boolean;
  tools: boolean;
  json: boolean;
}

function toSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function conflictsOf(error: unknown): RegisterConflict[] {
  if (!(error instanceof GatewayError)) return [];
  const body = error.details as Record<string, unknown> | undefined;
  const nested = body?.details as Record<string, unknown> | undefined;
  const list = body?.conflicts ?? nested?.conflicts;
  return Array.isArray(list) ? (list as RegisterConflict[]) : [];
}

/** Everything the "From a provider" tab needs — hoisted into the sheet so its footer can submit. */
export function useProviderRegistration(open: boolean, onRegistered: () => void) {
  const directory = useProviderDirectory(SYSTEM_TENANT_ID, open);
  const registrable = directory.entries.filter(isRegistrableProvider);
  const [providerId, setProviderId] = useState('');
  const provider = registrable.find((entry) => entry.id === providerId) ?? null;
  const discovery = useDiscoverProviderModels(provider?.service ?? null, provider?.slug ?? null);
  const [selected, setSelected] = useState<string[]>([]);
  const [manualIds, setManualIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Partial<ModelDraft>>>({});
  const [availability, setAvailability] = useState<AvailabilityChoice>(ALL_TENANTS);
  const [serverError, setServerError] = useState<{ code?: string; message: string; conflicts: RegisterConflict[] } | null>(null);
  const mutation = useRegisterFromProvider();

  const providerType = provider ? typeOfEntry(provider) : null;
  const requiresContext = providerType ? PROVIDER_TYPES[providerType].requiresContextLength : false;
  const defaultTask = provider ? (TASK_BY_SERVICE[provider.service] ?? 'TEXT_GENERATION') : 'TEXT_GENERATION';

  function draftOf(wireId: string): ModelDraft {
    const edit = drafts[wireId] ?? {};
    return {
      name: edit.name ?? wireId,
      slug: edit.slug ?? toSlug(`${provider?.slug ?? ''}-${wireId}`),
      taskType: edit.taskType ?? defaultTask,
      contextLength: edit.contextLength ?? '',
      streaming: edit.streaming ?? true,
      tools: edit.tools ?? false,
      json: edit.json ?? false,
    };
  }

  const contextMissing = (wireId: string) => requiresContext && !(Number(draftOf(wireId).contextLength) > 0);
  const availabilityError = availabilityChoiceError(availability);
  const disabledReason = mutation.isPending
    ? null
    : !provider
      ? 'Choose a provider.'
      : selected.length === 0
        ? 'Choose at least one model.'
        : selected.some(contextMissing)
          ? 'Enter a context length for each selected model.'
          : availabilityError;

  function toggle(wireId: string, checked: boolean) {
    setSelected((current) => (checked ? [...new Set([...current, wireId])] : current.filter((id) => id !== wireId)));
    setServerError(null);
  }

  function patchDraft(wireId: string, patch: Partial<ModelDraft>) {
    setDrafts((current) => ({ ...current, [wireId]: { ...current[wireId], ...patch } }));
    setServerError(null);
  }

  function choose(id: string) {
    setProviderId(id);
    setSelected([]);
    setManualIds([]);
    setDrafts({});
    setServerError(null);
  }

  function submit() {
    if (!provider || disabledReason) return;
    const models: RegisterProviderModelEntry[] = selected.map((wireId) => {
      const draft = draftOf(wireId);
      return {
        wireModelId: wireId,
        name: draft.name.trim() || wireId,
        slug: draft.slug.trim() || undefined,
        taskType: draft.taskType,
        ...(Number(draft.contextLength) > 0 ? { contextLength: Number(draft.contextLength) } : {}),
        capabilities: { supportsStreaming: draft.streaming, supportsTools: draft.tools, ...(draft.json ? { structuredOutput: 'json' } : {}) },
        limitedToPlans: plansOfChoice(availability) as AiPlan[],
      };
    });
    mutation.mutate(
      { connectionId: provider.id, models },
      {
        onSuccess: (result) => {
          toast.success(`${result.models.length} model${result.models.length === 1 ? '' : 's'} registered from ${provider.name}`);
          onRegistered();
        },
        onError: (error) =>
          setServerError({ code: gatewayErrorCode(error), message: error.message, conflicts: conflictsOf(error) }),
      },
    );
  }

  function reset() {
    mutation.reset();
    setProviderId('');
    setSelected([]);
    setManualIds([]);
    setDrafts({});
    setAvailability(ALL_TENANTS);
    setServerError(null);
  }

  return {
    directory,
    registrable,
    provider,
    providerType,
    requiresContext,
    discovery,
    selected,
    manualIds,
    addManualId: (id: string) => {
      const wire = id.trim();
      if (!wire) return;
      setManualIds((current) => [...new Set([...current, wire])]);
      toggle(wire, true);
    },
    draftOf,
    patchDraft,
    toggle,
    choose,
    availability,
    setAvailability,
    serverError,
    contextMissing,
    isPending: mutation.isPending,
    disabledReason,
    submit,
    reset,
  };
}

export type ProviderRegistration = ReturnType<typeof useProviderRegistration>;

function ConflictList({ conflicts }: { conflicts: RegisterConflict[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {conflicts.map((conflict) => (
        <li key={conflict.wireModelId}>
          <span className="font-mono">{conflict.wireModelId}</span>{' '}
          {conflict.reason === 'already-registered'
            ? 'is already registered.'
            : `has a slug that is taken${conflict.suggestedSlug ? ` — try “${conflict.suggestedSlug}”` : ''}.`}
        </li>
      ))}
    </ul>
  );
}

/** Registered models stay in the list (ticked and locked) so the admin sees the whole provider. */
export function RegisterProviderPanel({ registration: r, formId }: { registration: ProviderRegistration; formId: string }) {
  const uid = useId();
  const [manualId, setManualId] = useState('');
  const impactCount = r.selected.length;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    r.submit();
  }

  if (r.directory.isPending) {
    return (
      <div role="status" aria-label="Loading providers" className="flex flex-col gap-3">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }

  const discovered = r.discovery.data;
  const rows = discovered ? discovered.models : [];
  const listedIds = new Set(rows.map((row) => row.id));
  const manualRows = r.manualIds.filter((id) => !listedIds.has(id));

  return (
    <form id={formId} onSubmit={onSubmit} className="flex flex-col gap-5" noValidate>
      <section className="flex flex-col gap-2" aria-labelledby={`${uid}-provider`}>
        <h3 id={`${uid}-provider`} className="text-sm font-medium">
          1. Provider
        </h3>
        <Field id={`${uid}-select`} label="Provider" hint="Only providers you have registered are listed. To add one, go to Providers.">
          <Select value={r.provider?.id ?? ''} onValueChange={r.choose}>
            <SelectTrigger id={`${uid}-select`} className="w-full">
              <SelectValue placeholder={r.registrable.length === 0 ? 'No provider to register from' : 'Choose a provider'} />
            </SelectTrigger>
            <SelectContent>
              {r.registrable.map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {providerOptionLabel(entry, r.registrable)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {r.provider ? (
          <div className="bg-muted/40 flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{r.provider.name}</span>
              <HealthBadge status={r.provider.healthStatus} suspended={r.provider.suspended} off={!r.provider.enabled} />
            </span>
            <Button type="button" variant="outline" size="sm" onClick={() => void r.discovery.refetch()} disabled={r.discovery.isFetching}>
              <IconRefresh aria-hidden />
              Refresh list
            </Button>
          </div>
        ) : null}
        {r.registrable.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            No self-hosted provider is registered. Add one under Providers. Models on cloud vendors register on the Cloud provider tab.
          </p>
        ) : null}
      </section>

      {r.provider ? (
        <section className="flex flex-col gap-2" aria-labelledby={`${uid}-models`}>
          <h3 id={`${uid}-models`} className="text-sm font-medium">
            2. Models offered by {r.provider.name}
          </h3>
          {r.discovery.isPending || r.discovery.isFetching ? (
            <div role="status" aria-label="Reading the provider's model list" className="flex flex-col gap-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : r.discovery.isError ? (
            <p role="alert" className="text-destructive text-sm">
              Could not read this provider&apos;s models: {r.discovery.error.message}
            </p>
          ) : (
            <>
              {discovered && !discovered.ok ? (
                <p role="alert" className="text-warning text-sm">
                  {discovered.message}
                  {rows.length === 0 ? ' This provider does not list its models, so type the model ids below.' : ' You can still register; failed requests move to fallbacks.'}
                </p>
              ) : null}
              <ul aria-label="Models offered" className="flex flex-col divide-y rounded-md border">
                {rows.map((row) => {
                  const registered = row.status === 'registered';
                  const id = `${uid}-m-${row.id}`;
                  return (
                    <li key={row.id} className="flex items-center gap-3 p-2 text-sm">
                      <Checkbox
                        id={id}
                        checked={registered || r.selected.includes(row.id)}
                        disabled={registered}
                        onCheckedChange={(checked) => r.toggle(row.id, checked === true)}
                      />
                      <label htmlFor={id} className="min-w-0 flex-1 truncate font-mono">
                        {row.id}
                      </label>
                      {registered ? <Badge variant="outline">Registered</Badge> : <Badge variant="secondary">Discovered</Badge>}
                      {registered && !row.listed ? <Badge variant="outline">Not listed now</Badge> : null}
                    </li>
                  );
                })}
                {manualRows.map((wireId) => (
                  <li key={wireId} className="flex items-center gap-3 p-2 text-sm">
                    <Checkbox id={`${uid}-m-${wireId}`} checked={r.selected.includes(wireId)} onCheckedChange={(checked) => r.toggle(wireId, checked === true)} />
                    <label htmlFor={`${uid}-m-${wireId}`} className="min-w-0 flex-1 truncate font-mono">
                      {wireId}
                    </label>
                    <Badge variant="outline">Typed by hand</Badge>
                  </li>
                ))}
              </ul>
              <div className="flex items-end gap-2">
                <Field id={`${uid}-manual`} label="Add a model id by hand" className="flex-1" hint="Use this when the provider does not list a model.">
                  <Input id={`${uid}-manual`} value={manualId} onChange={(event) => setManualId(event.target.value)} className="font-mono" />
                </Field>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    r.addManualId(manualId);
                    setManualId('');
                  }}
                  disabled={manualId.trim() === ''}
                >
                  Add id
                </Button>
              </div>
              <p className="text-muted-foreground text-xs" aria-live="polite">
                {impactCount} selected
              </p>
            </>
          )}
        </section>
      ) : null}

      {r.provider && r.selected.length > 0 ? (
        <section className="flex flex-col gap-3" aria-labelledby={`${uid}-caps`}>
          <div>
            <h3 id={`${uid}-caps`} className="text-sm font-medium">
              3. Check capabilities
            </h3>
            <p className="text-muted-foreground text-xs">Filled in from the provider. Change anything that is wrong.</p>
          </div>
          {r.selected.map((wireId) => {
            const draft = r.draftOf(wireId);
            const base = `${uid}-${wireId}`;
            const missingContext = r.contextMissing(wireId);
            return (
              <div key={wireId} role="group" aria-label={`Capabilities of ${wireId}`} className="flex flex-col gap-3 rounded-md border p-3">
                <p className="font-mono text-sm">{wireId}</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field id={`${base}-name`} label="Display name">
                    <Input id={`${base}-name`} value={draft.name} onChange={(event) => r.patchDraft(wireId, { name: event.target.value })} />
                  </Field>
                  <Field id={`${base}-slug`} label="Slug">
                    <Input id={`${base}-slug`} value={draft.slug} onChange={(event) => r.patchDraft(wireId, { slug: event.target.value })} className="font-mono" />
                  </Field>
                  <Field id={`${base}-task`} label="Capability" hint="Detected from the provider.">
                    <Select value={draft.taskType} onValueChange={(next) => r.patchDraft(wireId, { taskType: next })}>
                      <SelectTrigger id={`${base}-task`} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(TASK_LABEL).map(([value, label]) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field
                    id={`${base}-context`}
                    label="Context length (tokens)"
                    required={r.requiresContext}
                    hint={r.requiresContext ? 'This provider does not report a context length. Enter the size the model is loaded with.' : 'Optional. Lower it to cap prompt size.'}
                  >
                    <Input
                      id={`${base}-context`}
                      type="number"
                      min={1}
                      inputMode="numeric"
                      value={draft.contextLength}
                      aria-invalid={missingContext ? true : undefined}
                      onChange={(event) => r.patchDraft(wireId, { contextLength: event.target.value })}
                    />
                  </Field>
                </div>
                {draft.taskType === 'TEXT_GENERATION' ? (
                  <div role="group" aria-label={`Supports, ${wireId}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                    <span className="text-muted-foreground text-xs">Supports</span>
                    {(
                      [
                        ['streaming', 'Streaming'],
                        ['tools', 'Tool calls'],
                        ['json', 'JSON output'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="flex items-center gap-2" htmlFor={`${base}-${key}`}>
                        <Checkbox id={`${base}-${key}`} checked={draft[key]} onCheckedChange={(checked) => r.patchDraft(wireId, { [key]: checked === true })} />
                        {label}
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </section>
      ) : null}

      {r.provider && r.selected.length > 0 ? (
        <section className="flex flex-col gap-2" aria-labelledby={`${uid}-avail`}>
          <h3 id={`${uid}-avail`} className="text-sm font-medium">
            4. Availability
          </h3>
          <AvailabilityField value={r.availability} onChange={r.setAvailability} legend="Who can use these models" />
          <p className="bg-muted/40 text-muted-foreground rounded-md border p-3 text-xs">
            Self-hosted models are on by default and billed to each tenant per use. A tenant admin can switch a built-in model off for their own tenant.
          </p>
        </section>
      ) : null}

      {r.serverError ? (
        <div role="alert" className="border-destructive/40 bg-destructive/10 text-destructive flex flex-col gap-1 rounded-md border p-3 text-sm">
          <p className="font-medium">
            {r.serverError.conflicts.length > 0
              ? 'Nothing was registered. These ids clash with the registry:'
              : r.serverError.code === 'MODEL_CONTEXT_LENGTH_REQUIRED'
                ? 'Nothing was registered. Enter a context length for every model.'
                : `Nothing was registered. ${r.serverError.message}`}
          </p>
          <ConflictList conflicts={r.serverError.conflicts} />
        </div>
      ) : null}
    </form>
  );
}
