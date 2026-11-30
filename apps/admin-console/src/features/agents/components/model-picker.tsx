'use client';

/**
 * TASK-890 §3.7/§3.10 — the agent Model step: Provider `Select` (the tenant's enabled BYO
 * connections first, then exactly one "Hope provider") over `GET admin/ai-models/catalogue`,
 * then a Model `Select` scoped to the chosen provider. Replaces the wizard's two hardcoded
 * `CLOUD_PROVIDERS` / `ENGINE_PROVIDERS` sets and the registry read at `GET admin/ai-models`
 * (super-admin-only since TASK-890 L1 — a tenant admin 403s it; the catalogue route is the one
 * this feature is allowed to call).
 *
 * An unusable provider or model is shown GREYED with its machine reason, never hidden — a gap
 * you cannot see is a gap you cannot fix (§3.7's `usable` contract). Shared by the create wizard
 * and the edit-draft form so the two pickers cannot drift.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { IconExternalLink } from '@tabler/icons-react';
import { Badge, Field, FieldDescription, FieldLabel, Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue, Skeleton } from '@arcaai/ui';
import { useModelCatalogue, type CatalogueModel, type CatalogueProvider } from '@/shared/catalog';
import { formatDateTime } from '@/shared/format';
import { AGENT_TASK_MODEL_TASK_TYPE, type AgentTask } from '../api';

const READINESS_LABEL: Record<string, string> = {
  ready: 'Ready',
  loadable: 'Loadable',
  engine_down: 'Engine down',
  weights_missing: 'Weights missing',
  credential_missing: 'Needs a credential',
  unknown: 'Unknown readiness',
};

export function modelReadinessLabel(model: Pick<CatalogueModel, 'readiness'>): string {
  return READINESS_LABEL[model.readiness] ?? model.readiness;
}

/**
 * TASK-952 D-5 — the catalogue's `usable: false` machine reason codes
 * (`packages/applications/src/services/ai-model/aiModel.service.ts`), mapped to short,
 * actionable guidance for the Provider/Model selects. `no-enabled-connection` and
 * `credential-missing` both name the SAME two-step fix (enable the connection, add a
 * credential) — a caller who only did one step still reads the same actionable text,
 * which is exactly the gap the reported user fell into. An UNKNOWN code is never
 * swallowed: `reasonGuidance` falls through to the raw code so a new one is visible,
 * not hidden behind a generic "unavailable".
 */
const REASON_GUIDANCE: Record<string, string> = {
  'no-enabled-connection': 'enable it with a credential on AI Providers',
  'credential-missing': 'enable it with a credential on AI Providers',
  'weights-not-available': 'model weights are not available yet',
  'connection-resolver-unavailable': 'provider connections are unavailable right now',
  'platform-credential-not-entitled': 'not included in your plan — add your own credential',
  // The GROUP-level reason on the "Hope provider" entry: every platform model for
  // this task is itself unusable (weights missing, or no enabled connection). The
  // fix is not on AI Providers, so it must not read like the BYO codes above.
  'no-usable-model': 'no platform model is ready for this task',
  // TASK-1166 (D-3) — a built-in model the plan leaves out, or the hospital switched off. Shown disabled, with the reason.
  'not-in-plan': 'Not in your plan',
  'model-opted-out': 'switched off for your hospital',
  'provider-opted-out': 'switched off with its provider',
  // TASK-1188 — a reached monthly spend cap (C-4: greyed until next month or a raised cap), a suspended connection,
  // and the engine checks (C-5).
  'spend-cap-reached': 'monthly spend cap reached',
  'connection-suspended': 'its provider connection is suspended',
  'engine-not-registered': 'its server is not set up yet',
  'engine-unhealthy': 'its server is down right now',
};

/** The catalogue rows carry the two flags (`notInPlan`, `optedOut`); the shared type predates them. */
type PickerModel = CatalogueModel & { notInPlan?: boolean; optedOut?: boolean };

/**
 * A model that cannot be bound for a reason the tenant knows about: not in the plan, or switched off. The option stays
 * listed — a gap you cannot see is a gap you cannot fix — but it cannot be chosen.
 */
export function isModelBlocked(model: CatalogueModel): boolean {
  const flagged = model as PickerModel;
  return (
    flagged.notInPlan === true ||
    flagged.optedOut === true ||
    ['not-in-plan', 'model-opted-out', 'provider-opted-out', 'spend-cap-reached'].includes(model.unusableReason ?? '')
  );
}

/** The picker's two groups (D-3): what HOPE registered for every hospital, and the tenant's own endpoints. */
const PROVIDER_GROUPS = [
  { group: 'hope', label: 'Built-in' },
  { group: 'byo', label: 'Your providers' },
] as const;

export function reasonGuidance(reason: string): string {
  return REASON_GUIDANCE[reason] ?? reason;
}

/** The catalogue for one agent task — shared by the primary-model picker and the fallback list. */
export function useTaskModelCatalogue(task: AgentTask) {
  const query = useModelCatalogue({ taskType: AGENT_TASK_MODEL_TASK_TYPE[task] });
  const providers = useMemo(() => query.data?.providers ?? [], [query.data]);
  const models = useMemo(() => query.data?.models ?? [], [query.data]);
  return { ...query, providers, models };
}

/**
 * TASK-1150 — a tenant's own OpenAI-compatible endpoint. Declared here rather than imported: a feature
 * does not import another feature, and the catalogue (`@/shared/catalog`) types its provider class
 * without this value, so the provider id is the dependable signal.
 */
const SELF_HOSTED_PROVIDER = 'openai-compatible';

function isSelfHosted(provider: Pick<CatalogueProvider, 'name' | 'providerClass'>): boolean {
  return provider.name === SELF_HOSTED_PROVIDER || (provider.providerClass as string | null) === 'tenant-self-host';
}

/**
 * The Provider select's label for one entry. A custom endpoint is named after the tenant's own
 * connection (`Self-hosted · Research GPU box`), because its vendor name is the literal provider id
 * and tells an author nothing; everything else keeps the vendor name and the BYO marker.
 */
export function providerOptionLabel(provider: CatalogueProvider): string {
  const name = isSelfHosted(provider)
    ? `Self-hosted · ${provider.connectionName?.trim() || provider.connectionSlug || 'custom endpoint'}`
    : `${provider.name}${provider.group === 'byo' ? ' (BYO)' : ''}`;
  return `${name}${provider.usable ? '' : ` — ${reasonGuidance(provider.reason ?? 'unavailable')}`}`;
}

/**
 * TASK-958 D-5/D-10 — WHICH account of the vendor this entry is.
 *
 * With two OpenAI connections on a tenant, `provider.name` is the same string
 * twice; the connection is the whole difference between them, and an author
 * choosing blind cannot tell which key the agent will spend. Null when the
 * catalogue names no connection — the `hope` group (which has none) and any
 * payload from a gateway that predates the field.
 */
export function connectionLabel(provider: CatalogueProvider): string | null {
  // A custom endpoint's label already IS the connection (`providerOptionLabel`); naming it twice is noise.
  if (!provider.connectionSlug || isSelfHosted(provider)) return null;
  const named = provider.connectionName?.trim() || provider.connectionSlug;
  return provider.isDefault ? `${named} · Default` : named;
}

/**
 * The fallback list's option label. A BYO model carries its connection; a Hope
 * model does NOT — a platform model resolves through the platform's own
 * credential, so naming a tenant connection beside it would be a claim about
 * spend that is simply untrue.
 */
export function fallbackModelOptionLabel(model: CatalogueModel, providers: readonly CatalogueProvider[]): string {
  const provider = providers.find((candidate) => candidate.id === model.providerId);
  if (!provider || provider.group !== 'byo') return model.name;
  const connection = provider.connectionName?.trim() || provider.connectionSlug;
  return connection ? `${model.name} · ${connection}` : model.name;
}

export function modelLabel(model: CatalogueModel): string {
  // A tenant's own account or server has no platform-measured readiness to show.
  const tenantOwned = model.providerClass === 'cloud-byo' || (model.providerClass as string) === 'tenant-self-host';
  const readiness = tenantOwned ? '' : ` · ${modelReadinessLabel(model)}`;
  const unusable = model.usable ? '' : ` — ${reasonGuidance(model.unusableReason ?? 'unavailable')}`;
  return `${model.name}${readiness}${unusable}`;
}

export interface ModelPickerProps {
  id?: string;
  label?: string;
  task: AgentTask;
  value: string;
  onChange: (modelId: string) => void;
  disabled?: boolean;
  errors?: string[];
}

/** TASK-1157 AC-17 — the first provider that can serve the task, so a new agent never opens on a dead end. */
export function defaultProviderId(providers: ReadonlyArray<{ id: string }>, models: ReadonlyArray<{ providerId: string }>): string {
  return (providers.find((provider) => models.some((model) => model.providerId === provider.id)) ?? providers[0])?.id ?? '';
}

export function ModelPicker({ id, label = 'Model', task, value, onChange, disabled, errors }: ModelPickerProps) {
  const catalogue = useTaskModelCatalogue(task);
  const { providers, models } = catalogue;
  const selected = models.find((model) => model.id === value) ?? null;
  const [providerOverride, setProviderOverride] = useState<string | null>(null);
  const providerId = providerOverride ?? selected?.providerId ?? defaultProviderId(providers, models);
  const activeProvider = providers.find((provider) => provider.id === providerId) ?? null;
  const modelsForProvider = models.filter((model) => model.providerId === providerId);

  const fieldId = id ?? 'model-picker';
  const invalid = (errors?.length ?? 0) > 0 ? 'true' : undefined;

  if (catalogue.isPending) {
    return (
      <Field>
        <FieldLabel htmlFor={fieldId}>{label}</FieldLabel>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </Field>
    );
  }

  if (catalogue.isError || providers.length === 0) {
    return (
      <Field data-invalid={invalid}>
        <FieldLabel htmlFor={fieldId}>{label}</FieldLabel>
        <FieldDescription>
          {catalogue.isError ? 'The model catalogue is unavailable.' : 'No provider can serve this task yet.'}{' '}
          <Link href="/ai-providers" className="inline-flex items-center gap-1 underline">
            Check AI Providers <IconExternalLink aria-hidden className="size-3" />
          </Link>
        </FieldDescription>
      </Field>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Field>
        <FieldLabel htmlFor={`${fieldId}-provider`}>Provider</FieldLabel>
        <Select
          value={providerId}
          onValueChange={(next) => {
            setProviderOverride(next);
            onChange('');
          }}
          disabled={disabled}
        >
          <SelectTrigger id={`${fieldId}-provider`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROVIDER_GROUPS.map(({ group, label: groupLabel }) => {
              const inGroup = providers.filter((provider) => provider.group === group);
              if (inGroup.length === 0) return null;
              return (
                <SelectGroup key={group} aria-label={groupLabel}>
                  <SelectLabel>{groupLabel}</SelectLabel>
                  {inGroup.map((provider) => {
                    const connection = connectionLabel(provider);
                    return (
                      // `textValue` keeps typeahead on the whole label once the item
                      // carries more than one text node.
                      <SelectItem key={provider.id} value={provider.id} textValue={`${providerOptionLabel(provider)}${connection ? ` · ${connection}` : ''}`}>
                        <span>{providerOptionLabel(provider)}</span>
                        {connection ? <span className="text-muted-foreground text-xs">{` · ${connection}`}</span> : null}
                      </SelectItem>
                    );
                  })}
                </SelectGroup>
              );
            })}
          </SelectContent>
        </Select>
        {activeProvider && !activeProvider.usable ? (
          <FieldDescription>
            {activeProvider.reason ?? 'This provider cannot serve requests today.'}{' '}
            <Link href="/ai-providers" className="inline-flex items-center gap-1 underline">
              Why can&apos;t I use this? <IconExternalLink aria-hidden className="size-3" />
            </Link>
          </FieldDescription>
        ) : null}
      </Field>
      <Field data-invalid={invalid}>
        <FieldLabel htmlFor={fieldId}>{label}</FieldLabel>
        <Select value={value} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger id={fieldId} className="w-full">
            <SelectValue placeholder={modelsForProvider.length ? 'Choose a model' : 'No models under this provider'} />
          </SelectTrigger>
          <SelectContent>
            {modelsForProvider.map((model) => (
              <SelectItem key={model.id} value={model.id} disabled={isModelBlocked(model) && model.id !== value}>
                {modelLabel(model)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selected ? (
          <FieldDescription className="flex flex-wrap items-center gap-2">
            <Badge variant={selected.usable ? 'secondary' : 'destructive'}>{modelReadinessLabel(selected)}</Badge>
            {selected.readinessCheckedAt ? <span className="text-xs">as of {formatDateTime(selected.readinessCheckedAt)}</span> : null}
          </FieldDescription>
        ) : value ? (
          // TASK-1188 J3 — the catalogue omits a model not published to this tenant; the binding stays, unlisted.
          <FieldDescription>The model this was set to is not available to your organization. Choose another one.</FieldDescription>
        ) : null}
      </Field>
    </div>
  );
}
