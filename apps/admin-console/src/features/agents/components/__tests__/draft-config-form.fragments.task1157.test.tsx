/**
 * TASK-1157 AC-4 — saving a draft that would replace stored fragments asks first. The form's
 * two hosts (the lineage drawer and the Studio) both go through this one confirmation.
 */
import { useState } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { Agent } from '../../api';
import { DraftConfigForm, draftFromAgent } from '../draft-config-form';
import type { DraftForm } from '../../lib/draft-patch';

const AGENT = {
  id: 'a-1',
  slug: 'clinic-summarizer',
  name: 'Clinic summarizer',
  description: null,
  task: 'TEXT_GENERATION',
  modelId: 'm-1',
  fallbacks: [],
  parameters: {},
  inputSchema: null,
  outputSchema: null,
  tags: [],
  contextSchemaId: null,
  contextSchemaVersionNumber: null,
  instruction: { fragments: [{ key: 'base', systemPrompt: 'Write a note.' }, { key: 'extra', systemPrompt: 'Add a title.', when: 'has(context.x)' }] },
} as unknown as Agent;

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json([]))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Host({ onSubmit, initial }: { onSubmit: () => void; initial: DraftForm }) {
  const [draft, setDraft] = useState(initial);
  return (
    <DraftConfigForm
      agent={AGENT}
      draft={draft}
      onChange={setDraft}
      onSchemaValidityChange={() => undefined}
      elevated={false}
      saveBlockedReason={null}
      saving={false}
      onSubmit={onSubmit}
      onCancel={() => undefined}
    />
  );
}

const stored = draftFromAgent(AGENT);
const replacing: DraftForm = { ...stored, binding: { ...stored.binding, mode: 'inline', systemPrompt: 'One prompt.' } };

describe('TASK-1157 AC-4 replacing fragments', () => {
  it('saves straight away while the draft keeps its fragments', () => {
    const onSubmit = vi.fn();
    renderWithProviders(<Host onSubmit={onSubmit} initial={stored} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('asks before replacing them, and Cancel saves nothing', async () => {
    const onSubmit = vi.fn();
    renderWithProviders(<Host onSubmit={onSubmit} initial={replacing} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    expect(await screen.findByRole('alertdialog', { name: 'Replace 2 fragments?' })).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: false }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('saves once the replacement is confirmed', async () => {
    const onSubmit = vi.fn();
    renderWithProviders(<Host onSubmit={onSubmit} initial={replacing} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Replace fragments' }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });
});
