'use client';

import { IconCircleCheck } from '@tabler/icons-react';
import Link from 'next/link';
import { useId, useState, type ReactNode } from 'react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import type { ProviderTypeId } from '@arcaai/types';
import { TENANT_PLANS, type TenantPlanValue } from '../../api/provider-plane';
import type { ProviderService } from '../../api/types';
import {
  CAPABILITY_LABELS,
  CLOUD_VENDOR_COPY,
  CLOUD_VENDOR_IDS,
  PROVIDER_TYPE_COPY,
  SELF_HOSTED_CAPABILITIES,
  capabilityLabel,
  cloudVendorServices,
  hasRuntimeTab,
  providerHref,
  requiresContextLength,
} from '../../model/provider-catalogue';
import { modelIdKind, type ConnectForm, type ModelPick, type ProbeVerdict, type ProviderChoice } from '../../model/register-provider';
import { cloudProvidersFor } from '../provider-meta';
import { CapabilityBadges } from '../shared/provider-badges';

export const STEP_LABELS = ['Type', 'Connect', 'Test and discover', 'Register models'] as const;

/** The stepper across the top: done · current · not started. */
export function Stepper({ step, summaries }: { step: number; summaries: readonly (string | null)[] }) {
  return (
    <ol className="grid gap-2 sm:grid-cols-4" aria-label="Steps">
      {STEP_LABELS.map((label, index) => {
        const state = index < step ? 'Done' : index === step ? 'Current step' : 'Not started';
        return (
          <li key={label} aria-current={index === step ? 'step' : undefined} className="flex flex-col gap-0.5 border-t-2 pt-2 data-[current=true]:border-foreground" data-current={index === step}>
            <span className="text-sm font-medium">
              <Badge variant={index <= step ? 'default' : 'outline'} className="mr-2">
                {index < step ? 'Done' : `Step ${index + 1}`}
              </Badge>
              {label}
            </span>
            <span className="text-muted-foreground text-xs">{index < step ? (summaries[index] ?? state) : state}</span>
          </li>
        );
      })}
    </ol>
  );
}

// ── Step 1 · Type ────────────────────────────────────────────────────────────

function choiceKey(choice: ProviderChoice | null): string | null {
  if (!choice) return null;
  return choice.kind === 'self-hosted' ? `self-hosted:${choice.type}` : `cloud:${choice.vendor}`;
}

function TypeCard({ name, value, checked, title, summary, badges, onSelect }: { name: string; value: string; checked: boolean; title: string; summary: string; badges: ReactNode; onSelect: () => void }) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="has-[:checked]:border-foreground has-[:focus-visible]:ring-ring flex cursor-pointer gap-3 rounded-md border p-3 has-[:focus-visible]:ring-2"
    >
      <input id={id} type="radio" name={name} value={value} checked={checked} onChange={onSelect} className="mt-1" />
      <span className="flex flex-col gap-1">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-muted-foreground text-xs">{summary}</span>
        <span className="flex flex-wrap gap-1">{badges}</span>
      </span>
    </label>
  );
}

/**
 * TASK-1188 OD-7: `selfHostedTypes` are the types with a REGISTERED engine behind them
 * (`registeredSelfHostedTypes`); `undefined` while the engine list loads, `[]` when none is registered.
 * The static `PROVIDER_TYPES` list no longer decides what is offered.
 */
export function TypeStep({
  choice,
  onChoose,
  selfHostedTypes,
  enginesError = false,
}: {
  choice: ProviderChoice | null;
  onChoose: (choice: ProviderChoice) => void;
  selfHostedTypes: readonly ProviderTypeId[] | undefined;
  enginesError?: boolean;
}) {
  const selected = choiceKey(choice);
  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-base font-medium">Choose a provider type</h2>
      <section className="flex flex-col gap-2">
        <div>
          <h3 className="text-sm font-medium">Self-hosted</h3>
          <p className="text-muted-foreground text-xs">Servers you or HOPE run. They receive patient data as is.</p>
        </div>
        {selfHostedTypes === undefined && !enginesError ? (
          <div role="status" aria-label="Loading inference engines" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-24 w-full" />
            ))}
          </div>
        ) : enginesError ? (
          <p className="text-destructive text-sm">Couldn’t load the registered inference engines. Reload to try again.</p>
        ) : selfHostedTypes!.length === 0 ? (
          <p className="text-muted-foreground text-sm">No inference engines are registered.</p>
        ) : (
          <div role="radiogroup" aria-label="Self-hosted" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {selfHostedTypes!.map((type) => (
              <TypeCard
                key={type}
                name="provider-type"
                value={`self-hosted:${type}`}
                checked={selected === `self-hosted:${type}`}
                title={PROVIDER_TYPE_COPY[type].label}
                summary={PROVIDER_TYPE_COPY[type].summary}
                badges={
                  <>
                    <CapabilityBadges capabilities={SELF_HOSTED_CAPABILITIES} />
                    {hasRuntimeTab(type) ? <Badge variant="secondary">Runtime tab</Badge> : null}
                  </>
                }
                onSelect={() => onChoose({ kind: 'self-hosted', type })}
              />
            ))}
          </div>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <div>
          <h3 className="text-sm font-medium">Cloud</h3>
          <p className="text-muted-foreground text-xs">Vendor accounts. They receive pseudonymized text.</p>
        </div>
        <div role="radiogroup" aria-label="Cloud" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {CLOUD_VENDOR_IDS.map((vendor) => (
            <TypeCard
              key={vendor}
              name="provider-type"
              value={`cloud:${vendor}`}
              checked={selected === `cloud:${vendor}`}
              title={CLOUD_VENDOR_COPY[vendor].label}
              summary={CLOUD_VENDOR_COPY[vendor].summary}
              badges={<CapabilityBadges capabilities={cloudVendorServices(vendor)} />}
              onSelect={() => onChoose({ kind: 'cloud', vendor })}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

// ── Step 2 · Connect ─────────────────────────────────────────────────────────

export function choiceLabel(choice: ProviderChoice): string {
  return choice.kind === 'self-hosted' ? PROVIDER_TYPE_COPY[choice.type].label : CLOUD_VENDOR_COPY[choice.vendor].label;
}

/** The capabilities a choice may serve. Embeddings stay platform engines for self-hosted types (AC-A5). */
export function capabilitiesOf(choice: ProviderChoice): ProviderService[] {
  return choice.kind === 'self-hosted' ? [...SELF_HOSTED_CAPABILITIES] : cloudVendorServices(choice.vendor);
}

function Field({ id, label, help, error, children }: { id: string; label: ReactNode; help?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-destructive text-sm">
          {error}
        </p>
      ) : help ? (
        <p id={`${id}-help`} className="text-muted-foreground text-xs">
          {help}
        </p>
      ) : null}
    </div>
  );
}

export interface ConnectStepProps {
  choice: ProviderChoice;
  form: ConnectForm;
  onChange: (next: Partial<ConnectForm>) => void;
  errors: Partial<Record<'name' | 'slug' | 'baseUrl' | 'apiKey' | 'capabilities', string | null>>;
  /** A 409 slug clash, with the free slug the gateway suggested. */
  slugClash: { slug: string; suggestedSlug: string } | null;
  onUseSuggestedSlug: () => void;
}

export function ConnectStep({ choice, form, onChange, errors, slugClash, onUseSuggestedSlug }: ConnectStepProps) {
  const label = choiceLabel(choice);
  const allowed = capabilitiesOf(choice);
  const vendorMeta = choice.kind === 'cloud' ? cloudProvidersFor(allowed[0] ?? 'llm').find((meta) => meta.id === choice.vendor) : undefined;
  const vendorFields = vendorMeta?.fields.filter((field) => field.name !== 'baseUrl') ?? [];
  const baseUrlField = vendorMeta?.fields.find((field) => field.name === 'baseUrl');
  const showBaseUrl = choice.kind === 'self-hosted' || baseUrlField !== undefined;
  const capabilityOptions = choice.kind === 'self-hosted' ? (['llm', 'stt', 'tts', 'embeddings'] as const) : allowed;

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-medium">Connect to {label}</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <Field id="register-name" label="Name" help="Shown to admins and, without the address, to tenants." error={errors.name}>
          <Input id="register-name" value={form.name} aria-invalid={errors.name ? true : undefined} onChange={(event) => onChange({ name: event.target.value })} />
        </Field>
        <Field
          id="register-slug"
          label="Slug"
          help={choice.kind === 'cloud' ? 'A vendor account is saved under the vendor’s id.' : 'Used in logs and the API. It can’t change later.'}
          error={slugClash ? `${slugClash.slug} is already used.` : errors.slug}
        >
          <Input
            id="register-slug"
            value={choice.kind === 'cloud' ? choice.vendor : form.slug}
            readOnly={choice.kind === 'cloud'}
            className="font-mono"
            aria-invalid={errors.slug || slugClash ? true : undefined}
            onChange={(event) => onChange({ slug: event.target.value, slugTouched: true })}
          />
          {slugClash ? (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">Suggested:</span>
              <span className="font-mono">{slugClash.suggestedSlug}</span>
              <Button type="button" variant="outline" size="sm" onClick={onUseSuggestedSlug}>
                Use {slugClash.suggestedSlug}
              </Button>
            </div>
          ) : null}
        </Field>
      </div>
      {showBaseUrl ? (
        <Field
          id="register-base-url"
          label={baseUrlField && choice.kind === 'cloud' ? baseUrlField.label : 'Base URL'}
          help={choice.kind === 'self-hosted' ? 'The OpenAI-compatible address, ending in /v1. HOPE adds the paths.' : undefined}
          error={errors.baseUrl}
        >
          <Input
            id="register-base-url"
            value={form.baseUrl}
            placeholder={baseUrlField?.placeholder ?? 'https://lmstudio.hope.example:1234/v1'}
            aria-invalid={errors.baseUrl ? true : undefined}
            onChange={(event) => onChange({ baseUrl: event.target.value })}
          />
        </Field>
      ) : null}
      {vendorFields.length > 0 ? (
        <div className="grid gap-4 md:grid-cols-2">
          {vendorFields.map((field) => (
            <Field key={field.name} id={`register-field-${field.name}`} label={field.label}>
              <Input
                id={`register-field-${field.name}`}
                value={form.fields[field.name] ?? ''}
                placeholder={field.placeholder}
                onChange={(event) => onChange({ fields: { ...form.fields, [field.name]: event.target.value } })}
              />
            </Field>
          ))}
        </div>
      ) : null}
      {choice.kind === 'self-hosted' ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-sm font-medium">Authentication</legend>
          <div className="flex gap-4 text-sm">
            {(
              [
                ['none', 'None'],
                ['bearer', 'API key (Bearer)'],
              ] as const
            ).map(([value, text]) => (
              <label key={value} className="flex items-center gap-2">
                <input type="radio" name="register-auth" value={value} checked={form.authMode === value} onChange={() => onChange({ authMode: value })} />
                {text}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {choice.kind === 'cloud' || form.authMode === 'bearer' ? (
        <Field id="register-api-key" label="API key" help="Stored encrypted. After saving it can only be replaced, never shown." error={errors.apiKey}>
          <Input
            id="register-api-key"
            type="password"
            autoComplete="off"
            value={form.apiKey}
            aria-invalid={errors.apiKey ? true : undefined}
            onChange={(event) => onChange({ apiKey: event.target.value })}
          />
        </Field>
      ) : null}
      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-sm font-medium">Capabilities</legend>
        <div className="flex flex-wrap gap-4">
          {capabilityOptions.map((service) => {
            const disabled = !allowed.includes(service);
            const id = `register-capability-${service}`;
            return (
              <div key={service} className="flex items-center gap-2">
                <Checkbox
                  id={id}
                  disabled={disabled}
                  checked={form.capabilities.includes(service)}
                  onCheckedChange={(checked) =>
                    onChange({ capabilities: checked ? [...form.capabilities, service] : form.capabilities.filter((item) => item !== service) })
                  }
                />
                <Label htmlFor={id} className={disabled ? 'text-muted-foreground' : undefined}>
                  {CAPABILITY_LABELS[service as keyof typeof CAPABILITY_LABELS] ?? service}
                  {disabled ? <span className="text-muted-foreground ml-1 text-xs">(HOPE’s own embeddings engines only)</span> : null}
                </Label>
              </div>
            );
          })}
        </div>
        {errors.capabilities ? <p className="text-destructive text-sm">{errors.capabilities}</p> : null}
      </fieldset>
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-medium">Advanced</summary>
        <p className="text-muted-foreground mt-2 text-xs">Ceilings. Leave blank for no limit.</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              ['maxConcurrent', 'Max concurrent'],
              ['rpmLimit', 'Requests / min'],
              ['tpmLimit', 'Tokens / min'],
              ['timeoutS', 'Timeout (s)'],
            ] as const
          ).map(([name, text]) => (
            <Field key={name} id={`register-${name}`} label={text}>
              <Input id={`register-${name}`} inputMode="numeric" value={form[name]} onChange={(event) => onChange({ [name]: event.target.value })} />
            </Field>
          ))}
        </div>
      </details>
      <div role="note" className="bg-muted rounded-md p-3 text-sm">
        {choice.kind === 'self-hosted' ? (
          <>
            <span className="font-medium">Self-hosted: patient data is sent as is.</span> Requests to this provider carry raw patient data with no pseudonymization.
            Register only servers inside your controlled network.
          </>
        ) : (
          <>
            <span className="font-medium">Cloud: patient data is pseudonymized</span> before it is sent to {label}.
          </>
        )}
      </div>
    </div>
  );
}

// ── Step 3 · Test and discover ───────────────────────────────────────────────

export interface TypedModel {
  id: string;
  contextLength: string;
}

export interface TestStepProps {
  label: string;
  baseUrl: string;
  verdict: ProbeVerdict | null;
  testing: boolean;
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  onRetest: () => void;
  onEditDetails: () => void;
  onSaveUntested: () => void;
  onCancelTest: () => void;
  typed: TypedModel[];
  onTypedChange: (typed: TypedModel[]) => void;
  onContinueTyped: () => void;
}

export function TestStep(props: TestStepProps) {
  const { label, baseUrl, verdict, testing } = props;
  const [draftId, setDraftId] = useState('');
  const [draftContext, setDraftContext] = useState('');

  if (testing || !verdict) {
    return (
      <div className="flex flex-col gap-3" role="status" aria-live="polite">
        <h2 className="text-base font-medium">Testing {label}…</h2>
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Spinner /> Reaching the address, signing in and reading /v1/models.
        </p>
        <div>
          <Button variant="outline" onClick={props.onCancelTest}>
            Cancel test
          </Button>
        </div>
      </div>
    );
  }

  if (verdict.state === 'unreachable') {
    return (
      <div className="flex flex-col gap-3">
        <h2 className="text-base font-medium">Unreachable</h2>
        <div className="bg-muted rounded-md p-3 text-sm">
          <p className="font-medium">HOPE can’t reach this address.</p>
          <p className="text-muted-foreground">
            No answer from <span className="font-mono">{baseUrl || 'the vendor'}</span>: {verdict.message}
          </p>
        </div>
        <div className="text-sm">
          <p className="font-medium">Check that</p>
          <ul className="list-disc pl-5">
            <li>the server is started and its API is running</li>
            <li>the port is open to the HOPE network</li>
            <li>the address ends in /v1</li>
          </ul>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={props.onSaveUntested}>
            Save without testing
          </Button>
          <Button variant="outline" onClick={props.onEditDetails}>
            Edit details
          </Button>
          <Button onClick={props.onRetest}>Try again</Button>
        </div>
      </div>
    );
  }

  if (verdict.state === 'key-rejected') {
    return (
      <div className="flex flex-col gap-3">
        <h2 className="text-base font-medium">Key rejected</h2>
        <div className="bg-muted rounded-md p-3 text-sm">
          <p className="font-medium">The provider rejected the API key.</p>
          <p className="text-muted-foreground">{verdict.message}. The address answered.</p>
        </div>
        <Field id="register-retry-key" label="API key" error="This key was not accepted. Paste the key shown in the server’s settings.">
          <Input id="register-retry-key" type="password" autoComplete="off" value={props.apiKey} onChange={(event) => props.onApiKeyChange(event.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={props.onSaveUntested}>
            Save without testing
          </Button>
          <Button onClick={props.onRetest} disabled={!props.apiKey}>
            Test again
          </Button>
        </div>
      </div>
    );
  }

  // no-model-list: type the ids by hand.
  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-base font-medium">No model list</h2>
      <div className="bg-muted rounded-md p-3 text-sm">
        <p className="font-medium">The provider doesn’t list its models.</p>
        <p className="text-muted-foreground">It answered, but not with a model list. Type the model ids it serves.</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field id="register-typed-id" label="Model id">
          <Input id="register-typed-id" value={draftId} placeholder="as the server names it" onChange={(event) => setDraftId(event.target.value)} />
        </Field>
        <Field id="register-typed-context" label="Context length">
          <Input id="register-typed-context" inputMode="numeric" value={draftContext} onChange={(event) => setDraftContext(event.target.value)} />
        </Field>
        <Button
          variant="outline"
          disabled={!draftId.trim()}
          onClick={() => {
            props.onTypedChange([...props.typed.filter((model) => model.id !== draftId.trim()), { id: draftId.trim(), contextLength: draftContext.trim() }]);
            setDraftId('');
            setDraftContext('');
          }}
        >
          Add
        </Button>
      </div>
      {props.typed.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {props.typed.map((model) => (
            <li key={model.id} className="flex items-center justify-between gap-2">
              <span className="font-mono">
                {model.id}
                {model.contextLength ? ` · ${model.contextLength}` : ''}
              </span>
              <Button variant="ghost" size="sm" aria-label={`Remove ${model.id}`} onClick={() => props.onTypedChange(props.typed.filter((item) => item.id !== model.id))}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-muted-foreground text-xs">Typed ids are checked on the first request. A wrong id shows as Missing on provider.</p>
      <div className="flex justify-end">
        <Button onClick={props.onContinueTyped}>
          Continue with {props.typed.length} {props.typed.length === 1 ? 'model' : 'models'}
        </Button>
      </div>
    </div>
  );
}

// ── Step 4 · Register models ─────────────────────────────────────────────────

export interface ModelsStepProps {
  choice: ProviderChoice;
  label: string;
  verdict: ProbeVerdict | null;
  picks: ModelPick[];
  onPicksChange: (picks: ModelPick[]) => void;
  capabilities: ProviderService[];
  plansMode: 'all' | 'plans';
  onPlansModeChange: (mode: 'all' | 'plans') => void;
  plans: TenantPlanValue[];
  onPlansChange: (plans: TenantPlanValue[]) => void;
  onRetest: () => void;
}

export function ModelsStep({ choice, label, verdict, picks, onPicksChange, capabilities, plansMode, onPlansModeChange, plans, onPlansChange, onRetest }: ModelsStepProps) {
  const type = choice.kind === 'self-hosted' ? choice.type : null;
  const selected = picks.filter((pick) => pick.selected).length;
  const hidden = picks.filter((pick) => modelIdKind(pick.wireModelId) === 'malformed').length;
  const update = (index: number, change: Partial<ModelPick>) => onPicksChange(picks.map((pick, i) => (i === index ? { ...pick, ...change } : pick)));

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-muted flex flex-wrap items-center justify-between gap-2 rounded-md p-3 text-sm" role="status">
        <span>
          <span className="font-medium">{verdict?.state === 'connected' ? 'Connection works' : verdict?.state === 'no-model-list' ? 'Connected, no model list' : 'Not tested'}</span>
          {verdict ? <span className="text-muted-foreground ml-2">{verdict.message}</span> : null}
        </span>
        <Button variant="outline" size="sm" onClick={onRetest}>
          Test again
        </Button>
      </div>

      {choice.kind === 'cloud' ? (
        <p className="text-sm">
          {verdict?.state === 'connected' ? `${label} lists ${verdict.models.length} models. ` : ''}Cloud models are registered in Model registry once the provider is saved.
        </p>
      ) : (
        <>
          <div>
            <h2 className="text-base font-medium">Choose models to register</h2>
            <p className="text-muted-foreground text-xs">
              Found on {label}.{requiresContextLength(type) ? ` Type the context length: ${PROVIDER_TYPE_COPY[type!].label} does not report it.` : ''}
            </p>
          </div>
          {hidden > 0 ? (
            <p className="text-muted-foreground text-xs">
              {hidden} {hidden === 1 ? 'id' : 'ids'} hidden: the provider listed {hidden === 1 ? 'it' : 'them'} with a name that cannot be used.
            </p>
          ) : null}
          {picks.length === 0 ? (
            <p className="text-muted-foreground text-sm">No models to register. You can register models from the provider’s page later.</p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <Table aria-label="Models to register">
                <TableHeader>
                  <TableRow>
                    <TableHead>Register</TableHead>
                    <TableHead>Model id</TableHead>
                    <TableHead>Capability</TableHead>
                    <TableHead>Context length (tokens)</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {picks.map((pick, index) => {
                    const kind = modelIdKind(pick.wireModelId);
                    if (kind === 'malformed') return null;
                    // Embeddings are provided by HOPE: shown for what they are, never registered here.
                    const embedding = kind === 'embeddings';
                    return (
                      <TableRow key={pick.wireModelId}>
                        <TableCell>
                          <Checkbox
                            aria-label={`Register ${pick.wireModelId}`}
                            checked={pick.selected && !embedding}
                            disabled={embedding}
                            onCheckedChange={(checked) => update(index, { selected: checked === true })}
                          />
                        </TableCell>
                        <TableCell className="font-mono text-xs">{pick.wireModelId}</TableCell>
                        <TableCell>
                          {embedding ? (
                            <span>Embeddings</span>
                          ) : (
                            <NativeSelect aria-label={`Capability for ${pick.wireModelId}`} value={pick.service} onChange={(event) => update(index, { service: event.target.value as ProviderService })}>
                              {capabilities.map((service) => (
                                <NativeSelectOption key={service} value={service}>
                                  {capabilityLabel(service)}
                                </NativeSelectOption>
                              ))}
                            </NativeSelect>
                          )}
                        </TableCell>
                        <TableCell>
                          {embedding ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            <Input
                              aria-label={`Context length for ${pick.wireModelId}`}
                              inputMode="numeric"
                              className="w-32"
                              value={pick.contextLength}
                              onChange={(event) => update(index, { contextLength: event.target.value })}
                            />
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{embedding ? 'Provided by HOPE' : 'Discovered'}</Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          <fieldset className="flex flex-col gap-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">Who can use them</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="register-plans" checked={plansMode === 'all'} onChange={() => onPlansModeChange('all')} className="mt-1" />
              <span>
                All tenants (built-in)
                <span className="text-muted-foreground block text-xs">Tenant admins can switch a model off for their own tenant.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="register-plans" checked={plansMode === 'plans'} onChange={() => onPlansModeChange('plans')} className="mt-1" />
              <span>
                Only tenants on chosen plans
                <span className="text-muted-foreground block text-xs">Other tenants see the model as Not in your plan.</span>
              </span>
            </label>
            <div className="flex flex-wrap gap-4 pl-6">
              {TENANT_PLANS.map((plan) => (
                <div key={plan.value} className="flex items-center gap-2">
                  <Checkbox
                    id={`register-plan-${plan.value}`}
                    disabled={plansMode !== 'plans'}
                    checked={plans.includes(plan.value)}
                    onCheckedChange={(checked) => onPlansChange(checked ? [...plans, plan.value] : plans.filter((item) => item !== plan.value))}
                  />
                  <Label htmlFor={`register-plan-${plan.value}`}>{plan.label}</Label>
                </div>
              ))}
            </div>
            <p className="text-muted-foreground text-xs">
              Applies to the {selected} selected {selected === 1 ? 'model' : 'models'}. You can change it per model in Model registry.
            </p>
          </fieldset>
        </>
      )}
    </div>
  );
}

// ── Done ─────────────────────────────────────────────────────────────────────

export function DoneStep({ name, slug, choice, registered, failures }: { name: string; slug: string; choice: ProviderChoice; registered: number; failures: string[] }) {
  const runtime = choice.kind === 'self-hosted' && hasRuntimeTab(choice.type);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <IconCircleCheck aria-hidden className="text-success size-6" />
        <h2 className="text-lg font-medium">{name} is registered</h2>
      </div>
      <p className="text-sm">
        {registered > 0 ? `${registered} ${registered === 1 ? 'model is' : 'models are'} registered and built-in for the tenants you chose.` : 'No models are registered yet.'}
      </p>
      {failures.length > 0 ? (
        <div role="alert" className="bg-destructive/10 rounded-md p-3 text-sm">
          <p className="font-medium">Some models were not registered</p>
          <ul className="list-disc pl-5">
            {failures.map((failure) => (
              <li key={failure}>{failure}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="flex flex-col gap-2 text-sm">
        <p className="font-medium">Next steps</p>
        <ul className="flex flex-col gap-1">
          {runtime ? <li>Load each model on the provider’s Runtime tab.</li> : null}
          <li>
            <Link href="/task-defaults" className="underline underline-offset-4">
              Set task defaults
            </Link>{' '}
            so tasks use the new models, or let an agent pick them.
          </li>
          <li>
            <Link href="/ai-activity" className="underline underline-offset-4">
              Watch inference activity
            </Link>{' '}
            for its first requests.
          </li>
        </ul>
      </div>
      <div className="flex gap-2">
        <Button asChild>
          <Link href={providerHref(slug)}>Open {name}</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/ai-providers">Back to Providers</Link>
        </Button>
      </div>
    </div>
  );
}
