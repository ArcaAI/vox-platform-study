'use client';

/**
 * TASK-1114 (AC-8) — the Draft configuration form, extracted unchanged from the drawer's Draft tab
 * (`agent-detail.tsx`) so the drawer and the Agent Studio's left pane edit a draft with ONE form.
 * It owns no state: the caller holds the `DraftForm` buffer, the ETag it was read with and the
 * save, exactly as the drawer always did.
 *
 * TASK-1036 W2 (§8.6) — four plain sections: about, model, prompt, settings (+ the platform-admin
 * I/O contract).
 */
import { useState, type Dispatch, type SetStateAction } from 'react';
import { AGENT_TAG_PATTERN } from '@arcaai/workflow-contract';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { AgentSimpleParameters } from '@/shared/agent-wizard/simple-parameters';
import { documentTemplateSlugOf } from '@/shared/agent-wizard/instruction-extras';
import { TagsField } from '@/shared/tags-field';
import type { Agent } from '../api';
import type { DraftForm } from '../lib/draft-patch';
import { FallbackModelsField } from './fallback-models-field';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { InstructionBindingForm, fragmentsReplacedBy, instructionToBinding } from './instruction-binding-form';
import { JsonField } from './json-field';
import { ModelPicker } from './model-picker';

function stringField(instruction: Record<string, unknown> | null, key: string): string {
  const value = instruction?.[key];
  return typeof value === 'string' ? value : '';
}

/** The edit buffer seeded from a draft row. */
export function draftFromAgent(agent: Agent): DraftForm {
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

export interface SchemaValidity {
  inputSchema: boolean;
  outputSchema: boolean;
}

export interface DraftConfigFormProps {
  /** The open draft row the buffer was seeded from. */
  agent: Agent;
  draft: DraftForm;
  onChange: (next: DraftForm) => void;
  onSchemaValidityChange: Dispatch<SetStateAction<SchemaValidity>>;
  /** Super admin — the I/O contract section shows. */
  elevated: boolean;
  /** Why Save is unavailable (`draftSaveBlockedReason`), or `null`. */
  saveBlockedReason: string | null;
  saving: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

export function DraftConfigForm({ agent, draft, onChange, onSchemaValidityChange, elevated, saveBlockedReason, saving, onSubmit, onCancel }: DraftConfigFormProps) {
  // TASK-1157 AC-4 — a save that swaps stored fragments for another source is asked first.
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  const stored = instructionToBinding(agent.instruction as Record<string, unknown> | null, agent.contextSchemaId, agent.contextSchemaVersionNumber);
  const replaced = fragmentsReplacedBy(stored, draft.binding);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (replaced > 0) setConfirmingReplace(true);
        else onSubmit();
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
          <Input id="edit-name" required value={draft.name} onChange={(event) => onChange({ ...draft, name: event.target.value })} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-description">Description</Label>
          <Textarea id="edit-description" rows={2} value={draft.description} onChange={(event) => onChange({ ...draft, description: event.target.value })} />
          <p className="text-muted-foreground text-xs">What this agent is for, in a sentence your colleagues will recognise.</p>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">Model</legend>
        <ModelPicker
          id="edit-model"
          task={agent.task}
          value={draft.modelId}
          onChange={(modelId) => onChange({ ...draft, modelId, fallbacks: draft.fallbacks.filter((entry) => entry.modelId !== modelId) })}
        />
        <FallbackModelsField
          task={agent.task}
          primaryModelId={draft.modelId}
          value={draft.fallbacks}
          onChange={(fallbacks) => onChange({ ...draft, fallbacks })}
        />
      </fieldset>

      {agent.task === 'TEXT_GENERATION' ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">Prompt</legend>
          <InstructionBindingForm
            simple
            value={draft.binding}
            onChange={(binding) => onChange({ ...draft, binding })}
            findings={agent.validationReport?.findings}
            inheritedContextSchema={agent.effectiveContextSchema?.inheritedFrom === 'workflow' ? agent.effectiveContextSchema : null}
          />
        </fieldset>
      ) : agent.task === 'SPEECH_TO_TEXT' ? (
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
              onChange={(event) => onChange({ ...draft, initialPrompt: event.target.value })}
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
              onChange={(event) => onChange({ ...draft, hotwords: event.target.value })}
            />
            <p id="edit-hotwords-desc" className="text-muted-foreground text-xs">
              Optional. Names and terms the transcript should spell correctly, separated by commas.
            </p>
          </div>
        </fieldset>
      ) : agent.task === 'NAMED_ENTITY_RECOGNITION' ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">Prompt</legend>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-labels">Entity labels</Label>
            <Input
              id="edit-labels"
              placeholder="comma-separated"
              aria-describedby="edit-labels-desc"
              value={draft.labels}
              onChange={(event) => onChange({ ...draft, labels: event.target.value })}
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
          task={agent.task}
          modelId={draft.modelId}
          value={draft.parameters}
          onChange={(parameters) => onChange({ ...draft, parameters })}
          documentTemplateSlug={draft.documentTemplateSlug}
          onDocumentTemplateChange={(documentTemplateSlug) => onChange({ ...draft, documentTemplateSlug })}
        />
        <TagsField
          id="edit-tags"
          value={draft.tags}
          onChange={(tags) => onChange({ ...draft, tags })}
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
              onChange={(inputSchema) => onChange({ ...draft, inputSchema })}
              onValidityChange={(valid) => onSchemaValidityChange((previous) => ({ ...previous, inputSchema: valid }))}
            />
            <JsonField
              label="Output schema"
              value={draft.outputSchema}
              onChange={(outputSchema) => onChange({ ...draft, outputSchema })}
              onValidityChange={(valid) => onSchemaValidityChange((previous) => ({ ...previous, outputSchema: valid }))}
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
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving || !!saveBlockedReason} aria-describedby={saveBlockedReason ? 'agent-save-blocked' : undefined}>
          {saving ? <Spinner /> : null}
          Save draft
        </Button>
      </div>
      <ConfirmDialog
        open={confirmingReplace}
        onOpenChange={setConfirmingReplace}
        title={`Replace ${replaced} fragment${replaced === 1 ? '' : 's'}?`}
        description="This draft's composable fragments will be replaced by the instruction source you chose. Published versions are not affected."
        confirmLabel="Replace fragments"
        destructive
        onConfirm={() => {
          setConfirmingReplace(false);
          onSubmit();
        }}
      />
    </form>
  );
}
