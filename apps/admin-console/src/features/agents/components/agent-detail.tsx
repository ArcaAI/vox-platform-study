'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  IconAlertTriangle,
  IconArrowsDiff,
  IconArchive,
  IconDownload,
  IconGitBranch,
  IconInfoCircle,
  IconPlayerPlayFilled,
  IconRocket,
  IconShieldCheck,
  IconTrash,
} from '@tabler/icons-react';
import { AGENT_TAG_PATTERN } from '@arcaai/workflow-contract';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { GatewayError } from '@/shared/api';
import { useSession } from '@/shared/auth';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { usePromptTemplateOptions } from '@/shared/prompt-picker';
import { EmptyState } from '@/shared/state/empty-state';
import {
  ActivateVersionDialog,
  ActiveBadge,
  AssignmentBadges,
  DiscardDraftDialog,
  IntegrationPanel,
  OriginBadge,
  VersionCompareDialog,
  VersionHistoryPanel,
  type VersionRow,
  type VersionRowAction,
} from '@/shared/versioning';
import {
  AGENT_TASK_LABEL,
  instructionForm,
  readFragments,
  useActivateAgent,
  useAgent,
  useAgentAssignments,
  useAgentLineageBySlug,
  useAgentLineageVersions,
  useAgentVersionUsage,
  useDeleteAgent,
  useDeprecateAgent,
  useDepartments,
  useExportAgent,
  useNewAgentVersion,
  usePublishAgent,
  useRemoveAgentAssignment,
  useUpdateAgent,
  useUpsertAgentAssignment,
  useValidateAgent,
  type Agent,
  type AgentAssignment,
  type AgentLanguageWarning,
  type AgentLineage,
  type AgentProblemBody,
  type AgentVersionUsage,
} from '../api';
import { AgentDeprecateDialog } from './agent-deprecate-dialog';
import { useReasonGate } from './reason-gate';
import { AgentConfigurationSummary, AgentOverview, FindingsList } from './agent-overview';
import { taskSwitchFacts } from './agent-summary';
import { FallbackModelsField } from './fallback-models-field';
import { AgentHiddenBadge, AgentTaskBadge } from './agent-status-badge';
import { blockingSummary } from '../lib/validation-summary';
import { AgentPublishDialog } from './agent-publish-dialog';
import { AgentTestTab } from './agent-test-tab';
import { AgentRunsTab } from './agent-runs-tab';
import { InstructionBindingForm, instructionToBinding } from './instruction-binding-form';
import { buildDraftPatch, draftSaveBlockedReason, isDraftDirty, type DraftForm } from '../lib/draft-patch';
import { JsonField } from './json-field';
import { ModelPicker, useTaskModelCatalogue } from './model-picker';
import { AgentSimpleParameters } from '@/shared/agent-wizard/simple-parameters';
import { documentTemplateSlugOf } from '@/shared/agent-wizard/instruction-extras';
import { TagsField } from '@/shared/tags-field';

/** Surfaces the gateway's coded finding when there is one — shared with the list screen's import action. */
export function problemToast(error: unknown, fallback: string): void {
  if (error instanceof GatewayError) {
    const body = error.details as AgentProblemBody | undefined;
    const first = body?.findings?.find((finding) => finding.severity === 'ERROR');
    toast.error(first ? `${first.code}: ${first.message}` : error.message);
    return;
  }
  toast.error(fallback);
}

function stringField(instruction: Record<string, unknown> | null, key: string): string {
  const value = instruction?.[key];
  return typeof value === 'string' ? value : '';
}

function draftFromAgent(agent: Agent): DraftForm {
  const instruction = agent.instruction as Record<string, unknown> | null;
  const hotwords = instruction?.hotwords;
  const labels = instruction?.labels;
  return {
    name: agent.name,
    description: agent.description ?? '',
    parameters: agent.parameters ?? {},
    inputSchema: agent.inputSchema,
    outputSchema: agent.outputSchema,
    modelId: agent.modelId,
    fallbacks: [...agent.fallbacks].sort((a, b) => a.priority - b.priority).map((fallback) => ({ modelId: fallback.modelId, enabled: fallback.enabled })),
    tags: agent.tags,
    documentTemplateSlug: documentTemplateSlugOf(instruction),
    // TASK-947 — one shared pair (`instructionToBinding` / `instructionFromBinding`) for all
    // three TEXT_GENERATION instruction forms, so the wizard and this edit-draft form cannot
    // drift on how an instruction round-trips through the editor.
    binding: instructionToBinding(instruction, agent.contextSchemaId, agent.contextSchemaVersionNumber),
    initialPrompt: stringField(instruction, 'initialPrompt'),
    hotwords: Array.isArray(hotwords) ? hotwords.join(', ') : '',
    labels: Array.isArray(labels) ? labels.join(', ') : '',
  };
}

/** Resolves ids to display names for the version rows and the compare view (TASK-1036 W2). */
interface VersionNaming {
  /** Super admin — sees the checksum, the editor's user id and the raw compiled config. */
  elevated: boolean;
  modelName: (modelId: string, slug: string | null | undefined) => string;
  promptName: (templateId: string) => string | undefined;
}

/**
 * One version row in the KIT's vocabulary. Everything agent-specific — the model it binds, its
 * fallback chain — goes behind the panel's disclosure rather than into the row, so a lineage with
 * twelve versions still reads as a list of versions and not as twelve configuration dumps. Models
 * are named in words; the checksum and the editor's user id are support data (super admin only).
 */
/** C-16 — one reading of "validated" for every tab: a VALIDATED row whose own report still blocks is not ready. */
function settledStatus(version: Agent): Agent['status'] {
  return version.status === 'VALIDATED' && version.validationReport?.blocking ? 'DRAFT' : version.status;
}

/** The draft tab and the Versions tab read two queries; take whichever copy of the draft is newer. */
function freshestDraft(draft: Agent, rows: readonly Agent[]): Agent {
  const other = rows.find((row) => row.id === draft.id);
  return other && other.updatedAt > draft.updatedAt ? other : draft;
}

function toVersionRow(version: Agent, naming: VersionNaming): VersionRow {
  const fallbacks = [...version.fallbacks].sort((a, b) => a.priority - b.priority);
  return {
    id: version.id,
    versionNumber: version.versionNumber,
    status: settledStatus(version),
    label: version.name,
    isActive: version.isActive,
    createdAt: version.createdAt,
    validatedAt: version.validatedAt,
    publishedAt: version.publishedAt,
    deprecatedAt: version.deprecatedAt,
    updatedAt: version.updatedAt,
    ...(naming.elevated ? { by: version.updatedByName ?? version.createdByName ?? version.updatedBy ?? version.createdBy, checksum: version.compiledConfigChecksum } : {}),
    detail: (
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Model</dt>
        <dd>{naming.modelName(version.modelId, version.modelSlug)}</dd>
        <dt className="text-muted-foreground">Falls back to</dt>
        <dd>{fallbacks.length ? fallbacks.map((fallback) => naming.modelName(fallback.modelId, fallback.modelSlug) + (fallback.enabled ? '' : ' (off)')).join(' → ') : '—'}</dd>
        <dt className="text-muted-foreground">Tags</dt>
        <dd className="font-mono">{version.tags.length ? version.tags.join(', ') : '—'}</dd>
      </dl>
    ),
  };
}

function promptInWords(version: Agent, naming: VersionNaming): string {
  const instruction = version.instruction;
  if (version.task === 'SPEECH_TO_TEXT') {
    const hint = typeof instruction?.initialPrompt === 'string' ? instruction.initialPrompt : '';
    const terms = Array.isArray(instruction?.hotwords) ? (instruction.hotwords as unknown[]).join(', ') : '';
    return [hint && `Context hint: ${hint}`, terms && `Key terms: ${terms}`].filter(Boolean).join('\n') || 'None';
  }
  const form = instructionForm(instruction);
  if (form === 'template') {
    const id = String(instruction?.promptTemplateId);
    const pinned = typeof instruction?.promptVersionNumber === 'number' ? `pinned to v${instruction.promptVersionNumber}` : 'follows the approved version';
    return `Library prompt "${naming.promptName(id) ?? 'unknown'}", ${pinned}`;
  }
  if (form === 'inline') return String(instruction?.systemPrompt);
  if (form === 'fragments') return readFragments(instruction).map((fragment) => `${fragment.key}${fragment.when ? ` (when ${fragment.when})` : ''}`).join('\n');
  return 'None';
}

/**
 * What "Compare with previous" diffs. A super admin gets the FROZEN compiled config when the
 * version has one (that is literally what the runtime executes), else the editable body. Everyone
 * else compares the same plain-words summary the Overview shows (TASK-1036 W2) — a diff of the
 * parameter tree is exactly the database dump the owner asked to keep off tenant surfaces.
 */
function comparable(version: Agent, naming: VersionNaming): unknown {
  if (naming.elevated) {
    return (
      version.compiledConfig ?? {
        model: version.modelSlug ?? version.modelId,
        fallbacks: version.fallbacks.map((fallback) => fallback.modelSlug ?? fallback.modelId),
        instruction: version.instruction,
        parameters: version.parameters,
        inputSchema: version.inputSchema,
        outputSchema: version.outputSchema,
        tags: version.tags,
      }
    );
  }
  return {
    Name: version.name,
    Description: version.description ?? '',
    Model: naming.modelName(version.modelId, version.modelSlug),
    'Falls back to': [...version.fallbacks].sort((a, b) => a.priority - b.priority).map((fallback) => naming.modelName(fallback.modelId, fallback.modelSlug)),
    Prompt: promptInWords(version, naming),
    Settings: Object.fromEntries(taskSwitchFacts(version.task, version.parameters, version.instruction).map((fact) => [fact.label, fact.value])),
    ...(version.task === 'TEXT_GENERATION'
      ? {
          Temperature: (version.parameters?.generation as { temperature?: number } | undefined)?.temperature ?? 'Model default',
          'Max output tokens': (version.parameters?.generation as { maxTokens?: number } | undefined)?.maxTokens ?? 'Model default',
        }
      : {}),
    Inputs: version.inputSchema ? 'Custom' : 'Standard for this task',
    Outputs: version.outputSchema ? 'Custom' : 'Standard for this task',
    Tags: version.tags,
  };
}

/** The dialog a version row action opens. Carried with its row so a later refetch cannot swap the subject. */
type LifecycleDialog =
  | { kind: 'activate' | 'deprecate' | 'discard' | 'delete'; version: Agent }
  | { kind: 'compare'; version: Agent; previous: Agent }
  | null;

/** TASK-1002 follow-up — Radix `SelectItem` rejects an empty-string value; this sentinel stands for "whole tenant" (the TENANT-scope row, no `scopeId`) in the department picker below. */
const WHOLE_TENANT = '__tenant__';

/** TASK-1080 C1 #15 — what the pin count means, in one sentence (null while unknown). */
export function usageSentence(usage: AgentVersionUsage | undefined, versionNumber: number): string | null {
  if (!usage) return null;
  if (usage.count === 0) return `No published workflow pins v${versionNumber}.`;
  const names = usage.publishedWorkflows.map((workflow) => `${workflow.slug} v${workflow.versionNumber}`).join(', ');
  return `${usage.count} published workflow${usage.count === 1 ? ' pins' : 's pin'} v${versionNumber}: ${names}.`;
}

/** The tabs a deep link (`?tab=`) may name. */
export const AGENT_DRAWER_TABS = ['overview', 'versions', 'draft', 'assignments', 'integration', 'test', 'runs'] as const;
export type AgentDrawerTab = (typeof AGENT_DRAWER_TABS)[number];

function asTab(value: string | null | undefined): AgentDrawerTab {
  return (AGENT_DRAWER_TABS as readonly string[]).includes(value ?? '') ? (value as AgentDrawerTab) : 'overview';
}

function scopeLabel(assignment: AgentAssignment, departmentName: (id: string | null) => string): string {
  if (assignment.scope === 'TENANT') return 'Tenant';
  if (assignment.scope === 'DEPARTMENT') return `Department · ${departmentName(assignment.scopeId)}`;
  return `Doctor · ${assignment.scopeId ?? '—'}`;
}

/**
 * TASK-965 WS-4 — the agent detail surface, rebuilt on the LINEAGE.
 *
 * It used to be addressed by a version row id, which is what made every defect in §2.4 C possible
 * at once: the grid listed versions, a link pinned one, the drawer's edit form could be seeded
 * from v1 and saved onto v2, "Tenant default" was badged on a DRAFT although assignment is per
 * slug, and there was no way to move the active pointer back. The drawer is now keyed by SLUG:
 * the lineage names the object, the Versions tab is where versions live, and every verb that
 * moves the pointer states what it demotes before it is armed.
 */
export function AgentLineageDrawer({
  slug,
  lineage: lineageProp,
  onOpenChange,
  initialTab,
  onTabChange,
  runId = null,
  onRunChange,
}: {
  slug: string | null;
  /** The row the grid already holds; omitted (or null) for a deep link to a lineage off the page. */
  lineage?: AgentLineage | null;
  onOpenChange: (open: boolean) => void;
  /** TASK-1080 C1 #25 — the tab a deep link (`/agents?slug=…&tab=test`) opens on. */
  initialTab?: string | null;
  /** Told when the author changes tab, so the screen can keep `?tab=` in the URL. */
  onTabChange?: (tab: AgentDrawerTab) => void;
  /** TASK-1086 — the run the Runs tab shows (`?tab=runs&run=<id>`); `null` lists the runs. */
  runId?: string | null;
  /** TASK-1086 — told when a run is opened or closed, so the screen keeps `?run=` in the URL. */
  onRunChange?: (runId: string | null) => void;
}) {
  const resolved = useAgentLineageBySlug(slug, { enabled: !!slug && !lineageProp });
  const lineage = lineageProp ?? resolved.data ?? null;

  const versions = useAgentLineageVersions(lineage);
  const versionRows = useMemo(() => [...(versions.data ?? [])].sort((a, b) => b.versionNumber - a.versionNumber), [versions.data]);

  // The version the read-only tabs show. Defaults to what the lineage SERVES — an admin opening
  // an agent is asking "what is running", not "what did I last touch".
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const defaultInspectedId = lineage?.active?.id ?? lineage?.draft?.id ?? versionRows[0]?.id ?? null;
  const effectiveInspectedId = inspectedId ?? defaultInspectedId;

  const inspected = useAgent(effectiveInspectedId);
  const agent = inspected.data?.data ?? null;

  const draftId = lineage?.draft?.id ?? null;
  const draftQuery = useAgent(draftId);
  const draftAgent = draftQuery.data?.data ?? null;
  const draftEtag = draftQuery.data?.etag ?? null;
  // TASK-1080 C1 #6 — the LIVE version, which the published test runs (the business plane serves only it).
  const activeQuery = useAgent(lineage?.active?.id ?? null);
  const activeAgent = activeQuery.data?.data ?? null;

  const assignments = useAgentAssignments(lineage?.task);
  const departments = useDepartments();

  const validate = useValidateAgent();
  const publish = usePublishAgent();
  const activate = useActivateAgent();
  const deprecate = useDeprecateAgent();
  const remove = useDeleteAgent();
  const branch = useNewAgentVersion();
  const update = useUpdateAgent();
  const upsertAssignment = useUpsertAgentAssignment();
  const removeAssignment = useRemoveAgentAssignment();
  const setReasonGate = useReasonGate('agentAssignment.set', 'Set from the Agents screen');
  const removeReasonGate = useReasonGate('agentAssignment.remove', 'Removed from the Agents screen');
  const exportAgent = useExportAgent();
  const catalogue = useTaskModelCatalogue(lineage?.task ?? 'TEXT_GENERATION');
  const session = useSession();
  // Impersonation-aware, like the rest of the console: the effective identity decides what shows.
  const elevated = session.data?.effectiveIsElevated ?? false;
  const promptOptions = usePromptTemplateOptions();
  const naming: VersionNaming = {
    elevated,
    modelName: (modelId, slug) => catalogue.models.find((model) => model.id === modelId)?.name ?? slug ?? 'Unknown model',
    promptName: (templateId) => (promptOptions.data ?? []).find((template) => template.id === templateId)?.name,
  };

  const [dialog, setDialog] = useState<LifecycleDialog>(null);
  const [tab, setTab] = useState<AgentDrawerTab>(asTab(initialTab));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<DraftForm | null>(null);
  // TASK-1080 C1 #13 / #18 — the form as it was when Edit was pressed, and the ETag read WITH it:
  // a background refetch must not move the precondition under edits made against an older row.
  const [editBase, setEditBase] = useState<DraftForm | null>(null);
  const [editEtag, setEditEtag] = useState<string | null>(null);
  const [schemaValid, setSchemaValid] = useState({ inputSchema: true, outputSchema: true });
  const [confirmDiscard, setConfirmDiscard] = useState<'cancel' | 'close' | null>(null);
  const [saveWarnings, setSaveWarnings] = useState<AgentLanguageWarning[]>([]);
  // TASK-1080 C1 #20 — a stale assignment write (412/428) is shown inline with a reload, not toasted.
  const [assignmentError, setAssignmentError] = useState<unknown>(null);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState<Agent | null>(null);
  // TASK-884 — the assignment tier this section writes. Empty = the tenant's UNQUALIFIED
  // default; a `key:value` list addresses the tag-qualified row of the same tier instead.
  const [selectorInput, setSelectorInput] = useState('');
  // TASK-1002 follow-up — the SCOPE this section writes: empty = whole tenant (unchanged
  // behaviour), a department id = that department's row for the same task + selector.
  const [departmentId, setDepartmentId] = useState('');

  // TASK-965 (AG-1, WS-4) — transient state is per LINEAGE now, not per version row. The drawer
  // stays mounted when the grid selection moves, so an edit form seeded from one agent's draft
  // would otherwise save onto another's. Adjusted during render — the pattern React prescribes
  // for prop-derived state; the compiler lint forbids doing it in an effect.
  const [seenSlug, setSeenSlug] = useState(slug);
  if (slug !== seenSlug) {
    setSeenSlug(slug);
    setInspectedId(null);
    setTab(asTab(initialTab));
    setEditing(false);
    setDraft(null);
    setEditBase(null);
    setEditEtag(null);
    setConfirmDiscard(null);
    setSaveWarnings([]);
    setAssignmentError(null);
    setPublishing(false);
    setPublished(null);
    setDialog(null);
    setSelectorInput('');
    setDepartmentId('');
    update.reset();
  }

  // A link that names a tab while the drawer is already open on this slug (the row's Test action) moves it there.
  const [seenInitialTab, setSeenInitialTab] = useState(initialTab ?? null);
  if ((initialTab ?? null) !== seenInitialTab) {
    setSeenInitialTab(initialTab ?? null);
    if (asTab(initialTab) !== tab) setTab(asTab(initialTab));
  }

  function changeTab(next: string) {
    const value = asTab(next);
    setTab(value);
    onTabChange?.(value);
  }

  const dirty = editing && isDraftDirty(editBase, draft);
  const saveBlockedReason = draftAgent && draft ? draftSaveBlockedReason(draftAgent.task, draft, schemaValid) : null;

  function startEditing(row: Agent) {
    const seeded = draftFromAgent(row);
    setDraft(seeded);
    setEditBase(seeded);
    setEditEtag(draftEtag);
    setSchemaValid({ inputSchema: true, outputSchema: true });
    setSaveWarnings([]);
    setEditing(true);
  }

  function stopEditing() {
    setEditing(false);
    setDraft(null);
    setEditBase(null);
    setEditEtag(null);
    update.reset();
  }

  /** TASK-1080 C1 #13 — leaving a form with unsaved edits asks first. */
  function requestCancelEdit() {
    if (dirty) setConfirmDiscard('cancel');
    else stopEditing();
  }

  function requestClose(open: boolean) {
    if (!open && dirty) {
      setConfirmDiscard('close');
      return;
    }
    onOpenChange(open);
  }

  const departmentName = (id: string | null) => departments.data?.find((department) => department.id === id)?.name ?? id ?? '—';

  const selectorTags = useMemo(() => [...new Set(selectorInput.split(',').map((tag) => tag.trim()).filter(Boolean))].sort(), [selectorInput]);
  const selectorProblem = selectorTags.find((tag) => !AGENT_TAG_PATTERN.test(tag));
  const selectorKey = selectorTags.join(',');
  // The row this control targets is the one whose SELECTOR matches — a selector is part of an
  // assignment's identity, so an empty box means the unqualified row, not "any row".
  const tenantRow = useMemo(
    () => (assignments.data ?? []).find((row) => row.scope === 'TENANT' && [...(row.selectorTags ?? [])].sort().join(',') === selectorKey),
    [assignments.data, selectorKey],
  );
  // TASK-1002 follow-up — the DEPARTMENT counterpart of `tenantRow`, same identity shape
  // (scope + scopeId + selector), read only while a department is actually selected.
  const departmentRow = useMemo(
    () =>
      departmentId
        ? (assignments.data ?? []).find((row) => row.scope === 'DEPARTMENT' && row.scopeId === departmentId && [...(row.selectorTags ?? [])].sort().join(',') === selectorKey)
        : undefined,
    [assignments.data, departmentId, selectorKey],
  );
  // The row this section's button targets — whole tenant unless a department is selected.
  const targetRow = departmentId ? departmentRow : tenantRow;
  const isTargetAssigned = !!lineage && targetRow?.agentSlug === lineage.slug;
  const taskAssignments = useMemo(() => (assignments.data ?? []).filter((row) => !lineage || row.task === lineage.task), [assignments.data, lineage]);
  // TASK-1002 OD-3 (3a) — an ASR agent is resolved by request → workflow → department → tenant
  // default; selector tags are never consulted on that path, so a tag-qualified assignment row
  // can never be selected. The tag input stays usable (existing rows still manage), but writing
  // a NEW tagged row for this task is blocked, and every tagged row already on file is flagged.
  const isSpeechToText = lineage?.task === 'SPEECH_TO_TEXT';
  const sttTagsBlocked = isSpeechToText && selectorTags.length > 0;

  async function run<T>(action: () => Promise<T>, success: string, fallback: string): Promise<T | null> {
    try {
      const result = await action();
      toast.success(success);
      return result;
    } catch (error) {
      problemToast(error, fallback);
      return null;
    }
  }

  const publishBlockedReason = blockingSummary(draftAgent?.validationReport);

  /** C-10 — a validation that came back blocking is a failure, not "complete". */
  async function validateDraft(id: string) {
    try {
      const result = await validate.mutateAsync(id);
      const blocking = blockingSummary(result.validationReport);
      if (blocking) toast.error(`Validation found blocking problems: ${blocking}`);
      else toast.success('Validation complete');
    } catch (error) {
      problemToast(error, 'Validation failed.');
    }
  }

  async function saveDraft() {
    if (!draftAgent || !draft || !editBase) return;
    const etag = editEtag ?? draftEtag;
    if (!etag || saveBlockedReason) return;
    try {
      const saved = await update.mutateAsync({ id: draftAgent.id, etag, patch: buildDraftPatch(draftAgent.task, editBase, draft, elevated) });
      toast.success('Draft saved');
      setSaveWarnings(saved.data.warnings ?? []);
      stopEditing();
    } catch (error) {
      // TASK-965 (AG-5) — a 412 is NOT a toast: the stale ETag would be reused on the next
      // attempt and fail identically. `OccConflictAlert` renders inline above the form and its
      // Reload re-seeds the buffer from the row as it now is.
      if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) return;
      problemToast(error, 'Could not save the draft.');
    }
  }

  /** The only escape from a 412 that can succeed: take the row as it is now, re-seed, retry. */
  async function reloadAfterConflict() {
    const fresh = await draftQuery.refetch();
    const next = fresh.data?.data;
    if (next) {
      const seeded = draftFromAgent(next);
      setDraft(seeded);
      setEditBase(seeded);
      setEditEtag(fresh.data?.etag ?? null);
    }
    update.reset();
  }

  async function confirmPublish(activateOnPublish: boolean) {
    if (!draftAgent) return;
    try {
      const result = await publish.mutateAsync({ id: draftAgent.id, body: { activate: activateOnPublish } });
      toast.success('Agent published');
      setPublished(result);
    } catch (error) {
      problemToast(error, 'Publish failed.');
    }
  }

  /**
   * TASK-1002 follow-up — writes the row this section currently targets: whole tenant (unchanged
   * behaviour) unless `departmentId` names a department, in which case it writes that
   * department's row instead. The API takes a `scope` for any task the same way, so this is not
   * speech-to-text-specific — every task can be assigned to a department from here.
   */
  async function writeAssignment(reason: string) {
    if (!lineage) return;
    try {
      await upsertAssignment.mutateAsync({
        body: {
          scope: departmentId ? 'DEPARTMENT' : 'TENANT',
          ...(departmentId ? { scopeId: departmentId } : {}),
          task: lineage.task,
          agentSlug: lineage.slug,
          ...(selectorTags.length ? { selectorTags } : {}),
          reason: reason === 'Set from the Agents screen' ? `Set from the Agents screen (${lineage.slug})` : reason,
        },
        ...(targetRow ? { etag: `"${targetRow.version}"` } : {}),
      });
      toast.success(
        departmentId
          ? `${lineage.name} now serves ${AGENT_TASK_LABEL[lineage.task].toLowerCase()} for ${departmentName(departmentId)}`
          : selectorTags.length
            ? `${lineage.name} now serves ${AGENT_TASK_LABEL[lineage.task].toLowerCase()} for ${selectorTags.join(' + ')}`
            : `${lineage.name} is now the tenant default for ${AGENT_TASK_LABEL[lineage.task].toLowerCase()}`,
      );
    } catch (error) {
      if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) {
        setAssignmentError(error);
        void assignments.refetch();
        return;
      }
      problemToast(error, 'Could not update the assignment.');
    }
  }

  /** TASK-1080 C1 #11 / #20 — remove one assignment row; a stale version reloads instead of toasting. */
  async function removeAssignmentRow(row: AgentAssignment, reason: string) {
    try {
      await removeAssignment.mutateAsync({ id: row.id, version: row.version, reason });
      toast.success('Assignment removed');
    } catch (error) {
      if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) {
        setAssignmentError(error);
        void assignments.refetch();
        return;
      }
      problemToast(error, 'Could not remove that assignment.');
    }
  }

  /** What removing `row` does to live requests — stated before the button is armed (#11). */
  function removalConsequence(row: AgentAssignment): string {
    const taskName = lineage ? AGENT_TASK_LABEL[lineage.task].toLowerCase() : 'this task';
    const tenantDefault = taskAssignments.find((other) => other.id !== row.id && other.scope === 'TENANT' && (other.selectorTags ?? []).length === 0);
    if (row.scope === 'DEPARTMENT') {
      return tenantDefault
        ? `${departmentName(row.scopeId)} will fall back to the tenant default, ${tenantDefault.agentSlug}.`
        : `${departmentName(row.scopeId)} has nothing else to fall back to: its ${taskName} requests will be refused (AGENT_NOT_ASSIGNED). There is no platform fallback.`;
    }
    if ((row.selectorTags ?? []).length) return `Requests tagged ${(row.selectorTags ?? []).join(' + ')} will use the next matching assignment instead.`;
    const others = taskAssignments.filter((other) => other.id !== row.id).length;
    return others
      ? `Departments with their own assignment keep it; every other ${taskName} request will be refused (AGENT_NOT_ASSIGNED). There is no platform fallback.`
      : `This is the only assignment for ${taskName}: every request for it will be refused (AGENT_NOT_ASSIGNED) until another agent is assigned. There is no platform fallback.`;
  }

  /**
   * Download the bundle the gateway produced. The viewer's browser does the saving; nothing is
   * re-serialised here, so the file is byte-for-byte what `GET :slug/export` returned.
   */
  async function downloadBundle(version: Agent) {
    try {
      const bundle = await exportAgent.mutateAsync({ slug: version.slug, versionNumber: version.versionNumber });
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `agent-${version.slug}-v${version.versionNumber}.json`;
      link.click();
      URL.revokeObjectURL(url);
      const notes = (bundle.payload.notes ?? []).length;
      toast.success(notes ? `Exported ${version.slug} v${version.versionNumber} — ${notes} note(s) in the bundle about what was not carried.` : `Exported ${version.slug} v${version.versionNumber}`);
    } catch (error) {
      problemToast(error, 'Could not export this agent.');
    }
  }

  const busy = validate.isPending || publish.isPending || activate.isPending || deprecate.isPending || remove.isPending || branch.isPending;

  /**
   * The verbs for ONE version row. Gating lives here, with the feature that knows the lifecycle —
   * the kit only renders what it is handed, and a disabled verb always carries a visible reason.
   */
  function versionActions(row: VersionRow): VersionRowAction[] {
    const version = versionRows.find((candidate) => candidate.id === row.id);
    if (!version || !lineage) return [];
    const openDraft = lineage.draft;
    const index = versionRows.findIndex((candidate) => candidate.id === version.id);
    const previous = versionRows[index + 1] ?? null;
    const actions: VersionRowAction[] = [];

    if (version.status === 'PUBLISHED') {
      actions.push({
        key: 'activate',
        label: `Activate v${version.versionNumber}`,
        icon: IconPlayerPlayFilled,
        disabled: version.isActive,
        disabledReason: version.isActive ? 'Already the version this slug serves.' : undefined,
        onSelect: () => setDialog({ kind: 'activate', version }),
      });
      actions.push({
        key: 'deprecate',
        label: `Deprecate v${version.versionNumber}`,
        icon: IconArchive,
        onSelect: () => setDialog({ kind: 'deprecate', version }),
      });
    }

    if (version.status === 'PUBLISHED' || version.status === 'DEPRECATED') {
      // OD-965-9 / AG-19 — a new draft is offered only where one can honestly be branched, and
      // never while a draft is already open: that is exactly how a slug accumulated four
      // identical-looking drafts, which is the symptom the owner reported.
      actions.push({
        key: 'branch',
        label: `New draft from v${version.versionNumber}`,
        icon: IconGitBranch,
        disabled: !!openDraft,
        disabledReason: openDraft ? `Draft v${openDraft.versionNumber} is already open — continue or discard it first.` : undefined,
        onSelect: () => {
          void run(() => branch.mutateAsync({ id: version.id }), 'New draft version created', 'Could not branch a new version.');
        },
      });
    }

    if (version.status === 'DRAFT' || version.status === 'VALIDATED') {
      actions.push({
        key: 'discard',
        label: `Discard draft v${version.versionNumber}`,
        icon: IconTrash,
        destructive: true,
        onSelect: () => setDialog({ kind: 'discard', version }),
      });
    }

    if (version.status === 'DEPRECATED') {
      actions.push({
        key: 'delete',
        label: `Delete v${version.versionNumber}`,
        icon: IconTrash,
        destructive: true,
        onSelect: () => setDialog({ kind: 'delete', version }),
      });
    }

    actions.push({
      key: 'compare',
      label: previous ? `Compare with v${previous.versionNumber}` : 'Compare with previous',
      icon: IconArrowsDiff,
      disabled: !previous,
      disabledReason: previous ? undefined : 'This is the first version — there is nothing before it.',
      onSelect: () => {
        if (previous) setDialog({ kind: 'compare', version, previous });
      },
    });

    actions.push({ key: 'export', label: `Export v${version.versionNumber}`, icon: IconDownload, onSelect: () => void downloadBundle(version) });
    return actions;
  }

  const noneActive = !!lineage && !lineage.active;
  const hidden = !!lineage?.hidden;
  const inspectedIsActive = !!agent && !!lineage?.active && agent.id === lineage.active.id;
  const branchSource = lineage?.active?.id ?? versionRows.find((row) => row.status === 'PUBLISHED' || row.status === 'DEPRECATED')?.id ?? null;

  const usageVersion = dialog && (dialog.kind === 'deprecate' || dialog.kind === 'delete') ? dialog.version.versionNumber : null;
  const usage = useAgentVersionUsage(lineage?.slug ?? null, usageVersion, { enabled: usageVersion !== null });
  const usageText = usageVersion !== null ? usageSentence(usage.data, usageVersion) : null;
  const unsavedReason = dirty ? 'Save your edits first — Validate and Publish use the saved draft.' : null;

  return (
    <Tabs value={tab} onValueChange={changeTab}>
      <DetailDrawer
        open={!!slug}
        onOpenChange={requestClose}
        size="lg"
        title={lineage ? lineage.name : <Skeleton className="h-6 w-48" />}
        badges={
          lineage ? (
            <>
              <AgentTaskBadge task={lineage.task} />
              <ActiveBadge active={!noneActive} noneActive={noneActive} />
              <AssignmentBadges {...lineage.assignment} />
              <OriginBadge sourceTenantId={lineage.origin.sourceTenantId} />
              <AgentHiddenBadge hidden={lineage.hidden} />
            </>
          ) : null
        }
        meta={
          lineage ? (
            <span className="font-mono text-xs">
              {lineage.slug} · {lineage.versionCount} version{lineage.versionCount === 1 ? '' : 's'}
              {lineage.active ? ` · serving v${lineage.active.versionNumber}` : ''}
              {lineage.draft ? ` · draft v${lineage.draft.versionNumber}` : ''}
            </span>
          ) : null
        }
        tabs={
          <TabsList variant="line" className="h-auto flex-wrap justify-start">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="versions">Versions</TabsTrigger>
            <TabsTrigger value="draft">Draft</TabsTrigger>
            <TabsTrigger value="assignments">Assignments</TabsTrigger>
            <TabsTrigger value="integration">Integration</TabsTrigger>
            <TabsTrigger value="test">Test run</TabsTrigger>
            <TabsTrigger value="runs">Runs</TabsTrigger>
          </TabsList>
        }
        footer={
          lineage ? (
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              {/* TASK-974 D-1 — a platform service agent belongs to the platform admin: a tenant
                  surface lists it so it is not invisible, and offers it no verbs. */}
              {hidden ? (
                <span className="text-muted-foreground mr-auto text-xs">Platform service agent — managed by the platform administrator.</span>
              ) : lineage.draft ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !draftAgent || dirty}
                    aria-describedby={unsavedReason ? 'agent-footer-unsaved' : undefined}
                    onClick={() => draftAgent && void validateDraft(draftAgent.id)}
                  >
                    {validate.isPending ? <Spinner /> : <IconShieldCheck aria-hidden className="size-4" />}
                    Validate
                  </Button>
                  {unsavedReason ? (
                    <span id="agent-footer-unsaved" role="status" className="text-muted-foreground mr-auto max-w-prose text-xs">
                      {unsavedReason}
                    </span>
                  ) : publishBlockedReason ? (
                    <span role="status" className="text-destructive mr-auto max-w-prose text-xs">
                      Publish is disabled: {publishBlockedReason}
                    </span>
                  ) : null}
                  <Button
                    type="button"
                    disabled={busy || !draftAgent || !!publishBlockedReason || dirty}
                    aria-describedby={unsavedReason ? 'agent-footer-unsaved' : undefined}
                    onClick={() => {
                      setPublished(null);
                      setPublishing(true);
                    }}
                  >
                    {publish.isPending ? <Spinner /> : <IconRocket aria-hidden className="size-4" />}
                    Publish
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !branchSource}
                  onClick={() => branchSource && void run(() => branch.mutateAsync({ id: branchSource }), 'New draft version created', 'Could not branch a new version.')}
                >
                  {branch.isPending ? <Spinner /> : <IconGitBranch aria-hidden className="size-4" />}
                  New draft
                </Button>
              )}
              <Button type="button" variant="outline" disabled={!agent || exportAgent.isPending} onClick={() => agent && void downloadBundle(agent)}>
                {exportAgent.isPending ? <Spinner /> : <IconDownload aria-hidden className="size-4" />}
                Export{agent ? ` v${agent.versionNumber}` : ''}
              </Button>
            </div>
          ) : null
        }
      >
        {!lineage ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <>
            <TabsContent value="overview" className="flex flex-col gap-4">
              {noneActive ? (
                <p className="text-warning-strong flex items-start gap-2 text-sm">
                  <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                  No version of this agent is live, so nothing assigned to it can run. Make a published version live from the Versions tab (Activate).
                </p>
              ) : null}
              {agent && !inspectedIsActive && lineage.active ? (
                <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
                  Showing v{agent.versionNumber}, which is not the live version.
                  <Button type="button" variant="link" className="h-auto p-0" onClick={() => setInspectedId(lineage.active?.id ?? null)}>
                    Show active v{lineage.active.versionNumber}
                  </Button>
                </p>
              ) : null}
              {!agent ? (
                <div className="flex flex-col gap-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ) : (
                <AgentOverview agent={agent} lineage={lineage} elevated={elevated} />
              )}
            </TabsContent>

            <TabsContent value="versions">
              <VersionHistoryPanel
                aria-label={`Versions of ${lineage.slug}`}
                versions={versionRows.map((version) => toVersionRow(version, naming))}
                isPending={versions.isPending}
                error={versions.error}
                onRetry={() => void versions.refetch()}
                actions={hidden ? undefined : versionActions}
                onOpenVersion={(row) => {
                  // TASK-1080 C1 #26 — "Open vN" shows it; the version list itself does not change.
                  setInspectedId(row.id);
                  changeTab('overview');
                }}
                caption={
                  lineage.active
                    ? `Every call to ${lineage.slug} runs the ACTIVE version, v${lineage.active.versionNumber}. Activating another published version moves that pointer; every assignment naming this slug follows it.`
                    : `No version of ${lineage.slug} is active, so the slug resolves to nothing. Activate a published version to make it serve again.`
                }
                emptyTitle="No versions yet"
                emptyDescription="This lineage has no live version rows."
              />
            </TabsContent>

            <TabsContent value="draft" className="flex flex-col gap-4">
              {!lineage.draft ? (
                <EmptyState
                  icon={IconGitBranch}
                  title="No draft is open"
                  description={`A published version is immutable. Branch a new draft from ${lineage.active ? `v${lineage.active.versionNumber}` : 'a published version'} to change the model, prompt, settings or tags.`}
                  action={
                    hidden ? undefined : (
                      <Button
                        type="button"
                        disabled={busy || !branchSource}
                        onClick={() => branchSource && void run(() => branch.mutateAsync({ id: branchSource }), 'New draft version created', 'Could not branch a new version.')}
                      >
                        <IconGitBranch aria-hidden className="size-4" />
                        New draft
                      </Button>
                    )
                  }
                />
              ) : !draftAgent ? (
                <div className="flex flex-col gap-2">
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-24 w-full" />
                </div>
              ) : (
                <>
                  <p className="text-muted-foreground text-sm">
                    Continue draft v{draftAgent.versionNumber} — {settledStatus(freshestDraft(draftAgent, versionRows)) === 'VALIDATED' ? 'validated and ready to publish' : 'not validated yet'}.
                  </p>
                  {/* AG-5 — a 412 gets the inline alert, not a toast: only a reload can succeed. */}
                  <OccConflictAlert error={update.error} onReload={() => void reloadAfterConflict()} />
                  {saveWarnings.length ? (
                    <Alert role="status">
                      <IconInfoCircle aria-hidden />
                      <AlertTitle>Saved, with {saveWarnings.length === 1 ? 'a warning' : `${saveWarnings.length} warnings`}</AlertTitle>
                      <AlertDescription>
                        <ul className="list-disc pl-5">
                          {saveWarnings.map((warning) => (
                            <li key={`${warning.code}-${warning.mode}`}>{warning.message}</li>
                          ))}
                        </ul>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {!editing ? (
                    <Button type="button" variant="outline" className="self-start" onClick={() => startEditing(draftAgent)}>
                      Edit draft
                    </Button>
                  ) : null}
                  {editing && draft ? (
                    <form
                      className="flex flex-col gap-4"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void saveDraft();
                      }}
                    >
                      {/* TASK-1036 W2 (§8.6) — four plain sections, nothing else: about, model,
                          prompt, settings. Decoding, thresholds, top-p/k, penalties and seed are
                          platform-managed (the gateway 403s a tenant write; reasoning is the tenant's
                          choice since TASK-1069 P-1, in the settings section);
                          the I/O contract is a platform-admin surface too. */}
                      <fieldset className="flex flex-col gap-3">
                        <legend className="mb-1 text-sm font-medium">About</legend>
                        <div className="flex flex-col gap-1.5">
                          <Label htmlFor="edit-name">
                            Name <span aria-hidden>*</span>
                          </Label>
                          <Input id="edit-name" required value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <Label htmlFor="edit-description">Description</Label>
                          <Textarea id="edit-description" rows={2} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
                          <p className="text-muted-foreground text-xs">What this agent is for, in a sentence your colleagues will recognise.</p>
                        </div>
                      </fieldset>

                      <fieldset className="flex flex-col gap-3">
                        <legend className="mb-1 text-sm font-medium">Model</legend>
                        <ModelPicker
                          id="edit-model"
                          task={draftAgent.task}
                          value={draft.modelId}
                          onChange={(modelId) => setDraft({ ...draft, modelId, fallbacks: draft.fallbacks.filter((entry) => entry.modelId !== modelId) })}
                        />
                        <FallbackModelsField
                          task={draftAgent.task}
                          primaryModelId={draft.modelId}
                          value={draft.fallbacks}
                          onChange={(fallbacks) => setDraft({ ...draft, fallbacks })}
                        />
                      </fieldset>

                      {draftAgent.task === 'TEXT_GENERATION' ? (
                        <fieldset className="flex flex-col gap-3">
                          <legend className="mb-1 text-sm font-medium">Prompt</legend>
                          <InstructionBindingForm
                            simple
                            value={draft.binding}
                            onChange={(binding) => setDraft({ ...draft, binding })}
                            findings={draftAgent.validationReport?.findings}
                            inheritedContextSchema={draftAgent.effectiveContextSchema?.inheritedFrom === 'workflow' ? draftAgent.effectiveContextSchema : null}
                          />
                        </fieldset>
                      ) : draftAgent.task === 'SPEECH_TO_TEXT' ? (
                        <fieldset className="flex flex-col gap-3">
                          <legend className="mb-1 text-sm font-medium">Prompt</legend>
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor="edit-initial-prompt">Context hint</Label>
                            <Textarea
                              id="edit-initial-prompt"
                              rows={3}
                              maxLength={1000}
                              aria-describedby="edit-initial-prompt-desc"
                              value={draft.initialPrompt}
                              onChange={(event) => setDraft({ ...draft, initialPrompt: event.target.value })}
                            />
                            <p id="edit-initial-prompt-desc" className="text-muted-foreground text-xs">
                              Optional. A short sentence in the style of the conversation, e.g. the clinic and its specialty.
                            </p>
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor="edit-hotwords">Key terms</Label>
                            <Input
                              id="edit-hotwords"
                              placeholder="comma-separated"
                              aria-describedby="edit-hotwords-desc"
                              value={draft.hotwords}
                              onChange={(event) => setDraft({ ...draft, hotwords: event.target.value })}
                            />
                            <p id="edit-hotwords-desc" className="text-muted-foreground text-xs">
                              Optional. Names and terms the transcript should spell correctly, separated by commas.
                            </p>
                          </div>
                        </fieldset>
                      ) : draftAgent.task === 'NAMED_ENTITY_RECOGNITION' ? (
                        <fieldset className="flex flex-col gap-3">
                          <legend className="mb-1 text-sm font-medium">Prompt</legend>
                          <div className="flex flex-col gap-1.5">
                            <Label htmlFor="edit-labels">Entity labels</Label>
                            <Input
                              id="edit-labels"
                              placeholder="comma-separated"
                              aria-describedby="edit-labels-desc"
                              value={draft.labels}
                              onChange={(event) => setDraft({ ...draft, labels: event.target.value })}
                            />
                            <p id="edit-labels-desc" className="text-muted-foreground text-xs">
                              What to look for, e.g. medication, condition. Some models always use their own fixed set.
                            </p>
                          </div>
                        </fieldset>
                      ) : null}

                      <fieldset className="flex flex-col gap-3">
                        <legend className="mb-1 text-sm font-medium">Settings</legend>
                        <AgentSimpleParameters
                          task={draftAgent.task}
                          modelId={draft.modelId}
                          value={draft.parameters}
                          onChange={(parameters) => setDraft({ ...draft, parameters })}
                          documentTemplateSlug={draft.documentTemplateSlug}
                          onDocumentTemplateChange={(documentTemplateSlug) => setDraft({ ...draft, documentTemplateSlug })}
                        />
                        <TagsField
                          id="edit-tags"
                          value={draft.tags}
                          onChange={(tags) => setDraft({ ...draft, tags })}
                          suggestionsPath="admin/agents/tags"
                          validate={(tag) => (AGENT_TAG_PATTERN.test(tag) ? null : `"${tag}" is not a valid agent tag. Use key:value — lower-case letters, digits, "-" and "_" (the value also allows "."), e.g. dept:cardiology.`)}
                          description="Agent tags are key:value, e.g. dept:cardiology. Suggestions come from tags already used by this tenant's agents."
                        />
                      </fieldset>

                      {elevated ? (
                        <details className="rounded-md border px-3 py-2">
                          <summary className="cursor-pointer text-sm font-medium">Input and output contract (platform admin)</summary>
                          <div className="flex flex-col gap-3 pt-3">
                            <p className="text-muted-foreground text-xs">Leave empty to use the standard shape for this task.</p>
                            <JsonField
                              label="Input schema"
                              value={draft.inputSchema}
                              onChange={(inputSchema) => setDraft({ ...draft, inputSchema })}
                              onValidityChange={(valid) => setSchemaValid((previous) => ({ ...previous, inputSchema: valid }))}
                            />
                            <JsonField
                              label="Output schema"
                              value={draft.outputSchema}
                              onChange={(outputSchema) => setDraft({ ...draft, outputSchema })}
                              onValidityChange={(valid) => setSchemaValid((previous) => ({ ...previous, outputSchema: valid }))}
                            />
                          </div>
                        </details>
                      ) : null}
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {saveBlockedReason ? (
                          <span id="agent-save-blocked" className="text-destructive mr-auto text-xs">
                            {saveBlockedReason}
                          </span>
                        ) : null}
                        <Button type="button" variant="outline" onClick={requestCancelEdit}>
                          Cancel
                        </Button>
                        <Button type="submit" disabled={update.isPending || !!saveBlockedReason} aria-describedby={saveBlockedReason ? 'agent-save-blocked' : undefined}>
                          {update.isPending ? <Spinner /> : null}
                          Save draft
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <FindingsList agent={draftAgent} />
                      <AgentConfigurationSummary agent={draftAgent} />
                    </>
                  )}
                </>
              )}
            </TabsContent>

            <TabsContent value="assignments" className="flex flex-col gap-4">
              {/* AG-16 — the assignment section used to render only on the ACTIVE published row, so
                  the moment that version was deprecated nothing showed what the slug served.
                  Assignment belongs to the LINEAGE, so it lives on the lineage's own tab. */}
              <OccConflictAlert
                error={assignmentError}
                onReload={() => {
                  setAssignmentError(null);
                  void assignments.refetch();
                }}
              />
              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">What serves {AGENT_TASK_LABEL[lineage.task].toLowerCase()}</h3>
                {assignments.isPending ? (
                  <Skeleton className="h-16 w-full" />
                ) : taskAssignments.length === 0 ? (
                  // AG-3 — resolution is department → tenant and then a fail-closed 503. There is
                  // no platform tier for content (TASK-890 OD-M), so "nothing is assigned" is a
                  // warning about refused requests, never "the platform has it covered".
                  <p className="text-warning-strong flex items-start gap-2 text-sm">
                    <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                    Nothing is assigned for {AGENT_TASK_LABEL[lineage.task].toLowerCase()}, so requests for it are refused (AGENT_NOT_ASSIGNED). Assign an agent to a department or to the whole tenant — a department&apos;s choice wins, and there is no platform fallback.
                  </p>
                ) : (
                  <ul className="flex flex-col divide-y" aria-label="Assignments for this task">
                    {taskAssignments.map((row) => (
                      <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          <Badge variant="outline">{scopeLabel(row, departmentName)}</Badge>
                          <span className={row.agentSlug === lineage.slug ? 'font-mono font-medium' : 'text-muted-foreground font-mono'}>{row.agentSlug}</span>
                          {row.agentSlug === lineage.slug ? <Badge variant="secondary">This agent</Badge> : null}
                          {(row.selectorTags ?? []).length ? (
                            <span className="text-muted-foreground font-mono text-xs">{(row.selectorTags ?? []).join(' + ')}</span>
                          ) : null}
                          {isSpeechToText && (row.selectorTags ?? []).length ? (
                            <Badge variant="destructive" aria-label="Never used — speech-to-text assignments ignore tags">
                              Never used
                            </Badge>
                          ) : null}
                        </span>
                        {hidden ? null : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={removeAssignment.isPending}
                            onClick={() =>
                              removeReasonGate.request({
                                title: `Remove the ${scopeLabel(row, departmentName)} assignment?`,
                                description: `${row.agentSlug} will stop serving this assignment.`,
                                confirmLabel: 'Remove assignment',
                                alwaysConfirm: true,
                                destructive: true,
                                body: <p>{removalConsequence(row)}</p>,
                                run: (reason) => removeAssignmentRow(row, reason),
                              })
                            }
                            aria-label={`Remove the ${scopeLabel(row, departmentName)} assignment for ${row.agentSlug}`}
                          >
                            Remove
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {hidden ? null : (
                <section className="flex flex-col gap-3 rounded-md border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-col text-sm">
                      <span className="font-medium">
                        {departmentId
                          ? `Assignment for ${departmentName(departmentId)}${selectorTags.length ? ` · ${selectorTags.join(' + ')}` : ''}`
                          : selectorTags.length
                            ? `Assignment for ${selectorTags.join(' + ')}`
                            : `Tenant default for ${AGENT_TASK_LABEL[lineage.task].toLowerCase()}`}
                      </span>
                      <span className="text-muted-foreground text-xs">{targetRow ? `Currently ${targetRow.agentSlug}` : 'Not assigned yet'}</span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isTargetAssigned || upsertAssignment.isPending || !!selectorProblem || sttTagsBlocked}
                      aria-describedby={sttTagsBlocked ? 'assignment-selector-stt-warning' : undefined}
                      onClick={() =>
                        setReasonGate.request({
                          title: targetRow ? `Replace ${targetRow.agentSlug}?` : 'Set agent assignment',
                          description: targetRow
                            ? `${targetRow.agentSlug} currently serves this assignment. ${lineage.name} (${lineage.slug}) will replace it.`
                            : `Record why ${lineage.name} should serve this assignment.`,
                          confirmLabel: 'Set assignment',
                          // TASK-1080 C1 #12 — replacing another agent changes what live requests run: always confirm it.
                          alwaysConfirm: !!targetRow,
                          body: targetRow ? (
                            <p>
                              From now on, {departmentId ? departmentName(departmentId) : selectorTags.length ? `requests tagged ${selectorTags.join(' + ')}` : 'every request not covered by a department'} will run{' '}
                              <span className="font-mono">{lineage.slug}</span> instead of <span className="font-mono">{targetRow.agentSlug}</span>.
                            </p>
                          ) : undefined,
                          run: writeAssignment,
                        })
                      }
                    >
                      {upsertAssignment.isPending ? <Spinner /> : null}
                      {isTargetAssigned ? 'Is assigned' : departmentId ? `Assign to ${departmentName(departmentId)}` : selectorTags.length ? 'Assign for these tags' : 'Set as tenant default'}
                    </Button>
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="assignment-department">Department</Label>
                    {departments.isPending ? (
                      <Skeleton className="h-9 w-full" />
                    ) : (
                    <Select value={departmentId || WHOLE_TENANT} onValueChange={(next) => setDepartmentId(next === WHOLE_TENANT ? '' : next)}>
                      <SelectTrigger id="assignment-department" aria-label="Department" className="w-full">
                        <SelectValue placeholder="Whole tenant" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={WHOLE_TENANT}>Whole tenant</SelectItem>
                        {(departments.data ?? []).map((department) => (
                          <SelectItem key={department.id} value={department.id}>
                            {department.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    )}
                  </div>
                  {isSpeechToText ? (
                    <p id="assignment-selector-stt-warning" className="text-warning-strong flex items-start gap-2 text-sm">
                      <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                      Speech-to-text assignments ignore tags. Assign this agent to a department instead; a tagged row will never be used.
                    </p>
                  ) : null}
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="assignment-selector">Tag selector (optional)</Label>
                    <Input
                      id="assignment-selector"
                      value={selectorInput}
                      onChange={(event) => setSelectorInput(event.target.value)}
                      placeholder="specialty:rheumatology, lang:ml"
                      aria-describedby={isSpeechToText ? 'assignment-selector-hint assignment-selector-stt-warning' : 'assignment-selector-hint'}
                      aria-invalid={!!selectorProblem}
                    />
                    <p id="assignment-selector-hint" className={selectorProblem ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
                      {selectorProblem
                        ? `“${selectorProblem}” is not a key:value tag — write it as key:value (for example specialty:${selectorProblem.toLowerCase()}).`
                        : 'Optional. Comma-separated key:value tags, e.g. specialty:cardiology. Requests carrying these tags use this assignment first; leave empty to cover every request.'}
                    </p>
                  </div>
                </section>
              )}
            </TabsContent>

            {/* TASK-965 (O-2 / AG-8) — the endpoint and SDK snippet live on the LINEAGE, not only
                in the one-shot publish dialog: derived from slug + task, reopenable at any time. */}
            <TabsContent value="integration" className="flex flex-col gap-4">
              {agent && (agent.status === 'PUBLISHED' || agent.status === 'DEPRECATED') ? (
                <IntegrationPanel
                  kind="agent"
                  slug={lineage.slug}
                  task={lineage.task}
                  versionNumber={agent.versionNumber}
                  isActive={agent.isActive}
                  /* TASK-971 lane B — the example body in every lane comes from the agent's own
                     declared input, not a placeholder. FU-1: `inputSchema` is only half of it —
                     `compiledConfig` carries the instruction's `trigger.*` bindings, which the
                     schema never declares and the invocation still requires. TASK-991 wave 2: it
                     also carries `requiredVariables` (stamped at publish), which is where the
                     panel now reads the prompt placeholders from — so no separate prop is needed. */
                  inputSchema={agent.inputSchema}
                  compiledConfig={agent.compiledConfig}
                />
              ) : (
                <EmptyState
                  icon={IconRocket}
                  title="Not published yet"
                  description={`Publish a version so your developers can call ${lineage.slug}. The endpoint and the @arcaai/vox-node snippet appear here once it is published.`}
                />
              )}
            </TabsContent>

            <TabsContent value="test" className="flex flex-col gap-3">
              <AgentTestTab lineage={lineage} draftAgent={draftAgent} activeAgent={activeAgent} inspectedAgent={agent} />
            </TabsContent>

            <TabsContent value="runs" className="flex flex-col gap-3">
              <AgentRunsTab slug={lineage.slug} runId={runId} onRunChange={(next) => onRunChange?.(next)} />
            </TabsContent>
          </>
        )}
      </DetailDrawer>

      {draftAgent ? (
        <AgentPublishDialog
          open={publishing}
          onOpenChange={(open) => {
            setPublishing(open);
            if (!open) setPublished(null);
          }}
          onConfirm={(activateOnPublish) => void confirmPublish(activateOnPublish)}
          confirming={publish.isPending}
          agent={draftAgent}
          published={published}
          activeAgent={activeAgent}
          onOpenTest={() => {
            setPublishing(false);
            changeTab('test');
          }}
        />
      ) : null}

      {lineage && dialog?.kind === 'activate' ? (
        <ActivateVersionDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          itemLabel={lineage.name}
          slug={lineage.slug}
          versionNumber={dialog.version.versionNumber}
          currentActiveVersionNumber={lineage.active?.versionNumber ?? null}
          assignment={lineage.assignment}
          isPending={activate.isPending}
          onConfirm={() => {
            void run(() => activate.mutateAsync(dialog.version.id), `v${dialog.version.versionNumber} is now the active version`, 'Could not activate that version.').then(() => setDialog(null));
          }}
        />
      ) : null}

      {lineage && dialog?.kind === 'deprecate' ? (
        <AgentDeprecateDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          itemLabel={lineage.name}
          slug={lineage.slug}
          versionNumber={dialog.version.versionNumber}
          isActive={dialog.version.isActive}
          assignment={lineage.assignment}
          usage={usage.data}
          usagePending={usage.isPending}
          isPending={deprecate.isPending}
          onConfirm={() => {
            void run(() => deprecate.mutateAsync(dialog.version.id), 'Agent version deprecated', 'Could not deprecate.').then(() => setDialog(null));
          }}
        />
      ) : null}

      {lineage && dialog?.kind === 'discard' ? (
        <DiscardDraftDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          itemLabel={lineage.name}
          slug={lineage.slug}
          versionNumber={dialog.version.versionNumber}
          isPending={remove.isPending}
          onConfirm={() => {
            void run(() => remove.mutateAsync(dialog.version.id), 'Draft discarded', 'Could not discard that draft.').then(() => setDialog(null));
          }}
        />
      ) : null}

      {lineage && dialog?.kind === 'delete' ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={`Delete v${dialog.version.versionNumber}?`}
          description={`The deprecated version is soft-deleted and disappears from the history of ${lineage.slug}. The active version and every other version are untouched.`}
          body={
            usage.isPending ? (
              <Skeleton className="h-4 w-3/4" />
            ) : usageText ? (
              <p>{usage.data && usage.data.count > 0 ? `${usageText} Those workflows keep running v${dialog.version.versionNumber} until they are republished; deleting it removes it from their history view.` : usageText}</p>
            ) : null
          }
          confirmLabel={`Delete v${dialog.version.versionNumber}`}
          destructive
          typeToConfirm={lineage.slug}
          typeToConfirmActionId="agent.delete"
          isPending={remove.isPending}
          onConfirm={() => {
            void run(() => remove.mutateAsync(dialog.version.id), 'Agent version deleted', 'Could not delete.').then(() => setDialog(null));
          }}
        />
      ) : null}

      {dialog?.kind === 'compare' ? (
        <VersionCompareDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          from={{ label: `v${dialog.previous.versionNumber}`, value: comparable(dialog.previous, naming) }}
          to={{ label: `v${dialog.version.versionNumber}`, value: comparable(dialog.version, naming) }}
          title={`Compare v${dialog.previous.versionNumber} with v${dialog.version.versionNumber}`}
          description={`What changed between these two versions of ${lineage?.slug ?? 'this agent'}. A published version compares its frozen compiled config; a draft compares its editable body.`}
        />
      ) : null}
      {confirmDiscard ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setConfirmDiscard(null)}
          title="Discard unsaved changes?"
          description={`Your edits to draft v${draftAgent?.versionNumber ?? ''} have not been saved. Discarding them cannot be undone.`}
          confirmLabel="Discard changes"
          destructive
          onConfirm={() => {
            const closing = confirmDiscard === 'close';
            setConfirmDiscard(null);
            stopEditing();
            if (closing) onOpenChange(false);
          }}
        />
      ) : null}
      {setReasonGate.dialog}
      {removeReasonGate.dialog}
    </Tabs>
  );
}
