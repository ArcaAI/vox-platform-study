/**
 * TASK-1080 C1 — the draft editor's save, as pure functions.
 *
 * What it fixes, by finding:
 *  - #13 `isDraftDirty` — the drawer can tell an untouched form from one with edits, so leaving
 *    it (Cancel, closing the drawer) asks first and Validate/Publish say "save your edits first".
 *  - #16 a platform admin who CLEARS a schema sends `null`; an absent key is "leave it alone", so
 *    clearing used to save nothing at all while the form said it had.
 *  - #17 a schema field holding invalid JSON blocks Save (the field keeps its last VALID value,
 *    so saving would have stored something other than what is on screen).
 *  - #19 an instruction is never silently dropped: a text agent with no prompt is blocked with a
 *    reason, and clearing the NER labels sends an explicit empty instruction.
 */
import { withDocumentTemplate } from '@/shared/agent-wizard/instruction-extras';
import type { AgentFallbackEntry, AgentTask, UpdateAgentRequest } from '../api/types';
import { instructionFromBinding, type InstructionBindingValue } from '../components/instruction-binding-form';

export interface DraftForm {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  inputSchema: Record<string, unknown> | null;
  outputSchema: Record<string, unknown> | null;
  modelId: string;
  fallbacks: AgentFallbackEntry[];
  tags: string[];
  /** TASK-1036 OD-7 — `instruction.documentTemplate.slug`; the latest approved version, never pinned. */
  documentTemplateSlug: string | null;
  binding: InstructionBindingValue;
  initialPrompt: string;
  hotwords: string;
  /** TASK-930 — the NER label set, comma-separated in the field and split on save. */
  labels: string;
}

export function isDraftDirty(base: DraftForm | null, current: DraftForm | null): boolean {
  if (!base || !current) return false;
  return JSON.stringify(base) !== JSON.stringify(current);
}

function list(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** The instruction the form describes, or `undefined` for "send nothing" (unchanged). */
function instructionOf(task: AgentTask, base: DraftForm, draft: DraftForm): Record<string, unknown> | undefined {
  if (task === 'TEXT_GENERATION') return withDocumentTemplate(instructionFromBinding(draft.binding), draft.documentTemplateSlug);
  if (task === 'SPEECH_TO_TEXT') {
    const hotwords = list(draft.hotwords);
    return { ...(draft.initialPrompt ? { initialPrompt: draft.initialPrompt } : {}), ...(hotwords.length ? { hotwords } : {}) };
  }
  if (task === 'NAMED_ENTITY_RECOGNITION') {
    const labels = list(draft.labels);
    if (labels.length) return { labels };
    // Cleared on purpose ⇒ say so; never had any ⇒ leave the row as it is (a fixed-label
    // checkpoint keeps emitting its own taxonomy either way).
    return list(base.labels).length ? {} : undefined;
  }
  return undefined;
}

export function buildDraftPatch(task: AgentTask, base: DraftForm, draft: DraftForm, elevated: boolean): UpdateAgentRequest {
  const instruction = instructionOf(task, base, draft);
  const patch: UpdateAgentRequest = {
    name: draft.name,
    description: draft.description,
    modelId: draft.modelId,
    fallbacks: draft.fallbacks,
    parameters: draft.parameters,
    tags: draft.tags,
    ...(instruction ? { instruction } : {}),
    ...(task === 'TEXT_GENERATION' ? { contextSchemaId: draft.binding.contextSchemaId, contextSchemaVersionNumber: draft.binding.contextSchemaVersionNumber } : {}),
  };
  // TASK-1036 W2 — the I/O contract is a platform-admin surface; a tenant's save never sends it.
  // Sent only when it CHANGED, and as `null` when it was cleared (PATCH leaves absent keys alone).
  if (elevated) {
    if (JSON.stringify(base.inputSchema) !== JSON.stringify(draft.inputSchema)) patch.inputSchema = draft.inputSchema as Record<string, unknown>;
    if (JSON.stringify(base.outputSchema) !== JSON.stringify(draft.outputSchema)) patch.outputSchema = draft.outputSchema as Record<string, unknown>;
  }
  return patch;
}

/** Why Save is disabled, in words, or `null` when it may run. */
export function draftSaveBlockedReason(task: AgentTask, draft: DraftForm, schemaValid: { inputSchema: boolean; outputSchema: boolean }): string | null {
  if (!draft.name.trim()) return 'Give the agent a name.';
  if (!schemaValid.inputSchema) return 'The input schema is not valid JSON — fix it or clear it.';
  if (!schemaValid.outputSchema) return 'The output schema is not valid JSON — fix it or clear it.';
  if (task === 'TEXT_GENERATION') {
    const instruction = instructionFromBinding(draft.binding);
    const empty = !instruction || (typeof instruction.systemPrompt === 'string' && instruction.systemPrompt.trim() === '');
    if (empty) return 'Add a prompt — a text agent cannot run without one.';
  }
  return null;
}
