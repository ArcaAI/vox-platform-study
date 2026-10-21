/** TASK-1087 — the wizard sends the ordered chain with per-entry `enabled`, and reads it back. */
import { describe, expect, it } from 'vitest';
import { instructionToBinding } from '@/features/agents/components/instruction-binding-form';
import { buildCreateRequest, buildEditPatch } from '../agent-wizard';

const CHAIN = [
  { modelId: 'm-2', enabled: false },
  { modelId: 'm-3', enabled: true },
];
const BASE = {
  task: 'TEXT_GENERATION' as const,
  name: 'Clinic summarizer',
  slug: 'clinic-summarizer',
  slugTouched: true,
  description: '',
  modelId: 'm-1',
  fallbacks: CHAIN,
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

describe('wizard requests carry `fallbacks`', () => {
  it('create sends fallbacks with enabled, not fallbackModelIds', () => {
    const request = buildCreateRequest(BASE);
    expect(request.fallbacks).toEqual(CHAIN);
    expect('fallbackModelIds' in request).toBe(false);
  });

  it('edit patch sends fallbacks with enabled', () => {
    const patch = buildEditPatch(BASE);
    expect(patch.fallbacks).toEqual(CHAIN);
    expect('fallbackModelIds' in patch).toBe(false);
  });
});
