'use client';

import { Fragment, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AGENT_IO_DEFAULTS, AGENT_TAG_PATTERN } from '@arcaai/workflow-contract';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { GatewayError } from '@/shared/api';
import { useSession } from '@/shared/auth';
import { useContextSchemaOptions, useDocumentTemplateCatalog } from '@/shared/catalog';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { usePromptTemplateQuickView } from '@/shared/prompt-picker';
import { TagsField } from '@/shared/tags-field';
import {
  AGENT_TASKS,
  AGENT_TASK_LABEL,
  AgentIoSummary,
  ContextSchemaField,
  InstructionBindingForm,
  JsonField,
  ModelPicker,
  fallbackModelOptionLabel,
  fragmentsReplacedBy,
  generationFacts,
  getAgent,
  instructionFromBinding,
  instructionToBinding,
  taskSwitchFacts,
  useAgentLineageBySlug,
  useAgentLineageVersions,
  useCreateAgent,
  useNewAgentVersion,
  usePublishAgent,
  useTaskModelCatalogue,
  useUpdateAgent,
  type Agent,
  type AgentFallbackEntry,
  type AgentFinding,
  type AgentProblemBody,
  type AgentTask,
  type CreateAgentRequest,
  type Fact,
  type InstructionBindingValue,
  type UpdateAgentRequest,
} from './agents-feature';
import { documentTemplateSlugOf, withDocumentTemplate } from './instruction-extras';
import { capabilitiesOf, hasEditablePath, type WithCapabilities } from './capabilities';
import { AgentSimpleParameters } from './simple-parameters';

/**
 * TASK-1036 W2 (§8.6) — four plain steps. The raw "Input / Output contract" step is gone: a tenant
 * sees the standard inputs and outputs as a table on Settings, a super admin also gets the JSON
 * contract there, collapsed.
 */
const CREATE_STEPS = ['Basics', 'Model & prompt', 'Settings', 'Review'] as const;
/** Editing a published agent (Studio, OD-12): the lineage, task and contract are fixed; model, prompt and settings change. */
const EDIT_STEPS = ['Model & prompt', 'Settings', 'Review'] as const;
type Step = (typeof CREATE_STEPS)[number];

const TAG_GRAMMAR_HINT = 'Agent tags are key:value — lower-case letters, digits, "-" and "_" (the value also allows "."), e.g. dept:cardiology.';
const validateAgentTag = (tag: string) => (AGENT_TAG_PATTERN.test(tag) ? null : `"${tag}" is not a valid agent tag. ${TAG_GRAMMAR_HINT}`);

/** No instruction authored yet — defaults to template mode with nothing chosen. */
const NO_INSTRUCTION: InstructionBindingValue = instructionToBinding(null, null, null);

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    // TASK-1080 C1 #23 — cutting at 80 can leave a separator at the end, which the slug grammar refuses.
    .replace(/[-_]+$/, '');
}

/** TASK-1080 C1 #23 — the slug grammar, and what is wrong with a slug in words (`null` = valid). */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9_\-]{0,78}[a-z0-9]$/;
/**
 * TASK-1094 — the same grammar for the input's `pattern` attribute. Browsers compile `pattern` with
 * the `v` flag, where an unescaped `-` inside a class is a SyntaxError, so the attribute was
 * silently ignored. The `-` is escaped here (and above, so the one rule has one spelling).
 */
export const SLUG_INPUT_PATTERN = '[a-z0-9][a-z0-9_\\-]{0,78}[a-z0-9]';
function slugProblem(slug: string): string | null {
  if (slug === '' || SLUG_PATTERN.test(slug)) return null;
  if (slug.length < 2) return 'A slug needs at least 2 characters.';
  if (slug.length > 80) return 'A slug can be at most 80 characters.';
  if (/[^a-z0-9_-]/.test(slug)) return 'Use only lower-case letters, digits, "-" and "_".';
  return 'A slug must start and end with a letter or digit.';
}

interface WizardState {
  task: AgentTask;
  name: string;
  slug: string;
  slugTouched: boolean;
  description: string;
  modelId: string;
  fallbacks: AgentFallbackEntry[];
  binding: InstructionBindingValue;
  initialPrompt: string;
  hotwords: string;
  /** TASK-930 — the NER label set, comma-separated in the field and split on submit (same shape as `hotwords`). */
  labels: string;
  parameters: Record<string, unknown>;
  inputSchema: Record<string, unknown> | null;
  outputSchema: Record<string, unknown> | null;
  /** TASK-1036 OD-7 — `instruction.documentTemplate.slug` (TEXT_GENERATION); always resolves the latest approved version. */
  documentTemplateSlug?: string | null;
  tags?: string[];
}

export const INITIAL_WIZARD_STATE: WizardState = {
  task: 'TEXT_GENERATION',
  name: '',
  slug: '',
  slugTouched: false,
  description: '',
  modelId: '',
  fallbacks: [],
  binding: NO_INSTRUCTION,
  initialPrompt: '',
  hotwords: '',
  labels: '',
  parameters: {},
  inputSchema: null,
  outputSchema: null,
  documentTemplateSlug: null,
  tags: [],
};

/**
 * TASK-1080 C1 #22 — whether switching the task would throw away answers: the model, fallbacks,
 * prompt, settings and contract all belong to ONE task, so a switch resets them.
 */
export function taskSwitchLoses(state: WizardState): boolean {
  return (
    state.modelId !== '' ||
    state.fallbacks.length > 0 ||
    Boolean(state.documentTemplateSlug) ||
    stableKey(state.binding) !== stableKey(NO_INSTRUCTION) ||
    Object.keys(state.parameters).length > 0 ||
    state.initialPrompt !== '' ||
    state.hotwords !== '' ||
    state.labels !== '' ||
    state.inputSchema !== null ||
    state.outputSchema !== null
  );
}

function instructionOf(state: WizardState): Record<string, unknown> | undefined {
  let instruction: Record<string, unknown> | undefined;
  if (state.task === 'TEXT_GENERATION') {
    instruction = withDocumentTemplate(instructionFromBinding(state.binding), state.documentTemplateSlug ?? null);
  } else if (state.task === 'SPEECH_TO_TEXT') {
    const hotwords = state.hotwords
      .split(',')
      .map((word) => word.trim())
      .filter(Boolean);
    instruction = { ...(state.initialPrompt ? { initialPrompt: state.initialPrompt } : {}), ...(hotwords.length ? { hotwords } : {}) };
  } else if (state.task === 'NAMED_ENTITY_RECOGNITION') {
    // TASK-930 — a NER agent's instruction is its LABEL SET and nothing else. Omitted entirely
    // when empty: a fixed-label checkpoint (`medical-ner`) carries its own taxonomy, so an
    // empty `labels: []` would be a declaration the author did not make.
    const labels = state.labels
      .split(',')
      .map((label) => label.trim())
      .filter(Boolean);
    instruction = labels.length ? { labels } : undefined;
  }
  return instruction && Object.keys(instruction).length ? instruction : undefined;
}

/**
 * TASK-1069 P-1 — a text agent's reasoning defaults to OFF, and the default is WRITTEN: the editor
 * shows an absent posture as "Off", and a harness `core.agent` call forwards only the agent's own
 * block (absent there lets a thinking model think). An admin's own choice is never touched.
 */
function withReasoningDefault(task: AgentTask, parameters: Record<string, unknown>): Record<string, unknown> {
  if (task !== 'TEXT_GENERATION') return parameters;
  const generation = parameters.generation;
  const block = generation && typeof generation === 'object' && !Array.isArray(generation) ? (generation as Record<string, unknown>) : {};
  if (block.reasoning !== undefined) return parameters;
  return { ...parameters, generation: { ...block, reasoning: { enabled: false } } };
}

export function buildCreateRequest(state: WizardState): CreateAgentRequest {
  const instruction = instructionOf(state);
  const parameters = withReasoningDefault(state.task, state.parameters);
  return {
    slug: state.slug,
    name: state.name.trim(),
    ...(state.description.trim() ? { description: state.description.trim() } : {}),
    task: state.task,
    modelId: state.modelId,
    ...(state.task === 'TEXT_GENERATION' && state.binding.contextSchemaId
      ? { contextSchemaId: state.binding.contextSchemaId, contextSchemaVersionNumber: state.binding.contextSchemaVersionNumber }
      : {}),
    ...(state.fallbacks.length ? { fallbacks: state.fallbacks } : {}),
    ...(instruction ? { instruction } : {}),
    ...(Object.keys(parameters).length ? { parameters } : {}),
    ...(state.inputSchema ? { inputSchema: state.inputSchema } : {}),
    ...(state.outputSchema ? { outputSchema: state.outputSchema } : {}),
    ...(state.tags?.length ? { tags: state.tags } : {}),
  };
}

/** Why the Next button is disabled on `step` — the visible reason beside it (rule 11 §5). */
const NEXT_BLOCKED_REASON = {
  Basics: 'Enter a name and a valid slug (2–80 lowercase letters, digits, "-" or "_") to continue.',
  model: 'Pick a model to continue.',
  prompt: 'Choose a prompt, or write an instruction, to continue.',
} as const;

function stringField(instruction: Record<string, unknown> | null, key: string): string {
  const value = instruction?.[key];
  return typeof value === 'string' ? value : '';
}

/** The wizard state an existing agent version edits from — the inverse of `buildEditPatch`. */
export function stateFromAgent(agent: Agent): WizardState {
  const instruction = agent.instruction as Record<string, unknown> | null;
  const hotwords = instruction?.hotwords;
  const labels = instruction?.labels;
  return {
    task: agent.task,
    name: agent.name,
    slug: agent.slug,
    slugTouched: true,
    description: agent.description ?? '',
    modelId: agent.modelId,
    fallbacks: [...agent.fallbacks].sort((a, b) => a.priority - b.priority).map((fallback) => ({ modelId: fallback.modelId, enabled: fallback.enabled })),
    binding: instructionToBinding(instruction, agent.contextSchemaId, agent.contextSchemaVersionNumber),
    initialPrompt: stringField(instruction, 'initialPrompt'),
    hotwords: Array.isArray(hotwords) ? hotwords.join(', ') : '',
    labels: Array.isArray(labels) ? labels.join(', ') : '',
    parameters: agent.parameters ?? {},
    inputSchema: agent.inputSchema,
    outputSchema: agent.outputSchema,
    documentTemplateSlug: documentTemplateSlugOf(instruction),
    tags: agent.tags,
  };
}

/** The PATCH that brings a draft in line with `state`. Name and description stay with the version being edited. */
export function buildEditPatch(state: WizardState): UpdateAgentRequest {
  const instruction = instructionOf(state);
  return {
    modelId: state.modelId,
    fallbacks: state.fallbacks,
    parameters: withReasoningDefault(state.task, state.parameters),
    tags: state.tags ?? [],
    ...(instruction ? { instruction } : {}),
    ...(state.task === 'TEXT_GENERATION' ? { contextSchemaId: state.binding.contextSchemaId, contextSchemaVersionNumber: state.binding.contextSchemaVersionNumber } : {}),
    ...(state.inputSchema ? { inputSchema: state.inputSchema } : {}),
    ...(state.outputSchema ? { outputSchema: state.outputSchema } : {}),
  };
}

/** Key-sorted JSON, so two equal documents compare equal however Postgres ordered their keys. */
function stableKey(value: unknown): string {
  return JSON.stringify(value, (_key, nested) =>
    nested && typeof nested === 'object' && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : nested,
  );
}

function findingsOf(error: unknown): AgentFinding[] {
  if (!(error instanceof GatewayError)) return [];
  return ((error.details as AgentProblemBody | undefined)?.findings ?? []).filter((finding) => finding.severity === 'ERROR');
}

function problemToast(error: unknown, fallback: string): void {
  if (error instanceof GatewayError) {
    const first = findingsOf(error)[0];
    toast.error(first ? `${first.code}: ${first.message}` : error.message);
    return;
  }
  toast.error(fallback);
}

/** How a wizard run ended — `published: false` with `findings` is a draft kept for a stated reason. */
export interface AgentWizardResult {
  published: boolean;
  /** True when publish was attempted and refused — the draft stays open to be fixed, as opposed to a draft saved on purpose. */
  blocked: boolean;
  /** The blocking findings that kept the agent DRAFT (publish fails closed; a prompt that is not APPROVED is one). */
  findings: AgentFinding[];
  /** TASK-1080 C1 #24 — the author chose "… and test": open the saved draft on its Test tab. */
  openTest?: boolean;
}

export interface AgentWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fires at every terminal outcome with the agent row as it now stands. */
  onCreated: (agent: Agent, result?: AgentWizardResult) => void;
  /**
   * Edit instead of create: branch a NEW version off `versionNumber` (default: the active one) of
   * `slug`, change it, and publish it WITHOUT moving the active pointer — so only the caller that
   * re-pins to the new version is affected (TASK-1036 OD-12).
   */
  edit?: { slug: string; versionNumber?: number | null };
  /**
   * TASK-1080 C1 #24 — offer "Create draft and test" on Review. Only a caller that can open the
   * draft's Test tab passes it (the Agents screen); the result then carries `openTest: true`.
   */
  offerTest?: boolean;
}

/**
 * The agent wizard: Basics (task + context schema) → Model & prompt → Settings → Review & publish;
 * or, in `edit` mode, Model & prompt → Settings → Review (TASK-1036 W2: four steps at most).
 * The context schema is chosen ONCE, on the first step, because it decides what every later
 * prompt editor completes and lints against.
 *
 * Never approves anything: a prompt that is not APPROVED makes publish fail closed, and the
 * agent stays a DRAFT with the reason shown (TASK-1036 D-7).
 */
export function AgentWizard(props: AgentWizardProps) {
  if (props.edit) return <EditLoader {...props} edit={props.edit} />;
  return <WizardBody {...props} base={null} />;
}

function EditLoader({ open, onOpenChange, onCreated, edit, offerTest }: AgentWizardProps & { edit: NonNullable<AgentWizardProps['edit']> }) {
  const lineage = useAgentLineageBySlug(edit.slug, { enabled: open });
  const versions = useAgentLineageVersions(lineage.data ?? null);
  const rows = versions.data ?? [];
  const base = rows.find((row) => row.versionNumber === (edit.versionNumber ?? lineage.data?.active?.versionNumber)) ?? null;

  if (!base) {
    const failed = lineage.isError || versions.isError || (!lineage.isPending && !lineage.data) || (!versions.isPending && !versions.isFetching && !base && !!lineage.data);
    return (
      <DetailDrawer open={open} onOpenChange={onOpenChange} size="lg" title="Edit agent">
        {failed ? (
          <p className="text-muted-foreground text-sm">That agent version could not be loaded, so it cannot be edited here.</p>
        ) : (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </DetailDrawer>
    );
  }
  return <WizardBody open={open} onOpenChange={onOpenChange} onCreated={onCreated} base={base} key={base.id} offerTest={offerTest} />;
}

function WizardBody({ open, onOpenChange, onCreated, base, offerTest = false }: Omit<AgentWizardProps, 'edit'> & { base: Agent | null }) {
  const editing = base !== null;
  const STEPS: readonly Step[] = editing ? (EDIT_STEPS as readonly Step[]) : CREATE_STEPS;
  const [step, setStep] = useState<Step>(STEPS[0]);
  const [pendingSubmit, setPendingSubmit] = useState<{ andPublish: boolean; andTest: boolean } | null>(null);
  // Said aloud on a step change (polite); empty until the first change so opening the drawer is not announced twice.
  const [stepAnnouncement, setStepAnnouncement] = useState('');
  // `savedDraft`: a draft row already exists server-side (a refused publish leaves one), which changes what discarding means.
  const [confirmDiscard, setConfirmDiscard] = useState<{ savedDraft: boolean } | null>(null);
  // TASK-1080 C1 #22 — a task switch that would wipe answers waits here for a confirmation.
  const [pendingTask, setPendingTask] = useState<AgentTask | null>(null);
  const [state, setState] = useState<WizardState>(() => (base ? stateFromAgent(base) : INITIAL_WIZARD_STATE));
  const [outcome, setOutcome] = useState<{ agent: Agent; findings: AgentFinding[] } | null>(null);
  // The draft this run has already written. A publish refused for a stated reason leaves it
  // behind; a retry updates THIS row instead of branching or creating a duplicate.
  const draftRef = useRef<Agent | null>(null);
  const create = useCreateAgent();
  const branch = useNewAgentVersion();
  const update = useUpdateAgent();
  const publish = usePublishAgent();
  const catalogue = useTaskModelCatalogue(state.task);
  const documentTemplates = useDocumentTemplateCatalog();
  // The Review step names the bound prompt by NAME, not by id: a UUID tells the author nothing
  // about what they are about to publish. `enabled` is the id itself, so nothing is fetched
  // until one is chosen (and the picker has usually warmed this query already).
  const boundTemplate = usePromptTemplateQuickView(state.binding.mode === 'template' ? state.binding.promptTemplateId : null);
  // Same reasoning for the context schema: the Review step is the last thing an author reads
  // before publishing, and a UUID there says nothing about what they are agreeing to. The
  // catalogue is already loaded for the Task step's schema picker, so this costs no extra read.
  const contextSchemas = useContextSchemaOptions();
  // Impersonation-aware super admin: the only audience for the JSON input/output contract.
  const elevated = useSession().data?.effectiveIsElevated ?? false;

  const stepIndex = STEPS.indexOf(step);
  const patch = (next: Partial<WizardState>) => setState((current) => ({ ...current, ...next }));

  const fallbackCandidates = useMemo(
    () => catalogue.models.filter((model) => model.id !== state.modelId && !state.fallbacks.some((entry) => entry.modelId === model.id)),
    [catalogue.models, state.modelId, state.fallbacks],
  );

  const hasModel = state.modelId.length > 0;
  const hasPrompt =
    state.task !== 'TEXT_GENERATION' ||
    (state.binding.mode === 'template'
      ? !!state.binding.promptTemplateId
      : state.binding.mode === 'inline'
        ? state.binding.systemPrompt.trim().length > 0
        : state.binding.fragments.length > 0);
  const canAdvance: Record<Step, boolean> = {
    Basics: state.name.trim().length > 0 && SLUG_PATTERN.test(state.slug),
    'Model & prompt': hasModel && hasPrompt,
    Settings: true,
    Review: true,
  };
  const modelName = (id: string) => catalogue.models.find((model) => model.id === id)?.name ?? id;
  const reviewFacts: Fact[] = [
    ...taskSwitchFacts(state.task, state.parameters, instructionOf(state) ?? null, {
      documentTemplateName: (slug) => documentTemplates.data?.find((template) => template.slug === slug)?.name,
    }),
    ...(state.task === 'TEXT_GENERATION'
      ? generationFacts(state.parameters, (path) => hasEditablePath(state.task, capabilitiesOf(catalogue.models.find((model) => model.id === state.modelId) as WithCapabilities | undefined), path))
      : []),
  ];

  /** Every answer that belongs to ONE task goes with it (#22 asks first when there is any). */
  function switchTask(task: AgentTask) {
    patch({ task, modelId: '', fallbacks: [], binding: NO_INSTRUCTION, documentTemplateSlug: null, parameters: {}, inputSchema: null, outputSchema: null, initialPrompt: '', hotwords: '', labels: '' });
  }

  function goTo(next: Step) {
    setStep(next);
    setStepAnnouncement(`Step ${STEPS.indexOf(next) + 1} of ${STEPS.length}: ${next}`);
  }

  function reset() {
    setState(base ? stateFromAgent(base) : INITIAL_WIZARD_STATE);
    setStep(STEPS[0]);
    setStepAnnouncement('');
    setOutcome(null);
    draftRef.current = null;
  }

  /** Writes `state` to the run's draft (creating / branching it first), skipping a no-op PATCH. */
  async function saveDraft(): Promise<Agent> {
    let draft = draftRef.current;
    if (!draft) {
      draft = base ? await branch.mutateAsync({ id: base.id }) : await create.mutateAsync(buildCreateRequest(state));
      draftRef.current = draft;
    }
    const wanted = buildEditPatch(state);
    if (stableKey(wanted) === stableKey(buildEditPatch(stateFromAgent(draft)))) return draft;
    // TASK-1080 C1 #39 — compare-and-set on the version THIS wizard wrote or branched, never on a
    // fresh read: re-reading first would silently adopt an edit someone else made in between.
    // The strong ETag is `"<_version>"`.
    const etag = `"${draft.version}"`;
    try {
      const saved = await update.mutateAsync({ id: draft.id, patch: wanted, etag });
      draftRef.current = saved.data;
      return saved.data;
    } catch (error) {
      // "No changes to write" is a plain 400 (ARGUMENT_INVALID); decided by re-reading the row and
      // comparing it with what was wanted — never by the wording of the message.
      if (error instanceof GatewayError && error.status === 400) {
        const fresh = await getAgent(draft.id).catch(() => null);
        if (fresh && stableKey(buildEditPatch(stateFromAgent(fresh.data))) === stableKey(wanted)) {
          draftRef.current = fresh.data;
          return fresh.data;
        }
      }
      throw error;
    }
  }

  // TASK-1157 AC-4 — a save that swaps stored fragments for another source is asked first.
  const replacedFragments = base ? fragmentsReplacedBy(stateFromAgent(base).binding, state.binding) : 0;
  function requestSubmit(andPublish: boolean, andTest = false) {
    if (replacedFragments > 0) setPendingSubmit({ andPublish, andTest });
    else void submit(andPublish, andTest);
  }

  async function submit(andPublish: boolean, andTest = false) {
    setOutcome(null);
    let draft: Agent;
    try {
      draft = await saveDraft();
    } catch (error) {
      problemToast(error, editing ? 'Could not save the new version.' : 'Could not create the agent.');
      return;
    }
    // TASK-1080 C1 #30 — advisory warnings a write answers with (e.g. a spoken-language mode the
    // speech model serves only partially) are said, not dropped; the save itself succeeded.
    for (const warning of draft.warnings ?? []) toast.warning(warning.message);
    if (!andPublish) {
      toast.success(editing ? `Draft v${draft.versionNumber} saved` : `Agent ${draft.name} created as a draft`);
      onCreated(draft, { published: false, blocked: false, findings: [], ...(andTest ? { openTest: true } : {}) });
      reset();
      return;
    }
    try {
      // Editing never moves the active pointer: the caller re-pins to the new version (OD-12).
      const published = await publish.mutateAsync({ id: draft.id, body: { activate: !editing } });
      toast.success(editing ? `Version ${published.versionNumber} of ${published.name} published` : `Agent ${published.name} published`);
      onCreated(published, { published: true, blocked: false, findings: [] });
      reset();
    } catch (error) {
      const findings = findingsOf(error);
      setOutcome({ agent: draft, findings });
      problemToast(error, 'The draft was saved but could not be published.');
      onCreated(draft, { published: false, blocked: true, findings });
    }
  }

  const busy = create.isPending || branch.isPending || update.isPending || publish.isPending;
  const title = editing ? `Edit agent — ${base.name}` : 'New agent';
  // Anything the author changed since opening: closing would throw it away, so it is asked first.
  const dirty = stableKey(state) !== stableKey(base ? stateFromAgent(base) : INITIAL_WIZARD_STATE);
  const nextBlockedReason = canAdvance[step]
    ? undefined
    : step === 'Basics'
      ? NEXT_BLOCKED_REASON.Basics
      : step === 'Model & prompt'
        ? hasModel
          ? NEXT_BLOCKED_REASON.prompt
          : NEXT_BLOCKED_REASON.model
        : undefined;

  function requestClose(next: boolean) {
    if (next) {
      onOpenChange(true);
      return;
    }
    if (busy) return; // the drawer's own exits are blocked too; this covers any other caller
    if (dirty) {
      setConfirmDiscard({ savedDraft: draftRef.current !== null });
      return;
    }
    reset();
    onOpenChange(false);
  }

  return (
    <>
      <DetailDrawer
        open={open}
        onOpenChange={requestClose}
        closeBlockedReason={busy ? (publish.isPending ? 'the agent is being published' : 'the agent is being saved') : undefined}
        size="lg"
        title={title}
        meta={
          <ol className="flex flex-wrap items-center gap-2 text-xs" aria-label="Steps">
            {STEPS.map((name, index) => (
              <li
                key={name}
                aria-current={name === step ? 'step' : undefined}
                className={name === step ? 'font-medium' : index < stepIndex ? '' : 'text-muted-foreground'}
              >
                {index + 1}. {name}
              </li>
            ))}
          </ol>
        }
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outline" disabled={stepIndex === 0 || busy} onClick={() => goTo(STEPS[stepIndex - 1])}>
              Back
            </Button>
            {step !== 'Review' ? (
              <div className="flex items-center gap-3">
                {nextBlockedReason ? (
                  <p id="agent-wizard-next-reason" className="text-muted-foreground text-xs">
                    {nextBlockedReason}
                  </p>
                ) : null}
                <Button
                  type="button"
                  disabled={!canAdvance[step] || busy}
                  aria-describedby={nextBlockedReason ? 'agent-wizard-next-reason' : undefined}
                  onClick={() => goTo(STEPS[stepIndex + 1])}
                >
                  Next
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={busy} onClick={() => requestSubmit(false)}>
                  {busy && !publish.isPending ? <Spinner /> : null}
                  {editing ? 'Save draft' : 'Create draft'}
                </Button>
                {offerTest ? (
                  <Button type="button" variant="outline" disabled={busy} onClick={() => requestSubmit(false, true)}>
                    {editing ? 'Save draft and test' : 'Create draft and test'}
                  </Button>
                ) : null}
                <Button type="button" disabled={busy} onClick={() => requestSubmit(true)}>
                  {publish.isPending ? <Spinner /> : null}
                  {editing ? 'Publish new version' : 'Create & publish'}
                </Button>
              </div>
            )}
          </div>
        }
      >
        <p role="status" aria-live="polite" className="sr-only">
          {stepAnnouncement}
        </p>
        {step === 'Basics' ? (
          <div className="flex flex-col gap-4">
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium">
                What it does <span aria-hidden>*</span>
              </legend>
              <p className="text-muted-foreground -mt-1 text-xs">Each agent does one job. This cannot change after it is created.</p>
              <RadioGroup
                value={state.task}
                onValueChange={(task) => {
                  if (taskSwitchLoses(state)) setPendingTask(task as AgentTask);
                  else switchTask(task as AgentTask);
                }}
              >
                {AGENT_TASKS.map((task) => (
                  <div key={task} className="flex items-center gap-2">
                    <RadioGroupItem id={`task-${task}`} value={task} />
                    <Label htmlFor={`task-${task}`}>{AGENT_TASK_LABEL[task]}</Label>
                  </div>
                ))}
              </RadioGroup>
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="agent-name">
                Name <span aria-hidden>*</span>
              </Label>
              <Input
                id="agent-name"
                value={state.name}
                required
                onChange={(event) => patch({ name: event.target.value, ...(state.slugTouched ? {} : { slug: slugify(event.target.value) }) })}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="agent-slug">
                Slug <span aria-hidden>*</span>
              </Label>
              <Input
                id="agent-slug"
                value={state.slug}
                required
                className="font-mono"
                pattern={SLUG_INPUT_PATTERN}
                aria-invalid={slugProblem(state.slug) ? true : undefined}
                aria-describedby={slugProblem(state.slug) ? 'agent-slug-hint agent-slug-error' : 'agent-slug-hint'}
                onChange={(event) => patch({ slug: event.target.value, slugTouched: true })}
                // A trailing separator is the commonest slip (typing "clinic-" then stopping): drop it on leave.
                onBlur={(event) => {
                  const trimmed = event.target.value.replace(/^[-_]+|[-_]+$/g, '');
                  if (trimmed !== event.target.value) patch({ slug: trimmed });
                }}
              />
              <p id="agent-slug-hint" className="text-muted-foreground text-xs">
                Used in links and API calls, and shared by every version. 2–80 lower-case letters, digits, “-” or “_”.
              </p>
              {slugProblem(state.slug) ? (
                <p id="agent-slug-error" className="text-destructive text-sm">
                  {slugProblem(state.slug)}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="agent-description">Description</Label>
              <Textarea id="agent-description" rows={3} value={state.description} onChange={(event) => patch({ description: event.target.value })} />
            </div>
            {state.task === 'TEXT_GENERATION' ? (
              <ContextSchemaField
                idPrefix="agent"
                value={state.binding}
                onChange={(next) => patch({ binding: { ...state.binding, ...next } })}
                options={contextSchemas.options}
                isLoading={contextSchemas.isLoading}
              />
            ) : null}
          </div>
        ) : null}

        {step === 'Model & prompt' ? (
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-4">
              <h3 className="text-sm font-medium">
                Model
              </h3>
              <p className="text-muted-foreground -mt-2 text-xs">Pick a provider, then a model. An unavailable model cannot be published.</p>
              <ModelPicker
                task={state.task}
                value={state.modelId}
                onChange={(modelId) => patch({ modelId, fallbacks: state.fallbacks.filter((entry) => entry.modelId !== modelId) })}
              />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="agent-fallbacks">Fallback models (in order)</Label>
                <Select
                  value=""
                  onValueChange={(modelId) =>
                    patch({ fallbacks: state.fallbacks.some((entry) => entry.modelId === modelId) ? state.fallbacks : [...state.fallbacks, { modelId, enabled: true }] })
                  }
                >
                  <SelectTrigger id="agent-fallbacks" aria-describedby="agent-fallbacks-desc">
                    <SelectValue placeholder="Add a fallback" />
                  </SelectTrigger>
                  <SelectContent>
                    {/*
                      TASK-958 D-10 — the CONNECTION, not just the model name. Two
                      accounts of one vendor declaring the same wire model produce
                      two rows called "GPT-5.4 mini"; which key each spends is the
                      only thing that differs, and it is the point of a fallback.
                    */}
                    {fallbackCandidates.map((model) => (
                      <SelectItem key={model.id} value={model.id}>
                        {fallbackModelOptionLabel(model, catalogue.providers)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p id="agent-fallbacks-desc" className="text-muted-foreground text-xs">
                  Used in order when the main model is unavailable. Optional.
                </p>
                {state.fallbacks.length ? (
                  <ol className="flex flex-wrap gap-2">
                    {state.fallbacks.map((entry, index) => {
                      const id = entry.modelId;
                      const model = catalogue.models.find((candidate) => candidate.id === id);
                      return (
                        <li key={id} className={`flex items-center gap-1.5 ${entry.enabled ? '' : 'opacity-60'}`}>
                          <Switch
                            checked={entry.enabled}
                            aria-label={`Use fallback ${model?.name ?? id}`}
                            onCheckedChange={(enabled) =>
                              patch({ fallbacks: state.fallbacks.map((other) => (other.modelId === id ? { ...other, enabled } : other)) })
                            }
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            aria-label={`Remove fallback ${model?.name ?? id}`}
                            onClick={() => patch({ fallbacks: state.fallbacks.filter((other) => other.modelId !== id) })}
                          >
                            {index + 1}. {model?.name ?? id} ×
                          </Button>
                        </li>
                      );
                    })}
                  </ol>
                ) : null}
              </div>
            </div>

            {state.task !== 'TEXT_TO_SPEECH' ? (
              <div className="flex flex-col gap-4">
                <h3 className="text-sm font-medium">
                  Prompt
                </h3>
                {state.task === 'TEXT_GENERATION' ? (
                  <InstructionBindingForm simple value={state.binding} onChange={(binding) => patch({ binding })} hideContextSchema={!editing} />
                ) : state.task === 'SPEECH_TO_TEXT' ? (
                  <>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="agent-initial-prompt">Context hint</Label>
                      <Textarea
                        id="agent-initial-prompt"
                        rows={3}
                        maxLength={1000}
                        aria-describedby="agent-initial-prompt-desc"
                        value={state.initialPrompt}
                        onChange={(event) => patch({ initialPrompt: event.target.value })}
                      />
                      <p id="agent-initial-prompt-desc" className="text-muted-foreground text-xs">
                        Optional. A short sentence in the style of the conversation, e.g. the clinic and its specialty.
                      </p>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="agent-hotwords">Key terms</Label>
                      <Input
                        id="agent-hotwords"
                        placeholder="comma-separated"
                        aria-describedby="agent-hotwords-desc"
                        value={state.hotwords}
                        onChange={(event) => patch({ hotwords: event.target.value })}
                      />
                      <p id="agent-hotwords-desc" className="text-muted-foreground text-xs">
                        Optional. Names and terms the transcript should spell correctly, separated by commas.
                      </p>
                    </div>
                  </>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="agent-labels">Entity labels</Label>
                    <Input id="agent-labels" placeholder="comma-separated" aria-describedby="agent-labels-desc" value={state.labels} onChange={(event) => patch({ labels: event.target.value })} />
                    <p id="agent-labels-desc" className="text-muted-foreground text-xs">
                      What to look for, e.g. medication, condition. Some models always use their own fixed set.
                    </p>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {step === 'Settings' ? (
          <div className="flex flex-col gap-6">
            <AgentSimpleParameters
              task={state.task}
              modelId={state.modelId}
              value={state.parameters}
              onChange={(parameters) => patch({ parameters })}
              documentTemplateSlug={state.documentTemplateSlug ?? null}
              onDocumentTemplateChange={(documentTemplateSlug) => patch({ documentTemplateSlug })}
            />
            <TagsField
              id="agent-tags"
              value={state.tags ?? []}
              onChange={(tags) => patch({ tags })}
              suggestionsPath="admin/agents/tags"
              validate={validateAgentTag}
              description={TAG_GRAMMAR_HINT}
            />
            {/* TASK-1036 W2 — what the agent takes and returns, in words. The JSON contract is a
                platform-admin surface, and only while creating: an edit keeps the lineage's contract. */}
            <AgentIoSummary task={state.task} inputSchema={state.inputSchema} outputSchema={state.outputSchema} />
            {elevated && !editing ? (
              <details className="rounded-md border px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium">Input and output contract (platform admin)</summary>
                <div className="flex flex-col gap-3 pt-3">
                  <p className="text-muted-foreground text-xs">Leave either empty to use the standard shape for this task, shown as the placeholder.</p>
                  <JsonField
                    label="Input schema"
                    value={state.inputSchema}
                    onChange={(inputSchema) => patch({ inputSchema })}
                    placeholder={JSON.stringify(AGENT_IO_DEFAULTS[state.task].inputSchema, null, 2)}
                  />
                  <JsonField
                    label="Output schema"
                    value={state.outputSchema}
                    onChange={(outputSchema) => patch({ outputSchema })}
                    placeholder={JSON.stringify(AGENT_IO_DEFAULTS[state.task].outputSchema, null, 2)}
                  />
                </div>
              </details>
            ) : null}
          </div>
        ) : null}

        {step === 'Review' ? (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">What it does</dt>
            <dd>{AGENT_TASK_LABEL[state.task]}</dd>
            <dt className="text-muted-foreground">Name</dt>
            <dd>{state.name}</dd>
            <dt className="text-muted-foreground">Slug</dt>
            <dd className="font-mono">{state.slug}</dd>
            <dt className="text-muted-foreground">Model</dt>
            <dd>{modelName(state.modelId)}</dd>
            <dt className="text-muted-foreground">Falls back to</dt>
            <dd>{state.fallbacks.map((entry) => modelName(entry.modelId) + (entry.enabled ? '' : ' (off)')).join(' → ') || '—'}</dd>
            <dt className="text-muted-foreground">Prompt</dt>
            <dd>
              {state.task === 'TEXT_GENERATION'
                ? state.binding.mode === 'template'
                  ? (boundTemplate.data?.name ?? state.binding.promptTemplateId ?? '—')
                  : state.binding.mode === 'inline'
                    ? `${state.binding.systemPrompt.slice(0, 80)}${state.binding.systemPrompt.length > 80 ? '…' : ''}`
                    : `${state.binding.fragments.length} fragment(s): ${state.binding.fragments.map((fragment) => fragment.key || '(no key)').join(', ')}`
                : state.task === 'SPEECH_TO_TEXT'
                  ? [state.initialPrompt && 'Context hint', state.hotwords && 'key terms'].filter(Boolean).join(' and ') || '—'
                  : state.task === 'NAMED_ENTITY_RECOGNITION'
                    ? state.labels || "— (the model's own labels)"
                    : 'None'}
            </dd>
            <dt className="text-muted-foreground">Context schema</dt>
            <dd>
              {state.task === 'TEXT_GENERATION' && state.binding.contextSchemaId
                ? (contextSchemas.options.find((option) => option.value === state.binding.contextSchemaId)?.label ?? state.binding.contextSchemaId)
                : '—'}
            </dd>
            {reviewFacts.map((fact) => (
              <Fragment key={fact.label}>
                <dt className="text-muted-foreground">{fact.label}</dt>
                <dd>{fact.value}</dd>
              </Fragment>
            ))}
            <dt className="text-muted-foreground">Tags</dt>
            <dd className="font-mono text-xs">{state.tags?.length ? state.tags.join(', ') : '—'}</dd>
            <dt className="text-muted-foreground">Inputs and outputs</dt>
            <dd>{state.inputSchema || state.outputSchema ? 'Custom' : 'Standard for this task'}</dd>
          </dl>
        ) : null}
        {step === 'Review' && editing ? (
          <p className="text-muted-foreground mt-4 text-sm">
            Publishing creates a new version of {state.slug}. The active version does not change; only the step that opened this editor moves to the new version.
          </p>
        ) : null}
        {step === 'Review' && outcome ? (
          <Alert variant="destructive" className="mt-4" role="alert">
            <AlertTitle>Kept as draft v{outcome.agent.versionNumber} — not published</AlertTitle>
            <AlertDescription>
              {outcome.findings.length > 0 ? (
                <ul className="flex list-disc flex-col gap-1 pl-4">
                  {outcome.findings.map((finding, index) => (
                    <li key={`${finding.code}-${index}`}>
                      <span className="font-mono">{finding.code}</span> — {finding.message}
                    </li>
                  ))}
                </ul>
              ) : (
                'The gateway refused to publish this draft.'
              )}
              <span className="mt-2 block">Fix the cause (for example, approve the prompt on the Prompts screen) and publish again. Nothing was approved for you.</span>
            </AlertDescription>
          </Alert>
        ) : null}
      </DetailDrawer>
      <ConfirmDialog
        open={pendingSubmit !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSubmit(null);
        }}
        title={`Replace ${replacedFragments} fragment${replacedFragments === 1 ? '' : 's'}?`}
        description="This agent's composable fragments will be replaced by the instruction source you chose in the new version. Published versions are not affected."
        confirmLabel="Replace fragments"
        destructive
        onConfirm={() => {
          const pending = pendingSubmit;
          setPendingSubmit(null);
          if (pending) void submit(pending.andPublish, pending.andTest);
        }}
      />
      <ConfirmDialog
        open={pendingTask !== null}
        onOpenChange={(next) => !next && setPendingTask(null)}
        title={pendingTask ? `Switch to ${AGENT_TASK_LABEL[pendingTask].toLowerCase()}?` : 'Switch task?'}
        description={`The model, prompt and settings you chose belong to ${AGENT_TASK_LABEL[state.task].toLowerCase()} and will be cleared. The name, slug, description and tags are kept.`}
        confirmLabel="Switch and clear"
        destructive
        onConfirm={() => {
          if (pendingTask) switchTask(pendingTask);
          setPendingTask(null);
        }}
      />
      <ConfirmDialog
        open={confirmDiscard !== null}
        onOpenChange={(next) => !next && setConfirmDiscard(null)}
        title="Discard this agent?"
        description={
          confirmDiscard?.savedDraft
            ? 'Closing discards the answers entered since the draft was last saved. The saved draft itself is kept.'
            : 'Closing discards everything entered in this wizard. Nothing has been saved yet.'
        }
        confirmLabel="Discard changes"
        destructive
        onConfirm={() => {
          setConfirmDiscard(null);
          reset();
          onOpenChange(false);
        }}
      />
    </>
  );
}
