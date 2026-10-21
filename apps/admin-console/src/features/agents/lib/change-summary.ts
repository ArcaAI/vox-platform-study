/**
 * TASK-1080 C1 #33 — the publish dialog's "what changes": the draft against the LIVE version,
 * area by area. Names the areas only (the Versions tab's Compare shows the detail), so a tenant
 * surface never prints a parameter tree.
 */
import type { Agent } from '../api/types';

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function chain(agent: Agent): string[] {
  return [...agent.fallbacks].sort((a, b) => a.priority - b.priority).map((fallback) => `${fallback.modelId}:${fallback.enabled}`);
}

export function agentChangeSummary(active: Agent, draft: Agent): string[] {
  const changes: string[] = [];
  if (active.name !== draft.name) changes.push('Name');
  if ((active.description ?? '') !== (draft.description ?? '')) changes.push('Description');
  if (active.modelId !== draft.modelId) changes.push(`Model: ${active.modelSlug ?? 'previous model'} → ${draft.modelSlug ?? 'new model'}`);
  if (!same(chain(active), chain(draft))) changes.push('Fallback models');
  if (!same(active.instruction, draft.instruction)) changes.push('Prompt');
  if (active.contextSchemaId !== draft.contextSchemaId || active.contextSchemaVersionNumber !== draft.contextSchemaVersionNumber) changes.push('Context schema');
  if (!same(active.parameters, draft.parameters)) changes.push('Settings');
  if (!same(active.inputSchema, draft.inputSchema) || !same(active.outputSchema, draft.outputSchema)) changes.push('Input / output contract');
  if (!same([...active.tags].sort(), [...draft.tags].sort())) changes.push('Tags');
  return changes;
}
