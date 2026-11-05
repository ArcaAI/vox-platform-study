/**
 * TASK-1157 AC-1 / AC-3 — composable fragments are reachable from the simple editor, and choosing
 * another source is never a one-way door.
 */
import { useState } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { InstructionBindingForm, fragmentsReplacedBy, instructionToBinding, type InstructionBindingValue } from '../instruction-binding-form';

const STORED = {
  fragments: [
    { key: 'base', systemPrompt: 'Write a consultation note.' },
    { key: 'revisit', systemPrompt: 'Focus on what changed.', when: "has(context.visit_type) && context.visit_type == 'revisit'" },
  ],
};

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [] }))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Host({ initial }: { initial: InstructionBindingValue }) {
  const [value, setValue] = useState(initial);
  return <InstructionBindingForm simple hideContextSchema value={value} onChange={setValue} />;
}

const FRAGMENTS = /Composable fragments/;

describe('TASK-1157 fragments in the simple editor', () => {
  it('AC-1 offers fragments to a new agent behind Advanced options', () => {
    renderWithProviders(<Host initial={instructionToBinding(null, null, null)} />);
    expect(screen.queryByLabelText(FRAGMENTS)).toBeNull();

    const advanced = screen.getByRole('button', { name: 'Advanced options' });
    expect(advanced.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(advanced);
    expect(advanced.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByLabelText(FRAGMENTS));
    expect(screen.getByRole('button', { name: 'Add fragment' })).toBeTruthy();
  });

  it('AC-3 keeps the fragments option after another source is chosen, and returning restores the rows', () => {
    renderWithProviders(<Host initial={instructionToBinding(STORED, null, null)} />);
    expect(screen.getAllByLabelText(/^Key/)).toHaveLength(2);

    fireEvent.click(screen.getByLabelText('Inline system prompt'));
    expect(screen.queryByRole('button', { name: 'Add fragment' })).toBeNull();

    fireEvent.click(screen.getByLabelText(FRAGMENTS));
    expect(screen.getAllByLabelText(/^Key/)).toHaveLength(2);
  });
});

describe('TASK-1157 fragmentsReplacedBy', () => {
  const stored = instructionToBinding(STORED, null, null);

  it('AC-4 counts the stored fragments a save would replace', () => {
    expect(fragmentsReplacedBy(stored, { ...stored, mode: 'inline', systemPrompt: 'x' })).toBe(2);
  });

  it('is zero while the agent stays on fragments, or never had any', () => {
    expect(fragmentsReplacedBy(stored, stored)).toBe(0);
    const inline = instructionToBinding({ systemPrompt: 'x' }, null, null);
    expect(fragmentsReplacedBy(inline, { ...inline, mode: 'template' })).toBe(0);
  });
});
