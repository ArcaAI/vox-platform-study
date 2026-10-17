/**
 * TASK-1069 P-1 — reasoning defaults to Off, and the default is WRITTEN, not implied.
 *
 * The editor shows an agent with no reasoning posture as "Off". Every gateway call path fills an
 * absent posture from the platform default (`text.reasoning.defaultEffort`, off by default), but a
 * harness `core.agent` call forwards the agent's own block and nothing else — absent there means the
 * engine decides, and a thinking model thinks. So a text agent the wizard creates or saves carries
 * the explicit `{ enabled: false }` the screen showed, unless the admin chose otherwise.
 */
import { describe, expect, it } from 'vitest';
import { instructionToBinding } from '@/features/agents/components/instruction-binding-form';
import { buildCreateRequest, buildEditPatch } from '../agent-wizard';

const BASE = {
  task: 'TEXT_GENERATION' as const,
  name: 'Clinic summarizer',
  slug: 'clinic-summarizer',
  slugTouched: true,
  description: '',
  modelId: 'm-1',
  fallbackModelIds: [],
  binding: instructionToBinding(null, null, null),
  initialPrompt: '',
  hotwords: '',
  labels: '',
  parameters: {},
  inputSchema: null,
  outputSchema: null,
  documentTemplateSlug: null,
  tags: [],
};

describe('buildCreateRequest — reasoning defaults to Off', () => {
  it('a new text agent with no choice is created with reasoning explicitly off', () => {
    expect(buildCreateRequest(BASE).parameters).toEqual({ generation: { reasoning: { enabled: false } } });
  });

  it('keeps the other generation knobs beside it', () => {
    expect(buildCreateRequest({ ...BASE, parameters: { generation: { maxTokens: 800 }, dna: { enabled: true } } }).parameters).toEqual({
      generation: { maxTokens: 800, reasoning: { enabled: false } },
      dna: { enabled: true },
    });
  });

  it("never overrides the admin's choice", () => {
    const parameters = { generation: { reasoning: { enabled: true, effort: 'high' } } };
    expect(buildCreateRequest({ ...BASE, parameters }).parameters).toEqual(parameters);
  });

  it('adds nothing to a non-text agent', () => {
    expect(buildCreateRequest({ ...BASE, task: 'SPEECH_TO_TEXT' as never }).parameters).toBeUndefined();
  });
});

describe('buildEditPatch — saving a draft stores what the screen showed', () => {
  it('a text draft with no posture is saved with reasoning off', () => {
    expect(buildEditPatch({ ...BASE, parameters: { generation: { temperature: 0.2 } } }).parameters).toEqual({
      generation: { temperature: 0.2, reasoning: { enabled: false } },
    });
  });

  it("an existing choice is left exactly as it is", () => {
    const parameters = { generation: { reasoning: { enabled: true, effort: 'low' } } };
    expect(buildEditPatch({ ...BASE, parameters }).parameters).toEqual(parameters);
  });
});
