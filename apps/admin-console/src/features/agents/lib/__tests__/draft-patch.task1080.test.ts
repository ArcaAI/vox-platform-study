/** TASK-1080 C1 #13 #16 #17 #19 — what the draft editor sends, and when it refuses to send. */
import { describe, expect, it } from 'vitest';
import { buildDraftPatch, draftSaveBlockedReason, isDraftDirty, type DraftForm } from '../draft-patch';

function form(overrides: Partial<DraftForm> = {}): DraftForm {
  return {
    name: 'Scribe',
    description: '',
    parameters: {},
    inputSchema: null,
    outputSchema: { type: 'object' },
    modelId: 'm-1',
    fallbacks: [],
    tags: [],
    documentTemplateSlug: null,
    binding: {
      mode: 'inline',
      promptTemplateId: null,
      promptVersionNumber: null,
      variables: {},
      systemPrompt: 'You are a scribe.',
      fragments: [],
      contextSchemaId: null,
      contextSchemaVersionNumber: null,
    },
    initialPrompt: '',
    hotwords: '',
    labels: '',
    ...overrides,
  };
}

describe('isDraftDirty', () => {
  it('is false for the untouched form and true after any edit', () => {
    const base = form();
    expect(isDraftDirty(base, form())).toBe(false);
    expect(isDraftDirty(base, form({ name: 'Scribe 2' }))).toBe(true);
    expect(isDraftDirty(null, form())).toBe(false);
  });
});

describe('buildDraftPatch', () => {
  it('sends an explicit null when a platform admin clears the output schema (#16)', () => {
    const patch = buildDraftPatch('TEXT_GENERATION', form(), form({ outputSchema: null }), true);
    expect(patch).toHaveProperty('outputSchema', null);
    expect(patch).not.toHaveProperty('inputSchema');
  });

  it('never sends the I/O contract for a tenant admin', () => {
    const patch = buildDraftPatch('TEXT_GENERATION', form(), form({ outputSchema: null }), false);
    expect(patch).not.toHaveProperty('outputSchema');
  });

  it('sends an explicit empty instruction when NER labels are cleared (#19)', () => {
    expect(buildDraftPatch('NAMED_ENTITY_RECOGNITION', form({ labels: 'drug' }), form({ labels: '' }), false).instruction).toEqual({});
    expect(buildDraftPatch('NAMED_ENTITY_RECOGNITION', form({ labels: '' }), form({ labels: '' }), false)).not.toHaveProperty('instruction');
    expect(buildDraftPatch('NAMED_ENTITY_RECOGNITION', form(), form({ labels: 'drug, dose' }), false).instruction).toEqual({ labels: ['drug', 'dose'] });
  });
});

describe('draftSaveBlockedReason', () => {
  it('blocks a text agent with no prompt (#19)', () => {
    expect(draftSaveBlockedReason('TEXT_GENERATION', form({ binding: { ...form().binding, systemPrompt: '   ' } }), { inputSchema: true, outputSchema: true })).toMatch(/prompt/i);
    expect(draftSaveBlockedReason('TEXT_GENERATION', form({ binding: { ...form().binding, mode: 'template', promptTemplateId: null } }), { inputSchema: true, outputSchema: true })).toMatch(/prompt/i);
  });

  it('blocks while a schema field holds invalid JSON (#17)', () => {
    expect(draftSaveBlockedReason('TEXT_GENERATION', form(), { inputSchema: true, outputSchema: false })).toMatch(/output schema/i);
  });

  it('allows a complete form', () => {
    expect(draftSaveBlockedReason('TEXT_GENERATION', form(), { inputSchema: true, outputSchema: true })).toBeNull();
    expect(draftSaveBlockedReason('SPEECH_TO_TEXT', form(), { inputSchema: true, outputSchema: true })).toBeNull();
  });
});

describe('buildDraftPatch — fallbacks (TASK-1087)', () => {
  it('sends the ordered chain with enabled flags as `fallbacks`, never the deprecated fallbackModelIds', () => {
    const chain = [
      { modelId: 'm-2', enabled: false },
      { modelId: 'm-3', enabled: true },
    ];
    const patch = buildDraftPatch('TEXT_GENERATION', form(), form({ fallbacks: chain }), false);
    expect(patch.fallbacks).toEqual(chain);
    expect('fallbackModelIds' in patch).toBe(false);
  });
});
