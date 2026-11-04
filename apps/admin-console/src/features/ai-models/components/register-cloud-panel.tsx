'use client';

import { useId, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { MODEL_TASK_TYPES_BY_SERVICE } from '@/features/ai-providers/api/types';
import { cloudProvidersFor } from '@/features/ai-providers/components/provider-meta';
import { GatewayError } from '@/shared/api';
import { useCreateModel, usePlatformConnections } from '../api/hooks';
import { CLOUD_MODEL_SERVICES, buildCloudModelRequest, cloudLibraryFor, cloudModelSlug, hasSluggableContent, isValidModelSlug, type CloudModelService } from './cloud-model-wiring';
import { AdvancedDisclosure, Field, ModelSummaryCard, SummarySkeleton } from './register-parts';

const SERVICE_LABELS: Record<CloudModelService, string> = { llm: 'Text generation', stt: 'Speech-to-text', tts: 'Text-to-speech' };

/**
 * The vendors a platform model can be registered under, from the list the AI providers screen renders
 * its cards from. A vendor can appear under two capabilities (OpenAI serves `llm` and `stt`) and a
 * connection belongs to one, so an option is the PAIR.
 */
const PROVIDER_GROUPS = CLOUD_MODEL_SERVICES.map((service) => ({
  service,
  label: SERVICE_LABELS[service],
  options: cloudProvidersFor(service).flatMap((meta) => {
    const library = cloudLibraryFor(service, meta.id);
    return library ? [{ value: `${service}:${meta.id}`, service, provider: meta.id, label: meta.label, library }] : [];
  }),
}));

const PROVIDER_OPTIONS = PROVIDER_GROUPS.flatMap((group) => group.options);

/** Everything the Cloud provider tab needs — hoisted into the sheet so its footer can submit. */
export function useCloudRegistration(onRegistered: () => void) {
  const [providerValue, setProviderValue] = useState('');
  const [wireModelId, setWireModelId] = useState('');
  const [name, setName] = useState('');
  const [taskType, setTaskType] = useState('');
  const [slug, setSlug] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const mutation = useCreateModel();

  const option = PROVIDER_OPTIONS.find((candidate) => candidate.value === providerValue);
  const connections = usePlatformConnections(option?.service);
  const taskTypes = option ? (MODEL_TASK_TYPES_BY_SERVICE[option.service] ?? []) : [];

  const wireId = wireModelId.trim();
  const displayName = name.trim();
  const slugOverride = slug.trim();
  const derivedSlug = option && hasSluggableContent(wireId) ? cloudModelSlug(option.provider, wireId) : '';
  const effectiveSlug = slugOverride || derivedSlug;

  const invalidReason = !option
    ? 'Choose a provider.'
    : !wireId
      ? 'Enter the vendor model id.'
      : !hasSluggableContent(wireId)
        ? 'The vendor model id needs at least one letter or digit.'
        : !displayName
          ? 'Enter a display name.'
          : !isValidModelSlug(effectiveSlug)
            ? 'The slug must be lowercase letters and digits joined by hyphens, 2 to 100 characters.'
            : null;

  // The row the runtime reads for this vendor when a tenant has no key of its own: the DEFAULT one.
  const platformRow = option ? connections.data?.find((row) => row.provider === option.provider && (row.isDefault ?? true)) : undefined;
  const hasPlatformKey = platformRow !== undefined && platformRow.enabled && platformRow.hasKey;

  // The gateway keeps the connection's deployment on the wire for every SYSTEM Azure OpenAI row, and the
  // adapter prefers it over the model id, so a different id entered here would not be what is called.
  const connectionDeployment = option?.value === 'llm:azure' ? platformRow?.deploymentName?.trim() : undefined;
  const overridingDeployment = connectionDeployment && wireId && connectionDeployment !== wireId ? connectionDeployment : null;

  function selectProvider(next: string) {
    setProviderValue(next);
    const service = PROVIDER_OPTIONS.find((candidate) => candidate.value === next)?.service;
    // A task belongs to one capability, so a task of the previous one would not be served here.
    setTaskType(service ? (MODEL_TASK_TYPES_BY_SERVICE[service]?.[0]?.value ?? '') : '');
  }

  function submit() {
    if (!option || invalidReason || mutation.isPending) return;
    mutation.mutate(
      buildCloudModelRequest({ service: option.service, provider: option.provider, library: option.library, wireModelId: wireId, name: displayName, taskType, slug: effectiveSlug }),
      {
        onSuccess: (model) => {
          toast.success(`${model.name} registered on ${option.label}`);
          onRegistered();
        },
        // The route words a taken slug as a 400, and the way out is under Advanced.
        onError: (error) => {
          if ((error instanceof GatewayError && error.status === 409) || /slug/i.test(error.message)) setAdvancedOpen(true);
        },
      },
    );
  }

  function reset() {
    mutation.reset();
    setProviderValue('');
    setWireModelId('');
    setName('');
    setTaskType('');
    setSlug('');
    setAdvancedOpen(false);
  }

  return {
    option,
    providerValue,
    selectProvider,
    wireModelId,
    setWireModelId,
    name,
    setName,
    taskType,
    setTaskType,
    taskTypes,
    slug,
    setSlug,
    derivedSlug,
    effectiveSlug,
    advancedOpen,
    setAdvancedOpen,
    connections,
    hasPlatformKey,
    overridingDeployment,
    error: mutation.error,
    isPending: mutation.isPending,
    disabledReason: mutation.isPending ? null : invalidReason,
    submit,
    reset,
  };
}

export type CloudRegistration = ReturnType<typeof useCloudRegistration>;

function PlatformKeyStatus({ cloud }: { cloud: CloudRegistration }) {
  const { option, connections } = cloud;
  if (!option) return null;
  if (connections.isPending) return <SummarySkeleton label="Checking the platform connection" />;
  if (connections.isError) {
    return <p className="text-muted-foreground text-sm">Could not check the platform connection for {option.label}. You can still register this model.</p>;
  }
  if (cloud.hasPlatformKey) {
    return <p className="text-muted-foreground text-sm">{option.label} has a platform key on AI providers.</p>;
  }
  return (
    <div className="flex flex-col gap-1 rounded-md border p-3 text-sm">
      <p>
        {option.label} has no enabled platform connection with a key. You can register this model now, but only tenants with their own key can run it until one exists.
      </p>
      <Link href="/ai-providers" className="w-fit underline underline-offset-4">
        Add a key on AI providers
      </Link>
    </div>
  );
}

export function RegisterCloudPanel({ cloud, formId }: { cloud: CloudRegistration; formId: string }) {
  const uid = useId();
  const taskLabel = cloud.taskTypes.find((task) => task.value === cloud.taskType)?.label;
  return (
    <form
      id={formId}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        cloud.submit();
      }}
      className="flex flex-col gap-4"
    >
      <p className="text-muted-foreground text-sm">
        Registers a model a cloud vendor hosts, with no weights to download. API keys are not entered here.{' '}
        <Link href="/ai-providers" className="text-foreground underline underline-offset-4">
          Manage keys on AI providers
        </Link>
        .
      </p>

      <Field id={`${uid}-provider`} label="Provider" required>
        <Select value={cloud.providerValue} onValueChange={cloud.selectProvider}>
          <SelectTrigger id={`${uid}-provider`} className="w-full">
            <SelectValue placeholder="Select a provider">{cloud.option ? `${cloud.option.label} · ${SERVICE_LABELS[cloud.option.service]}` : undefined}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {PROVIDER_GROUPS.map((group) => (
              <SelectGroup key={group.service}>
                <SelectLabel>{group.label}</SelectLabel>
                {group.options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <div aria-live="polite">
        <PlatformKeyStatus cloud={cloud} />
      </div>

      <Field
        id={`${uid}-wire`}
        label="Vendor model id"
        required
        hint={
          <>
            The id the vendor answers to, for example <span className="font-mono">gpt-4o-mini</span> or <span className="font-mono">saaras:v4</span>.
          </>
        }
      >
        <Input
          id={`${uid}-wire`}
          value={cloud.wireModelId}
          onChange={(event) => cloud.setWireModelId(event.target.value)}
          className="font-mono"
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>

      <div aria-live="polite">
        {cloud.overridingDeployment ? (
          <p className="rounded-md border p-3 text-sm">
            Requests for this model will use the deployment <span className="font-mono break-all">{cloud.overridingDeployment}</span>, not the id entered, because the connection’s deployment serves every platform Azure model.
          </p>
        ) : null}
      </div>

      <Field id={`${uid}-task`} label="Task type" required hint={cloud.option ? undefined : 'Choose a provider first.'}>
        <Select value={cloud.taskType} onValueChange={cloud.setTaskType} disabled={!cloud.option}>
          <SelectTrigger id={`${uid}-task`} className="w-full">
            <SelectValue placeholder="Select a task">{taskLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {cloud.taskTypes.map((task) => (
              <SelectItem key={task.value} value={task.value}>
                {task.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field id={`${uid}-name`} label="Display name" required>
        <Input id={`${uid}-name`} value={cloud.name} onChange={(event) => cloud.setName(event.target.value)} maxLength={255} autoComplete="off" />
      </Field>

      {cloud.option && cloud.derivedSlug ? (
        <ModelSummaryCard
          title={<span>{cloud.option.label}</span>}
          rows={[
            { label: 'Slug', value: <span className="font-mono">{cloud.effectiveSlug}</span> },
            { label: 'Library', value: <span className="font-mono">{cloud.option.library}</span> },
            { label: 'Weights', value: 'None. The vendor hosts this model.' },
          ]}
        />
      ) : null}

      {cloud.error ? (
        <p role="alert" className="text-destructive text-sm">
          {cloud.error.message}
        </p>
      ) : null}

      {cloud.option && cloud.derivedSlug ? (
        <AdvancedDisclosure open={cloud.advancedOpen} onOpenChange={cloud.setAdvancedOpen}>
          <Field id={`${uid}-slug`} label="Slug" hint="Leave empty to use the suggested slug.">
            <Input id={`${uid}-slug`} value={cloud.slug} onChange={(event) => cloud.setSlug(event.target.value)} className="font-mono" placeholder={cloud.derivedSlug} maxLength={100} autoComplete="off" spellCheck={false} />
          </Field>
        </AdvancedDisclosure>
      ) : null}
    </form>
  );
}
