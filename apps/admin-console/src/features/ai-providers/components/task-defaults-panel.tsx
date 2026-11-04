'use client';

import { useId, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { ElectDefaultError, useElectTaskDefault, useProviderConnections, useRoutingBindings } from '../api/hooks';
import { getProviderConnection } from '../api/client';
import { providerConnectionKeys } from '../api/keys';
import {
  SELF_HOST_TASKS,
  connectionSlugOf,
  type ProviderConnection,
  type ProviderService,
  type RoutingBinding,
} from '../api/types';

/** The task types a task's default may bind, so a guardrail or diarization model is not offered for text. */
const TASK_TYPES: Record<ProviderService, readonly string[]> = {
  llm: ['TEXT_GENERATION', 'TEXT2TEXT_GENERATION', 'SUMMARIZATION', 'TRANSLATION'],
  stt: ['AUTOMATIC_SPEECH_RECOGNITION'],
  tts: ['TEXT_TO_SPEECH', 'TEXT_TO_AUDIO'],
  embeddings: [],
  rerank: [],
  vector: [],
  'model-registry': [],
};

interface Candidate {
  value: string;
  connectionId: string;
  modelId: string;
  label: string;
}

/** Every model the tenant has declared on its own enabled connections for one service. */
function useCandidates(service: ProviderService, tenantId: string | undefined, enabled: boolean): { candidates: Candidate[]; isPending: boolean } {
  const list = useProviderConnections(service, tenantId, enabled);
  const own = useMemo(
    () => (Array.isArray(list.data) ? (list.data as ProviderConnection[]) : []).filter((row) => row.managedBy === undefined && row.enabled && row.id),
    [list.data],
  );
  const details = useQueries({
    queries: own.map((row) => ({
      queryKey: providerConnectionKeys.row(service, connectionSlugOf(row), tenantId),
      queryFn: () => getProviderConnection(service, connectionSlugOf(row), tenantId),
      enabled,
    })),
  });

  const candidates = useMemo(
    () =>
      own.flatMap((row, index) =>
        (details[index]?.data?.data.models ?? [])
          .filter((model) => TASK_TYPES[service].includes(model.taskType))
          .map((model) => ({
            value: `${row.id}|${model.id}`,
            connectionId: row.id!,
            modelId: model.id,
            label: `${model.name} · ${row.name?.trim() || connectionSlugOf(row)}`,
          })),
      ),
    // `details` is a new array on every render; its data identity is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [own, service, ...details.map((detail) => detail.data)],
  );
  return { candidates, isPending: list.isPending || details.some((detail) => detail.isPending) };
}

function TaskDefaultCard({
  task,
  tenantId,
  bindings,
  enabled,
}: {
  task: (typeof SELF_HOST_TASKS)[number];
  tenantId: string;
  bindings: readonly RoutingBinding[];
  enabled: boolean;
}) {
  const uid = useId();
  const { candidates, isPending } = useCandidates(task.service, tenantId, enabled);
  const elect = useElectTaskDefault();
  const [choice, setChoice] = useState('');
  const [failure, setFailure] = useState<string | null>(null);

  const forTask = bindings.filter((binding) => binding.taskKey === task.taskKey);
  const current = forTask.find((binding) => binding.isDefault && binding.enabled);
  const currentLabel = current
    ? (candidates.find((candidate) => candidate.connectionId === current.providerConnectionId && candidate.modelId === current.modelId)?.label ??
      current.displayName ??
      'a model')
    : null;
  const picked = candidates.find((candidate) => candidate.value === choice);

  function submit() {
    if (!picked) return;
    setFailure(null);
    const existing = forTask.find((binding) => binding.providerConnectionId === picked.connectionId && binding.modelId === picked.modelId);
    elect.mutate(
      { tenantId, taskKey: task.taskKey, displayName: picked.label, providerConnectionId: picked.connectionId, modelId: picked.modelId, existing },
      {
        onSuccess: () => {
          setChoice('');
          toast.success(`${picked.label} is now the ${task.label.toLowerCase()} default`);
        },
        onError: (error) => {
          const step = error instanceof ElectDefaultError ? error.step : 'create';
          const found = existing !== undefined;
          setFailure(
            step === 'create'
              ? `Nothing was saved. ${error.message}`
              : step === 'activate'
                ? `The configuration was ${found ? 'found' : 'created'} but not activated: ${error.message} Nothing is the default yet.`
                : `The configuration is active, but it could not be made the default: ${error.message} The platform default is still used.`,
          );
        },
      },
    );
  }

  return (
    <div role="group" aria-label={task.label} className="bg-card text-card-foreground flex flex-col gap-3 rounded-lg border p-4">
      <h3 className="text-sm font-medium">{task.label}</h3>
      {current ? (
        <p className="text-sm">
          Your default: <span className="font-medium">{currentLabel}</span>
        </p>
      ) : (
        <p className="text-muted-foreground text-sm">No default set. The platform default is used.</p>
      )}
      {isPending ? (
        <Skeleton aria-hidden className="h-9 w-full" />
      ) : candidates.length === 0 ? (
        <p className="text-muted-foreground text-xs">Declare a model on one of your connections to choose it here.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-model`} className="text-muted-foreground text-xs">
            Default model
          </Label>
          <NativeSelect id={`${uid}-model`} value={choice} onChange={(event) => setChoice(event.target.value)}>
            <NativeSelectOption value="">Choose a model</NativeSelectOption>
            {candidates.map((candidate) => (
              <NativeSelectOption key={candidate.value} value={candidate.value}>
                {candidate.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      )}
      {failure ? (
        <p role="alert" className="text-destructive text-xs">
          {failure}
        </p>
      ) : null}
      <div>
        <Button size="sm" onClick={submit} disabled={!picked || elect.isPending}>
          {elect.isPending ? <Spinner /> : null}
          Set default
        </Button>
      </div>
    </div>
  );
}

/**
 * TASK-1150 AC-38 — the tenant's default model and provider for each task.
 *
 * One panel per task (text, speech-to-text, text-to-speech), electing through `admin/routing-policies`.
 * Order of use (OD-4): the model an agent selects, then this default, then the platform default.
 *
 * That plane is SUPER_ADMIN-only on the gateway today. A tenant admin's list is a 403, which is shown
 * as a statement about who sets these, not as a failure and not as an empty control. If the gateway
 * later opens it, the panel needs no change: the same calls simply succeed.
 */
export function TaskDefaultsPanel({ tenantId, enabled = true }: { tenantId?: string; enabled?: boolean }) {
  const bindings = useRoutingBindings(tenantId ?? '', enabled);
  const forbidden = bindings.error instanceof GatewayError && bindings.error.status === 403;

  return (
    <section className="flex flex-col gap-3" aria-labelledby="task-defaults">
      <div>
        <h2 id="task-defaults" className="text-sm font-medium">
          Task defaults
        </h2>
        <p className="text-muted-foreground text-xs">
          Order of use: the model an agent selects, then the default you set here, then the platform default.
        </p>
      </div>
      {forbidden ? (
        <p className="text-muted-foreground text-sm">Task defaults are set by a platform administrator for now. Until that changes, the platform default is used.</p>
      ) : bindings.isPending || !tenantId ? (
        <div aria-hidden className="grid gap-4 lg:grid-cols-3">
          {SELF_HOST_TASKS.map((task) => (
            <Skeleton key={task.taskKey} className="h-40 w-full" />
          ))}
        </div>
      ) : bindings.error ? (
        <p role="alert" className="text-destructive text-sm">
          Task defaults could not be read: {bindings.error.message}
        </p>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-3">
          {SELF_HOST_TASKS.map((task) => (
            <TaskDefaultCard key={task.taskKey} task={task} tenantId={tenantId} bindings={bindings.data ?? []} enabled={enabled} />
          ))}
        </div>
      )}
    </section>
  );
}
