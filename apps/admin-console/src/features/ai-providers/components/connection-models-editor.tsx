'use client';

import { useId, useRef, useState } from 'react';
import { IconPlus, IconSparkles, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { useDeclareConnectionModels, useDeclaredModelUsage } from '../api/hooks';
import { MODEL_TASK_TYPES_BY_SERVICE, type ConnectionModel, type DeclaredConnectionModel, type ProviderService } from '../api/types';

/** A row being edited. `slug` is present only on a row the server already named. */
interface DraftModel extends DeclaredConnectionModel {
  slug?: string;
  /** Stable React key — the registry id for a saved row, a client-minted one for a new row (TASK-1080 F27). */
  rowKey: string;
  /** The registry id of a row the server already holds; absent on a row added in this session. */
  modelId?: string;
}

function toDraft(model: ConnectionModel): DraftModel {
  return { wireModelId: model.wireModelId, name: model.name, taskType: model.taskType, rowKey: model.id, modelId: model.id };
}

/**
 * TASK-890 §3.7a (OD-A) — the models a tenant's connection serves, edited beside
 * the credential that reaches them.
 *
 * This is the second half of "provider and model together": the card above says
 * WHERE the vendor account is, this says WHICH models it serves, and each row
 * becomes a registry model an agent can bind. Three things make it safe to use:
 *
 *  - **the list is the fact.** Save sends the WHOLE list, and the server
 *     withdraws whatever left it. The button says so.
 *  - **names are the server's.** The slug an agent binds is generated from the
 *     CONNECTION's slug and the wire id (TASK-958 D-5), so two accounts of one
 *     vendor mint distinct model slugs; nothing here invents one. A save refused with
 *     `BYO_SLUG_SHADOWS_PLATFORM` is surfaced verbatim, because the fix (use the
 *     suggested `byo-…` name) is a decision for the admin, not for this form.
 *  - **"Derive from provider" needs no typing.** It fills from the ids the last
 *     "Test connection" listed — the same call that proved the credential.
 */
export function ConnectionModelsEditor({
  service,
  slug,
  label,
  tenantId,
  models,
  discoveredModels,
}: {
  service: ProviderService;
  /** TASK-958 — the CONNECTION this list belongs to. `=== provider` on a default row. */
  slug: string;
  label: string;
  tenantId?: string;
  models: ConnectionModel[];
  discoveredModels?: string[];
}) {
  const uid = useId();
  const taskTypes = MODEL_TASK_TYPES_BY_SERVICE[service] ?? [];
  const declare = useDeclareConnectionModels();
  const [draft, setDraft] = useState<DraftModel[] | null>(null);
  const [removing, setRemoving] = useState<DraftModel | null>(null);
  const usage = useDeclaredModelUsage(removing?.modelId ?? null);
  const keyCounter = useRef(0);
  const newKey = () => `new-${(keyCounter.current += 1)}`;

  const rows = draft ?? models.map(toDraft);
  const defaultTaskType = taskTypes[0]?.value ?? '';
  const dirty = draft !== null;
  const incomplete = rows.some((row) => !row.wireModelId.trim() || !row.name.trim() || !row.taskType);

  function edit(next: DraftModel[]) {
    setDraft(next);
  }

  function derive() {
    const known = new Set(rows.map((row) => row.wireModelId.trim()));
    const added = (discoveredModels ?? [])
      .filter((id) => !known.has(id))
      .map((id) => ({ wireModelId: id, name: id, taskType: defaultTaskType, rowKey: newKey() }) satisfies DraftModel);
    if (added.length === 0) {
      toast.info(`No new models to add — the provider listed nothing this connection does not already declare.`);
      return;
    }
    edit([...rows, ...added]);
    toast.success(`${added.length} model${added.length === 1 ? '' : 's'} added from ${label}. Review the names, then save.`);
  }

  function save() {
    declare.mutate(
      {
        service,
        slug,
        tenantId,
        body: {
          models: rows.map(({ wireModelId, name, taskType, slug }) => ({
            wireModelId: wireModelId.trim(),
            name: name.trim(),
            taskType,
            ...(slug ? { slug } : {}),
          })),
        },
      },
      {
        onSuccess: () => {
          toast.success(`${label} models saved`);
          setDraft(null);
        },
        // A shadow conflict carries the platform row and a suggested name; the
        // admin decides, so the message is shown rather than auto-applied.
        onError: (error) => toast.error(error.message),
      },
    );
  }

  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={`${uid}-help`}>
      <legend className="text-muted-foreground text-xs font-medium">Models this connection serves</legend>
      <p id={`${uid}-help`} className="text-muted-foreground text-xs">
        Each model becomes a registry entry your agents can bind. Saving replaces the whole list — a model you remove here is withdrawn, and an agent
        still bound to it fails its next publish. Names are generated by the server and stay stable.
      </p>

      {rows.length === 0 ? (
        <p className="text-muted-foreground text-xs italic">
          No models declared yet. Add one, or derive them from the provider after testing the connection.
        </p>
      ) : null}

      {rows.map((row, index) => (
        <div key={row.rowKey} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${uid}-wire-${index}`} className="text-muted-foreground text-xs">
              Model / deployment id
            </Label>
            <Input
              id={`${uid}-wire-${index}`}
              value={row.wireModelId}
              onChange={(event) => edit(rows.map((r, i) => (i === index ? { ...r, wireModelId: event.target.value } : r)))}
              placeholder="gpt-4o-mini"
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${uid}-name-${index}`} className="text-muted-foreground text-xs">
              Display name
            </Label>
            <Input
              id={`${uid}-name-${index}`}
              value={row.name}
              onChange={(event) => edit(rows.map((r, i) => (i === index ? { ...r, name: event.target.value } : r)))}
              placeholder="GPT-4o mini (production)"
              className="h-8 text-xs"
            />
          </div>
          <div className="flex items-center gap-1">
            <Select value={row.taskType} onValueChange={(value) => edit(rows.map((r, i) => (i === index ? { ...r, taskType: value } : r)))}>
              <SelectTrigger id={`${uid}-task-${index}`} aria-label={`Task for ${row.wireModelId || 'this model'}`} className="h-8 w-full text-xs sm:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {taskTypes.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => (row.modelId ? setRemoving(row) : edit(rows.filter((_, i) => i !== index)))}
              aria-label={`Remove ${row.wireModelId || 'this model'}`}
            >
              <IconTrash aria-hidden />
            </Button>
          </div>
        </div>
      ))}

      {/*
        TASK-958 — both names carry the CONNECTION, because a tenant now holds
        several accounts of one vendor and each card renders its own copy of this
        editor. Two page-level buttons called "Add model" leave a screen-reader
        user no way to tell which account they are adding to (the save button and
        the row deletes were already scoped; these two were not). The visible
        label is unchanged and the accessible name STARTS with it — WCAG 2.5.3
        Label in Name, so a speech-input user can still say what they see.
      */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => edit([...rows, { wireModelId: '', name: '', taskType: defaultTaskType, rowKey: newKey() }])}
          aria-label={`Add model to ${label}`}
        >
          <IconPlus aria-hidden />
          Add model
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={derive}
          disabled={!discoveredModels || discoveredModels.length === 0}
          aria-label={`Derive from provider for ${label}`}
          title={discoveredModels?.length ? undefined : 'Run "Test connection" first — the provider lists its models during the probe.'}
        >
          <IconSparkles aria-hidden />
          Derive from provider
        </Button>
        {discoveredModels?.length ? <Badge variant="secondary">{discoveredModels.length} listed by provider</Badge> : null}
        <div className="ml-auto flex items-center gap-2">
          {dirty ? (
            <Button variant="ghost" size="sm" onClick={() => setDraft(null)} disabled={declare.isPending}>
              Discard changes
            </Button>
          ) : null}
          <Button size="sm" onClick={save} disabled={!dirty || incomplete || declare.isPending} aria-label={`Save the ${label} model list`}>
            {declare.isPending ? <Spinner /> : null}
            Save model list
          </Button>
        </div>
      </div>
      {incomplete ? (
        <p className="text-destructive text-xs" role="alert">
          Every model needs an id, a display name and a task.
        </p>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) setRemoving(null);
        }}
        destructive
        title={`Remove ${removing?.wireModelId || 'this model'}?`}
        description="The model leaves this connection when you save the list, and an agent still bound to it fails its next publish."
        body={
          usage.isPending ? (
            <div role="status" aria-label="Checking what uses this model" className="flex flex-col gap-2">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : usage.error ? (
            <p className="text-sm">Couldn’t check what uses this model. Removing it may break an agent bound to it.</p>
          ) : usage.data && usage.data.referrers.length > 0 ? (
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-medium">Still used by ({usage.data.referrers.length})</p>
              <ul aria-label="Referrers" className="flex flex-col gap-1 rounded-md border p-2">
                {usage.data.referrers.map((referrer) => (
                  <li key={`${referrer.kind}:${referrer.id}`} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-muted-foreground font-mono text-xs">{referrer.kind}</span>
                    <span>{referrer.name}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-sm">Nothing references this model.</p>
          )
        }
        confirmLabel="Remove model"
        onConfirm={() => {
          const target = removing;
          setRemoving(null);
          if (target) edit(rows.filter((row) => row.rowKey !== target.rowKey));
        }}
      />
    </fieldset>
  );
}
