'use client';

import { useId, useRef, useState } from 'react';
import { IconPlus, IconSparkles, IconTrash } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { useDeclareConnectionModels, useDeclaredModelUsage } from '../api/hooks';
import { DeriveModelsDialog } from './derive-models-dialog';
import {
  MODEL_TASK_TYPES_BY_SERVICE,
  type ConnectionModel,
  type DeclaredConnectionModel,
  type ModelCapabilities,
  type ProviderService,
  type TestProviderConnectionResult,
} from '../api/types';

type AudioFormat = NonNullable<ModelCapabilities['audioFormats']>[number];
type StructuredOutput = NonNullable<ModelCapabilities['structuredOutput']>;

/** The route's own bound (`DeclareConnectionModelsRequest.models`), so the form says it before Save does. */
export const MAX_DECLARED_MODELS = 100;

const AUDIO_FORMATS: readonly { value: AudioFormat; label: string }[] = [
  { value: 'pcm', label: 'PCM' },
  { value: 'wav', label: 'WAV' },
  { value: 'mp3', label: 'MP3' },
];

const STRUCTURED_OUTPUT_OPTIONS: readonly { value: StructuredOutput; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'json_object', label: 'JSON object' },
  { value: 'json_schema', label: 'JSON schema' },
];

/**
 * A row being edited. `slug` is present only on a row the server already named. The capability
 * fields (TASK-1150 C-3) are held as the admin types them — text for the two that are parsed — and
 * are SENT for a custom endpoint, and for a cloud text model (its context size and the fields it already holds); other cloud rows' request bodies are unchanged.
 */
interface DraftModel extends DeclaredConnectionModel {
  slug?: string;
  /** Stable React key — the registry id for a saved row, a client-minted one for a new row (TASK-1080 F27). */
  rowKey: string;
  /** The registry id of a row the server already holds; absent on a row added in this session. */
  modelId?: string;
  contextText: string;
  streaming: boolean | undefined;
  structured: StructuredOutput | '';
  voicesText: string;
  formats: AudioFormat[];
  /** Capabilities the server holds that this editor does not edit; sent back so a save never drops them. */
  kept: Pick<ModelCapabilities, 'supportedGenerationParams' | 'supportsSsml'>;
}

function draftCapabilities(caps: ModelCapabilities | undefined): Pick<DraftModel, 'contextText' | 'streaming' | 'structured' | 'voicesText' | 'formats' | 'kept'> {
  return {
    contextText: caps?.contextLength !== undefined ? String(caps.contextLength) : '',
    streaming: caps?.supportsStreaming,
    structured: caps?.structuredOutput ?? '',
    voicesText: (caps?.voices ?? []).join(', '),
    formats: caps?.audioFormats ?? [],
    kept: {
      ...(caps?.supportedGenerationParams ? { supportedGenerationParams: caps.supportedGenerationParams } : {}),
      ...(caps?.supportsSsml !== undefined ? { supportsSsml: caps.supportsSsml } : {}),
    },
  };
}

function toDraft(model: ConnectionModel): DraftModel {
  return {
    wireModelId: model.wireModelId,
    name: model.name,
    taskType: model.taskType,
    rowKey: model.id,
    modelId: model.id,
    ...draftCapabilities(model.capabilities),
  };
}

function blankDraft(rowKey: string, taskType: string, wireModelId = '', contextLength?: number): DraftModel {
  return { wireModelId, name: wireModelId, taskType, rowKey, ...draftCapabilities(contextLength !== undefined ? { contextLength } : undefined) };
}

/** `null` when the typed context size is not a whole number above zero. A blank field is no opinion (`undefined`). */
function parseContext(text: string): number | undefined | null {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** What a custom endpoint's row sends: only what the service can use, and only what was said. */
function capabilitiesOf(row: DraftModel, service: ProviderService): ModelCapabilities {
  const context = parseContext(row.contextText);
  const voices = row.voicesText
    .split(',')
    .map((voice) => voice.trim())
    .filter(Boolean);
  return {
    ...row.kept,
    ...(row.streaming !== undefined ? { supportsStreaming: row.streaming } : {}),
    ...(service === 'llm' && typeof context === 'number' ? { contextLength: context } : {}),
    ...(service === 'llm' && row.structured ? { structuredOutput: row.structured } : {}),
    ...(service === 'tts' && voices.length > 0 ? { voices } : {}),
    ...(service === 'tts' && row.formats.length > 0 ? { audioFormats: row.formats } : {}),
  };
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
  discoveredCapabilities,
  selfHost = false,
  listingMissing = false,
}: {
  service: ProviderService;
  /** TASK-958 — the CONNECTION this list belongs to. `=== provider` on a default row. */
  slug: string;
  label: string;
  tenantId?: string;
  models: ConnectionModel[];
  discoveredModels?: string[];
  /** TASK-1150 — what the engine reported per discovered id; prefills the context size. */
  discoveredCapabilities?: TestProviderConnectionResult['discoveredCapabilities'];
  /** TASK-1150 AC-37 — a tenant's own OpenAI-compatible endpoint: capabilities are edited and sent. */
  selfHost?: boolean;
  /** TASK-1150 — the last test reached the server, which answered no model listing. */
  listingMissing?: boolean;
}) {
  const uid = useId();
  const taskTypes = MODEL_TASK_TYPES_BY_SERVICE[service] ?? [];
  const declare = useDeclareConnectionModels();
  const [draft, setDraft] = useState<DraftModel[] | null>(null);
  const [removing, setRemoving] = useState<DraftModel | null>(null);
  const [choosing, setChoosing] = useState<string[] | null>(null);
  const usage = useDeclaredModelUsage(removing?.modelId ?? null);
  const keyCounter = useRef(0);
  const newKey = () => `new-${(keyCounter.current += 1)}`;

  const rows = draft ?? models.map(toDraft);
  const defaultTaskType = taskTypes[0]?.value ?? '';
  const dirty = draft !== null;
  const incomplete = rows.some((row) => !row.wireModelId.trim() || !row.name.trim() || !row.taskType);
  const badContext = service === 'llm' && rows.some((row) => parseContext(row.contextText) === null);
  const overLimit = rows.length - MAX_DECLARED_MODELS;
  const discoveredSet = new Set(discoveredModels ?? []);
  const showProvenance = selfHost && discoveredSet.size > 0;

  function edit(next: DraftModel[]) {
    setDraft(next);
  }

  function addDerived(ids: string[]) {
    edit([...rows, ...ids.map((id) => blankDraft(newKey(), defaultTaskType, id, discoveredCapabilities?.[id]?.contextLength))]);
    toast.success(`${ids.length} model${ids.length === 1 ? '' : 's'} added from ${label}. Review the names, then save.`);
  }

  function derive() {
    const known = new Set(rows.map((row) => row.wireModelId.trim()));
    const candidates = (discoveredModels ?? []).filter((id) => !known.has(id));
    if (candidates.length === 0) {
      toast.info(`No new models to add — the provider listed nothing this connection does not already declare.`);
      return;
    }
    if (rows.length >= MAX_DECLARED_MODELS) {
      toast.error(`This connection already declares ${rows.length} models, the most it can hold. Remove some before adding more.`);
      return;
    }
    if (candidates.length > MAX_DECLARED_MODELS - rows.length) {
      setChoosing(candidates);
      return;
    }
    addDerived(candidates);
  }

  function save() {
    declare.mutate(
      {
        service,
        slug,
        tenantId,
        body: {
          models: rows.map((row) => ({
            wireModelId: row.wireModelId.trim(),
            name: row.name.trim(),
            taskType: row.taskType,
            // A cloud text model sends its context size too: the note-plan fallback check needs it. Other cloud rows send nothing.
            ...(selfHost || service === 'llm' ? { capabilities: capabilitiesOf(row, service) } : {}),
            ...(row.slug ? { slug: row.slug } : {}),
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

      {selfHost ? (
        <p className="text-muted-foreground text-xs">
          A server that follows the OpenAI API lists model ids only. Confirm what each model does and what it can do; nothing here is guessed.
        </p>
      ) : null}
      {selfHost && listingMissing ? (
        <p className="text-muted-foreground text-xs">
          This server answered, but it does not list its models. Add each model id by hand.
        </p>
      ) : null}

      {rows.length === 0 ? (
        <p className="text-muted-foreground text-xs italic">
          No models declared yet. Add one, or derive them from the provider after testing the connection.
        </p>
      ) : null}

      {rows.map((row, index) => {
        const patch = (change: Partial<DraftModel>) => edit(rows.map((r, i) => (i === index ? { ...r, ...change } : r)));
        const contextInvalid = service === 'llm' && parseContext(row.contextText) === null;
        // TASK-1150 — a note cannot be planned on a model with no declared window, and `/models` never says.
        const contextMissing = service === 'llm' && row.wireModelId.trim() !== '' && row.contextText.trim() === '';
        const contextHintId = `${uid}-ctx-hint-${index}`;
        const contextHint = contextMissing ? (
          <p id={contextHintId} className="text-warning-strong text-xs">
            Without a context size, this model can&apos;t write clinical notes.
          </p>
        ) : null;
        return (
        <div key={row.rowKey} role="group" aria-label={`Model ${row.wireModelId || 'new'}`} className="flex flex-col gap-2">
        <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Label htmlFor={`${uid}-wire-${index}`} className="text-muted-foreground text-xs">
                Model / deployment id
              </Label>
              {showProvenance && row.wireModelId.trim() ? (
                <Badge
                  variant={discoveredSet.has(row.wireModelId.trim()) ? 'secondary' : 'outline'}
                  title={discoveredSet.has(row.wireModelId.trim()) ? 'The server listed this id.' : 'You typed this id; the server did not list it.'}
                >
                  {discoveredSet.has(row.wireModelId.trim()) ? 'Discovered' : 'Typed'}
                </Badge>
              ) : null}
            </div>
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
        {!selfHost && service === 'llm' ? (
          <div className="flex flex-col gap-1 sm:max-w-xs">
            <Label htmlFor={`${uid}-ctx-${index}`} className="text-muted-foreground text-xs">
              Context size
            </Label>
            <Input
              id={`${uid}-ctx-${index}`}
              inputMode="numeric"
              value={row.contextText}
              onChange={(event) => patch({ contextText: event.target.value })}
              placeholder="tokens, e.g. 128000"
              aria-invalid={contextInvalid ? true : undefined}
              aria-describedby={contextMissing ? contextHintId : undefined}
              className="h-8 text-xs"
            />
            {contextHint}
          </div>
        ) : null}
        {selfHost ? (
          <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex items-center gap-2 self-end pb-1">
              <Checkbox
                id={`${uid}-stream-${index}`}
                checked={row.streaming === true}
                onCheckedChange={(checked) => patch({ streaming: checked === true })}
              />
              <Label htmlFor={`${uid}-stream-${index}`} className="text-xs">
                Streams responses
              </Label>
            </div>
            {service === 'llm' ? (
              <>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${uid}-ctx-${index}`} className="text-muted-foreground text-xs">
                    Context size
                  </Label>
                  <Input
                    id={`${uid}-ctx-${index}`}
                    inputMode="numeric"
                    value={row.contextText}
                    onChange={(event) => patch({ contextText: event.target.value })}
                    placeholder="tokens, e.g. 32768"
                    aria-invalid={contextInvalid ? true : undefined}
                    aria-describedby={contextMissing ? contextHintId : undefined}
                    className="h-8 text-xs"
                  />
                  {contextHint}
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${uid}-structured-${index}`} className="text-muted-foreground text-xs">
                    Structured output
                  </Label>
                  <Select value={row.structured || undefined} onValueChange={(value) => patch({ structured: value as StructuredOutput })}>
                    <SelectTrigger id={`${uid}-structured-${index}`} className="h-8 w-full text-xs">
                      <SelectValue placeholder="Not set" />
                    </SelectTrigger>
                    <SelectContent>
                      {STRUCTURED_OUTPUT_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </>
            ) : null}
            {service === 'tts' ? (
              <>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${uid}-voices-${index}`} className="text-muted-foreground text-xs">
                    Voices
                  </Label>
                  <Input
                    id={`${uid}-voices-${index}`}
                    value={row.voicesText}
                    onChange={(event) => patch({ voicesText: event.target.value })}
                    placeholder="alloy, nova"
                    className="h-8 text-xs"
                  />
                </div>
                <fieldset className="flex flex-wrap items-center gap-3">
                  <legend className="text-muted-foreground mb-1 text-xs">Audio formats</legend>
                  {AUDIO_FORMATS.map((format) => (
                    <span key={format.value} className="flex items-center gap-1.5">
                      <Checkbox
                        id={`${uid}-fmt-${index}-${format.value}`}
                        checked={row.formats.includes(format.value)}
                        onCheckedChange={(checked) =>
                          patch({ formats: checked === true ? [...row.formats, format.value] : row.formats.filter((value) => value !== format.value) })
                        }
                      />
                      <Label htmlFor={`${uid}-fmt-${index}-${format.value}`} className="text-xs">
                        {format.label}
                      </Label>
                    </span>
                  ))}
                </fieldset>
              </>
            ) : null}
          </div>
        ) : null}
        </div>
        );
      })}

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
          onClick={() => edit([...rows, blankDraft(newKey(), defaultTaskType)])}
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
          <Button
            size="sm"
            onClick={save}
            disabled={!dirty || incomplete || badContext || overLimit > 0 || declare.isPending}
            aria-label={`Save model list for ${label}`}
          >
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
      {badContext ? (
        <p className="text-destructive text-xs" role="alert">
          Context size must be a whole number above zero, or left blank.
        </p>
      ) : null}
      {overLimit > 0 ? (
        <p className="text-destructive text-xs" role="alert">
          A connection can declare at most {MAX_DECLARED_MODELS} models. Remove {overLimit} before saving.
        </p>
      ) : null}
      {choosing ? (
        <DeriveModelsDialog
          label={label}
          candidates={choosing}
          room={MAX_DECLARED_MODELS - rows.length}
          hasDeclared={rows.length > 0}
          onAdd={(ids) => {
            setChoosing(null);
            addDerived(ids);
          }}
          onClose={() => setChoosing(null)}
        />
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
