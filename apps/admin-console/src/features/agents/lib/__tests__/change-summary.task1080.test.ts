/** TASK-1080 C1 #33 — what publishing the draft changes, against the live version, in words. */
import { describe, expect, it } from 'vitest';
import type { Agent } from '../../api/types';
import { agentChangeSummary } from '../change-summary';

const base = {
  name: 'Scribe',
  description: null,
  modelId: 'm-1',
  modelSlug: 'gemma',
  fallbacks: [],
  instruction: { systemPrompt: 'A' },
  parameters: { generation: { temperature: 0.2 } },
  inputSchema: null,
  outputSchema: null,
  tags: ['dept:gp'],
  contextSchemaId: null,
} as unknown as Agent;

describe('agentChangeSummary', () => {
  it('says nothing changed for identical configuration', () => {
    expect(agentChangeSummary(base, { ...base })).toEqual([]);
  });

  it('names each changed area', () => {
    const changes = agentChangeSummary(base, {
      ...base,
      name: 'Scribe 2',
      modelId: 'm-2',
      modelSlug: 'qwen',
      instruction: { systemPrompt: 'B' },
      parameters: { generation: { temperature: 0.7 } },
      tags: [],
      fallbacks: [{ priority: 1, modelId: 'm-3', modelSlug: 'llama', enabled: true }],
    } as unknown as Agent);
    expect(changes).toEqual(['Name', 'Model: gemma → qwen', 'Fallback models', 'Prompt', 'Settings', 'Tags']);
  });
});
