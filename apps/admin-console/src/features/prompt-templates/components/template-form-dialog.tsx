'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { deriveVariableDeclarations } from '@arcaai/workflow-contract';
import { IconEraser, IconPlayerPlay, IconPlus, IconTrash, IconWand } from '@tabler/icons-react';
import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { GatewayError } from '@/shared/api';
import { TemplateField, templateSyntaxLint, variableNamePaths, withPlatformPaths } from '@/shared/template-editor';
import { ReasonField } from '@/shared/action-confirmations/reason-field';
import { useActionConfirmation } from '@/shared/action-confirmations/use-action-confirmation';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { TagsField } from '@/shared/tags-field';
import { useCreateTemplate, useDepartments, useUpdateTemplate } from '../api/hooks';
import type {
  InlinePromptEdit,
  PromptTemplate,
  PromptTemplateCategory,
  PromptTemplateStatus,
  PromptVariableDeclaration,
  PromptVariableType,
} from '../api/types';

const VARIABLE_TYPE_OPTIONS: { value: PromptVariableType; label: string }[] = [
  { value: 'string', label: 'String' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'date', label: 'Date' },
  { value: 'json', label: 'JSON' },
];

/**
 * Stable React keys for the variable rows (TASK-1080 F36). A declaration is a plain wire object with
 * no id of its own, and the rows are edited by replacing the object, so the key travels with it via a
 * WeakMap: an edit copies the key onto the replacement, a removal drops the object, and an index-keyed
 * list can no longer hand one row's focus/DOM state to its neighbour.
 */
const rowKeys = new WeakMap<PromptVariableDeclaration, string>();
let rowKeySeq = 0;

function rowKey(variable: PromptVariableDeclaration): string {
  let key = rowKeys.get(variable);
  if (!key) {
    rowKeySeq += 1;
    key = `variable-row-${rowKeySeq}`;
    rowKeys.set(variable, key);
  }
  return key;
}

function carryRowKey(from: PromptVariableDeclaration, to: PromptVariableDeclaration): PromptVariableDeclaration {
  rowKeys.set(to, rowKey(from));
  return to;
}

/** A declared variable is a ROOT identifier (`{{a.b}}` declares `a`) — the contract's identifier grammar. */
const VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** One message per row (null = fine): empty, not an identifier, or a duplicate of an earlier row. */
export function variableNameProblems(variables: PromptVariableDeclaration[]): (string | null)[] {
  const seen = new Set<string>();
  return variables.map((variable) => {
    const name = variable.name;
    if (name === '') return 'Enter a name, or remove this row.';
    if (!VARIABLE_NAME_PATTERN.test(name)) return 'Use letters, digits and underscores, starting with a letter or underscore.';
    if (seen.has(name)) return `“${name}” is already declared above.`;
    seen.add(name);
    return null;
  });
}

const VARIABLE_PROBLEM_REASON = 'Fix the variable names to save.';

/**
 * TASK-1094 M12 — the reason shown beside a disabled Create / Save / Approve while the body does
 * not parse. Same predicate as the editor's squiggle (`templateSyntaxLint`) and the server's 400.
 */
export const SYNTAX_PROBLEM_REASON = 'Fix the template syntax error in the prompt content first.';

export function hasTemplateSyntaxError(content: string | null | undefined): boolean {
  return content ? templateSyntaxLint(content).length > 0 : false;
}

/**
 * The variable-declarations repeater (TASK-890 §3.6, "Derive v2" TASK-1036 §3.1) — shared by the
 * create and edit forms. "Derive from content" calls `deriveVariableDeclarations`
 * (`@arcaai/workflow-contract`), the SAME function the server runs on create/update, so the list
 * shown here is the list stored: one declaration per ROOT name (`{{a.b}}` declares `a`, as JSON),
 * existing declarations kept verbatim, and namespace roots (`trigger`, `context`, …) and platform
 * variables never offered. A declaration the content no longer references is shown STALE and is
 * only removed after the author confirms ("Remove stale").
 */
function PromptVariablesEditor({
  variables,
  onChange,
  content,
}: {
  variables: PromptVariableDeclaration[];
  onChange: (next: PromptVariableDeclaration[]) => void;
  content: string;
}) {
  const [confirmingStale, setConfirmingStale] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  // A row the author has not named yet is not "stale" — it is unfinished.
  const stale = useMemo(
    () => new Set(deriveVariableDeclarations(content, variables).stale.filter((name) => name !== '')),
    [content, variables],
  );
  const problems = useMemo(() => variableNameProblems(variables), [variables]);

  function updateAt(index: number, patch: Partial<PromptVariableDeclaration>) {
    onChange(variables.map((variable, i) => (i === index ? carryRowKey(variable, { ...variable, ...patch }) : variable)));
  }

  function removeAt(index: number) {
    onChange(variables.filter((_, i) => i !== index));
  }

  function addVariable() {
    onChange([...variables, { name: '', type: 'string', required: false }]);
  }

  function deriveFromContent() {
    const result = deriveVariableDeclarations(content, variables);
    if (result.added.length > 0) onChange(result.declarations);
    const count = result.added.length;
    setAnnouncement(count === 0 ? 'No new variables found.' : `Added ${count} ${count === 1 ? 'variable' : 'variables'}: ${result.added.join(', ')}.`);
  }

  function removeStale() {
    onChange(variables.filter((variable) => !stale.has(variable.name)));
    setAnnouncement(`Removed ${stale.size} stale ${stale.size === 1 ? 'variable' : 'variables'}.`);
    setConfirmingStale(false);
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Variables</span>
        <div className="flex items-center gap-2">
          {stale.size > 0 ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setConfirmingStale(true)}>
              <IconEraser aria-hidden />
              Remove stale ({stale.size})
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={deriveFromContent}>
            <IconWand aria-hidden />
            Derive from content
          </Button>
        </div>
      </div>
      <p className="text-muted-foreground text-xs">
        Optional variables render empty when no value is provided. Required variables must be supplied, or the prompt fails by name.
      </p>
      <p role="status" className="text-muted-foreground text-xs empty:sr-only">
        {announcement}
      </p>
      <ConfirmDialog
        open={confirmingStale}
        onOpenChange={setConfirmingStale}
        title="Remove stale variables?"
        description={`These declarations are no longer referenced by the prompt content: ${[...stale].join(', ')}.`}
        confirmLabel="Remove stale variables"
        onConfirm={removeStale}
      />
      {variables.length === 0 ? <p className="text-muted-foreground text-xs">No declared variables yet.</p> : null}
      {variables.map((variable, index) => (
        <div key={rowKey(variable)} className="grid grid-cols-1 items-end gap-2 rounded-md border p-2 sm:grid-cols-12">
          <div className="flex flex-col gap-1 sm:col-span-3">
            <Label htmlFor={`variable-name-${index}`} className="text-xs">
              Name
              {stale.has(variable.name) ? (
                <Badge variant="outline" className="ml-1.5 text-[10px]">
                  no longer used
                </Badge>
              ) : null}
            </Label>
            <Input
              id={`variable-name-${index}`}
              value={variable.name}
              onChange={(event) => updateAt(index, { name: event.target.value })}
              placeholder="topic"
              className={cn('font-mono text-xs', stale.has(variable.name) && 'text-muted-foreground line-through')}
              autoComplete="off"
              aria-invalid={problems[index] ? true : undefined}
              aria-describedby={problems[index] ? `variable-name-${index}-problem` : undefined}
            />
            {problems[index] ? (
              <p id={`variable-name-${index}-problem`} className="text-destructive text-xs">
                {problems[index]}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label htmlFor={`variable-type-${index}`} className="text-xs">
              Type
            </Label>
            <Select value={variable.type} onValueChange={(next) => updateAt(index, { type: next as PromptVariableType })}>
              <SelectTrigger id={`variable-type-${index}`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {VARIABLE_TYPE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1 sm:col-span-2">
            <Label htmlFor={`variable-default-${index}`} className="text-xs">
              Default
            </Label>
            <Input
              id={`variable-default-${index}`}
              value={variable.default ?? ''}
              onChange={(event) => updateAt(index, { default: event.target.value || undefined })}
              className="text-xs"
              autoComplete="off"
            />
          </div>
          <div className="flex flex-col gap-1 sm:col-span-3">
            <Label htmlFor={`variable-description-${index}`} className="text-xs">
              Description
            </Label>
            <Input
              id={`variable-description-${index}`}
              value={variable.description ?? ''}
              onChange={(event) => updateAt(index, { description: event.target.value || undefined })}
              className="text-xs"
              autoComplete="off"
            />
          </div>
          <div className="flex items-center gap-1.5 sm:col-span-1">
            <Switch
              id={`variable-required-${index}`}
              aria-label={`Required: ${variable.name || 'new variable'}`}
              checked={variable.required}
              onCheckedChange={(checked) => updateAt(index, { required: checked })}
            />
            <Label htmlFor={`variable-required-${index}`} className="text-xs">
              Req.
            </Label>
          </div>
          <div className="flex justify-end sm:col-span-1">
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${variable.name || 'variable'}`} onClick={() => removeAt(index)}>
              <IconTrash aria-hidden />
            </Button>
          </div>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" className="self-start" onClick={addVariable}>
        <IconPlus aria-hidden />
        Add variable
      </Button>
    </div>
  );
}

const CATEGORY_OPTIONS: { value: PromptTemplateCategory; label: string }[] = [
  { value: 'SYSTEM', label: 'System' },
  { value: 'SUMMARY', label: 'Summary' },
  { value: 'DNA_ANALYSIS', label: 'DNA analysis' },
  { value: 'CUSTOM', label: 'Custom' },
];

const STATUS_OPTIONS: { value: PromptTemplateStatus; label: string }[] = [
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PUBLISHED', label: 'Published' },
];

const TAGS_DESCRIPTION = (
  <>
    Tags select prompts at resolution time (<span className="font-mono">pre-summary</span>) and carry the department axis as{' '}
    <span className="font-mono">dept:&lt;slug&gt;</span>.
  </>
);

function RequiredMark() {
  return (
    <span aria-hidden className="text-destructive">
      *
    </span>
  );
}

/**
 * The template body: a `TemplateEditor` completing the template's own declared variables and
 * flagging a placeholder that does not parse. Which `context.*` paths resolve is decided by each
 * agent that binds the template, so the body is checked for syntax only here; the binding agent's
 * publish (and its editor) checks the references.
 */
function TemplateContentField({
  value,
  onChange,
  variables,
  placeholder,
}: {
  value: string;
  onChange: (next: string) => void;
  variables: PromptVariableDeclaration[];
  placeholder?: string;
}) {
  // The template's own declarations, then the platform's `context.*` names a binding agent resolves.
  const paths = withPlatformPaths(
    variableNamePaths(
      variables.map((variable) => variable.name),
      'declared',
    ),
  );
  return (
    <div className="flex min-h-40 flex-1 flex-col">
      <TemplateField
        label="Prompt content"
        required
        value={value}
        onChange={onChange}
        paths={paths}
        lint={templateSyntaxLint}
        minLines={10}
        placeholder={placeholder}
      />
    </div>
  );
}

/** Footer row shared by the two forms — the drawer body owns scrolling, this stays inline. */
function FormActions({ children }: { children: React.ReactNode }) {
  return <div className="flex shrink-0 items-center justify-end gap-2">{children}</div>;
}

/**
 * Create form body (no dialog chrome) — hosted in the console-wide `DetailDrawer`
 * create mode. POST /admin/prompt-templates; v1 content is created server-side.
 */
export function CreateTemplateForm({ onCreated, onCancel }: { onCreated: (template: PromptTemplate) => void; onCancel: () => void }) {
  const createTemplate = useCreateTemplate();
  const departmentsQuery = useDepartments();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<PromptTemplateCategory>('SUMMARY');
  const [status, setStatus] = useState<PromptTemplateStatus>('DRAFT');
  const [departmentId, setDepartmentId] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState('');
  const [variables, setVariables] = useState<PromptVariableDeclaration[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [changeReason, setChangeReason] = useState('');
  const reasonPolicy = useActionConfirmation('promptTemplate.create');
  const variablesInvalid = variableNameProblems(variables).some(Boolean);
  const syntaxInvalid = hasTemplateSyntaxError(content);
  const createBlockedReason = syntaxInvalid
    ? SYNTAX_PROBLEM_REASON
    : variablesInvalid
    ? VARIABLE_PROBLEM_REASON
    : !name.trim()
    ? 'Enter a name to create the prompt.'
    : !content
      ? 'Write the prompt content to create it.'
      : !reasonPolicy.isSatisfied(changeReason)
        ? 'Add a change reason to create the prompt.'
        : null;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    createTemplate.mutate(
      {
        name: name.trim(),
        category,
        status,
        content,
        description: description.trim() || undefined,
        departmentId: departmentId || undefined,
        variables: variables.length > 0 ? variables : undefined,
        tags: tags.length > 0 ? tags : undefined,
        changeReason: changeReason.trim() || undefined,
      },
      {
        onSuccess: (template) => {
          toast.success(`Template "${template.name}" created`);
          onCreated(template);
        },
        onError: (error) => toast.error(error instanceof GatewayError ? error.message : 'Could not create the template.'),
      },
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="create-template-name">
            Name <RequiredMark />
          </Label>
          <Input
            id="create-template-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Cardiology Notes"
            autoComplete="off"
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="create-template-category">
            Category <RequiredMark />
          </Label>
          <Select value={category} onValueChange={(next) => setCategory(next as PromptTemplateCategory)}>
            <SelectTrigger id="create-template-category" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CATEGORY_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="create-template-status">Status</Label>
          <Select value={status} onValueChange={(next) => setStatus(next as PromptTemplateStatus)}>
            <SelectTrigger id="create-template-status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="create-template-department">Department</Label>
          <Select value={departmentId || 'none'} onValueChange={(next) => setDepartmentId(next === 'none' ? '' : next)}>
            <SelectTrigger id="create-template-department" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">All departments</SelectItem>
              {(departmentsQuery.data ?? []).map((department) => (
                <SelectItem key={department.id} value={department.id}>
                  {department.code ?? department.name ?? department.id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="create-template-description">Description</Label>
        <Input
          id="create-template-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="What this prompt is for"
          autoComplete="off"
        />
      </div>
      <TemplateContentField
        value={content}
        onChange={setContent}
        variables={variables}
        placeholder={'You are a clinical scribe. Summarize {{transcript}} as…'}
      />
      <PromptVariablesEditor variables={variables} onChange={setVariables} content={content} />
      <TagsField id="create-template-tags" value={tags} onChange={setTags} description={TAGS_DESCRIPTION} />
      <ReasonField actionId="promptTemplate.create" label="Change reason" value={changeReason} onChange={setChangeReason} disabled={createTemplate.isPending} />
      <FormActions>
        {createBlockedReason ? <p className="text-muted-foreground mr-auto text-sm">{createBlockedReason}</p> : null}
        <Button type="button" variant="outline" onClick={onCancel} disabled={createTemplate.isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim() || !content || syntaxInvalid || variablesInvalid || !reasonPolicy.isSatisfied(changeReason) || createTemplate.isPending}>
          {createTemplate.isPending ? <Spinner /> : null}
          Create Prompt
        </Button>
      </FormActions>
    </form>
  );
}

/**
 * Edit form body (no dialog chrome) — hosted in the drawer's Overview tab.
 * PATCH /admin/prompt-templates/:id with optimistic concurrency; a content edit
 * bumps currentVersionNumber server-side (new PromptVersion row). 412/428 render
 * the inline OCC alert instead of a toast.
 *
 * TASK-1085 — while the content or variables differ from the saved row, the form reports that edit
 * (`onUnsavedEditChange`, `null` once it matches again) and offers "Test this edit" (`onTestEdit`),
 * which the drawer turns into a Test-run of the unsaved text. Name, status, description and tags
 * do not change what a run sends, so they never make an edit "testable".
 */
export function EditTemplateForm({
  template,
  etag,
  onSaved,
  onReload,
  onUnsavedEditChange,
  onTestEdit,
}: {
  template: PromptTemplate;
  etag: string | null;
  onSaved: () => void;
  onReload: () => void;
  onUnsavedEditChange?: (edit: InlinePromptEdit | null) => void;
  onTestEdit?: () => void;
}) {
  const updateTemplate = useUpdateTemplate();
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description ?? '');
  const [content, setContent] = useState(template.content);
  const [status, setStatus] = useState<PromptTemplateStatus>(template.status);
  const [variables, setVariables] = useState<PromptVariableDeclaration[]>(template.declaredVariables ?? []);
  const [tags, setTags] = useState<string[]>(template.tags ?? []);
  const [changeReason, setChangeReason] = useState('');
  const reasonPolicy = useActionConfirmation('promptTemplate.update');
  /**
   * `PATCH :id` accepts DRAFT|PUBLISHED only — APPROVED is granted by
   * `POST :id/approve`, never by an edit. So an APPROVED row needs its own
   * (non-settable) entry here, or the Select renders an EMPTY trigger and the
   * form has no honest way to show what the row's status actually is.
   */
  const statusOptions = template.status === 'APPROVED' ? [...STATUS_OPTIONS, { value: 'APPROVED' as const, label: 'Approved' }] : STATUS_OPTIONS;
  // Save is offered only once a saved field differs from the loaded row: a
  // pristine PATCH changes nothing, and the service refuses it (400). The change
  // reason alone is not a change — it annotates the version a real edit creates.
  const differsFrom = (row: PromptTemplate) =>
    name.trim() !== row.name ||
    (description.trim() || null) !== (row.description || null) ||
    content !== row.content ||
    status !== row.status ||
    JSON.stringify(variables) !== JSON.stringify(row.declaredVariables ?? []) ||
    JSON.stringify(tags) !== JSON.stringify(row.tags ?? []);
  const isDirty = differsFrom(template);

  // TASK-1080 F07 — rebase instead of remount. When the server row moves (a Reload after an OCC
  // conflict, or our own save), the parent used to remount this form via `key`, silently discarding
  // the admin's edits while the alert claimed they were kept. Now the form tracks the row it was last
  // synced to: a PRISTINE form adopts the new values, a dirty one keeps the local edits and only the
  // comparison baseline (and, via the `etag` prop, the next save's If-Match) moves.
  const [base, setBase] = useState(template);
  const [adoptNext, setAdoptNext] = useState(false);
  if (template !== base && (template.updatedAt !== base.updatedAt || template.version !== base.version)) {
    const pristine = !differsFrom(base);
    setBase(template);
    if (pristine || adoptNext) {
      setName(template.name);
      setDescription(template.description ?? '');
      setContent(template.content);
      setStatus(template.status);
      setVariables(template.declaredVariables ?? []);
      setTags(template.tags ?? []);
      setAdoptNext(false);
    }
  }
  const variablesInvalid = variableNameProblems(variables).some(Boolean);
  const syntaxInvalid = hasTemplateSyntaxError(content);
  const runnableChanged = content !== template.content || JSON.stringify(variables) !== JSON.stringify(template.declaredVariables ?? []);
  const unsavedEdit = useMemo<InlinePromptEdit | null>(
    () => (runnableChanged && content && !variablesInvalid ? { content, variables } : null),
    [runnableChanged, content, variables, variablesInvalid],
  );
  useEffect(() => {
    onUnsavedEditChange?.(unsavedEdit);
  }, [unsavedEdit, onUnsavedEditChange]);
  const occError =
    updateTemplate.error instanceof GatewayError && (updateTemplate.error.isVersionConflict || updateTemplate.error.isMissingPrecondition)
      ? updateTemplate.error
      : null;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!etag) return;
    updateTemplate.mutate(
      {
        id: template.id,
        patch: {
          name: name.trim(),
          description: description.trim() || undefined,
          content,
          // Only a CHANGED status travels. Sending the row's current status
          // back is a no-op for every value except APPROVED, which the update
          // DTO rejects outright (400) — which is how editing any approved
          // template used to fail, including every cloned SYSTEM prompt.
          ...(status === template.status ? {} : { status }),
          variables,
          tags,
          changeReason: changeReason.trim() || undefined,
        },
        etag,
      },
      {
        onSuccess: () => {
          toast.success('Template updated');
          setChangeReason('');
          setAdoptNext(true);
          onSaved();
        },
        onError: (error) => {
          // A 412/428 renders the inline OCC alert instead of a toast.
          if (error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition)) return;
          toast.error(error instanceof GatewayError ? error.message : 'Could not update the template.');
        },
      },
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
      <OccConflictAlert
        error={occError}
        editsKept
        onReload={() => {
          // Keeps the local edits (see the rebase above); the refetched ETag arms the next save.
          onReload();
          updateTemplate.reset();
          toast.info('Loaded the latest version. Your edits are kept on top of it.');
        }}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="edit-template-name">
            Name <RequiredMark />
          </Label>
          <Input
            id="edit-template-name"
            aria-label="Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
            required
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="edit-template-status">Status</Label>
          <Select value={status} onValueChange={(next) => setStatus(next as PromptTemplateStatus)}>
            <SelectTrigger id="edit-template-status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {statusOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="edit-template-description">Description</Label>
        <Input id="edit-template-description" value={description} onChange={(event) => setDescription(event.target.value)} autoComplete="off" />
      </div>
      <TemplateContentField value={content} onChange={setContent} variables={variables} />
      <PromptVariablesEditor variables={variables} onChange={setVariables} content={content} />
      <TagsField id="edit-template-tags" value={tags} onChange={setTags} description={TAGS_DESCRIPTION} />
      <ReasonField
        actionId="promptTemplate.update"
        id="edit-template-change-reason"
        label="Change reason"
        placeholder="Stored in the version history"
        value={changeReason}
        onChange={setChangeReason}
        disabled={updateTemplate.isPending}
      />
      <FormActions>
        {syntaxInvalid ? (
          <p className="text-destructive text-sm">{SYNTAX_PROBLEM_REASON}</p>
        ) : variablesInvalid ? (
          <p className="text-destructive text-sm">{VARIABLE_PROBLEM_REASON}</p>
        ) : isDirty ? null : (
          <p className="text-sm text-muted-foreground">No changes to save</p>
        )}
        {unsavedEdit && onTestEdit ? (
          <Button type="button" variant="outline" onClick={onTestEdit}>
            <IconPlayerPlay aria-hidden />
            Test this edit
          </Button>
        ) : null}
        <Button type="submit" disabled={!isDirty || !name.trim() || !content || syntaxInvalid || variablesInvalid || !etag || !reasonPolicy.isSatisfied(changeReason) || updateTemplate.isPending}>
          {updateTemplate.isPending ? <Spinner /> : null}
          Save changes
        </Button>
      </FormActions>
    </form>
  );
}
