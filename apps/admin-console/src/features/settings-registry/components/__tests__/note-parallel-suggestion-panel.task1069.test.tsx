/**
 * TASK-1069 P-11 — the "Suggested" panel beside the platform's note-parallelism settings: the
 * recommended value, the value in force, each node's arithmetic, and an Apply that hands the
 * suggested value to the drawer's If-Match save.
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { NoteParallelSuggestion } from '../../api/types';
import { NoteParallelSuggestionPanel } from '../note-parallel-suggestion-panel';
import { isNoteParallelKey, suggestedValueFor } from '../note-parallel-suggestion';

const SUGGESTION: NoteParallelSuggestion = {
  current: { enabled: false, maxGroups: 3, maxConcurrentNotes: 0 },
  recommended: { enabled: true, maxGroups: 3, maxConcurrentNotes: 1 },
  nodes: [
    {
      slug: 'gemma-4-e2b-it-qat',
      gpu: 1,
      slots: 8,
      liveLaneSlots: 2,
      userLaneSlots: 6,
      kvPoolTokens: 65536,
      kvUnified: true,
      finalizeKvBudgetTokens: 32768,
      gain: { value: 1.8, source: 'heuristic' },
      enabled: true,
      maxGroups: 3,
      maxConcurrentNotes: 1,
      arithmetic: ['KV pool 65,536 tokens …', 'maxConcurrentNotes = min(floor(32,768 ÷ 25,908) = 1, floor(6 ÷ 3) = 2) = 1.'],
    },
  ],
};

const read = vi.hoisted(() => ({ value: { isPending: false, isError: false, data: undefined as unknown, error: null as unknown } }));
vi.mock('../../api/hooks', () => ({ useNoteParallelSuggestion: vi.fn(() => read.value) }));

afterEach(cleanup);

describe('note-parallel suggestion', () => {
  it('knows which keys it speaks to', () => {
    expect(isNoteParallelKey('notePlan.parallel.maxConcurrentNotes')).toBe(true);
    expect(isNoteParallelKey('consultation.autoClose')).toBe(false);
    expect(suggestedValueFor('notePlan.parallel.enabled', SUGGESTION)).toBe(true);
    expect(suggestedValueFor('notePlan.parallel.maxGroups', { ...SUGGESTION, recommended: null })).toBeNull();
  });

  it('shows the suggestion, the value in force and the arithmetic, and applies the suggested value', async () => {
    read.value = { isPending: false, isError: false, data: SUGGESTION, error: null };
    const onApply = vi.fn();
    const { container } = renderWithProviders(<NoteParallelSuggestionPanel settingKey="notePlan.parallel.maxConcurrentNotes" onApply={onApply} />);

    expect(screen.getByText(/Suggested:/).textContent).toContain('1');
    expect(screen.getByText(/current 0/)).toBeTruthy();
    expect(screen.getByText(/floor\(32,768 ÷ 25,908\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /apply suggestion/i }));
    expect(onApply).toHaveBeenCalledWith(1);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('withholds Apply when the suggestion is already in force', () => {
    read.value = { isPending: false, isError: false, data: SUGGESTION, error: null };
    renderWithProviders(<NoteParallelSuggestionPanel settingKey="notePlan.parallel.maxGroups" onApply={vi.fn()} />);
    expect((screen.getByRole('button', { name: /apply suggestion/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/already the value in force/i)).toBeTruthy();
  });

  it('says so when there is nothing to suggest from', () => {
    read.value = { isPending: false, isError: false, data: { ...SUGGESTION, recommended: null, nodes: [] }, error: null };
    renderWithProviders(<NoteParallelSuggestionPanel settingKey="notePlan.parallel.enabled" onApply={vi.fn()} />);
    expect(screen.getByText(/no LM Studio model is served/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /apply suggestion/i })).toBeNull();
  });
});
