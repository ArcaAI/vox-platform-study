/**
 * TASK-1124 AC-7, AC-9 — a flag shows beside the note line that cites it, in words and an icon, and
 * the note is not changed. The autofill count is beside the button and the inserted text is
 * byte-identical with flags or without. Note strings are synthetic (TASK-1118 scripts).
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import type React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CaseNoteColumn } from '../case-note-column';
import { composeAutofill, formatSoapSections } from '../../../lib/soap-autofill';
import type { UseNoteEditorResult } from '../../../hooks/use-note-editor';
import type { LiveSummarySnapshot, NoteCriticalTermFlags, SummaryResult } from '../../../api';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

const NOTE = '## Plan\nWeight now about 366kg [S12 E1].\nNo drug change.\nReview of left knee [S14 E1].';
const DRAFT: SummaryResult = { id: 'n1', consultationId: 'c1', type: 'summary', content: NOTE, version: 1 };
const FLAGS: NoteCriticalTermFlags = {
  noteId: 'n1',
  consultationId: 'c1',
  available: true,
  counts: { flaggedLines: 2, flags: 2, transcriptFlags: 3 },
  lines: [
    {
      lineIndex: 1,
      line: 'Weight now about 366kg [S12 E1].',
      flags: [{ source: 'transcript', kind: 'quantity_out_of_band', reason: 'weight_kg', text: '366kg', label: 'S12' }],
    },
    {
      lineIndex: 3,
      line: 'Review of left knee [S14 E1].',
      flags: [{ source: 'laterality', kind: 'laterality_conflict', reason: 'cited_segments_say_right', text: 'left knee', label: 'S14' }],
    },
  ],
};
const LIVE: LiveSummarySnapshot = {
  consultationId: 'c1',
  runningSummary: 'running',
  sections: [{ title: 'Plan', content: 'Review in one week.' }],
  entities: [],
  updatedAt: '2026-11-02T10:00:00.000Z',
};

function editor(overrides: Partial<UseNoteEditorResult> = {}): UseNoteEditorResult {
  return {
    value: NOTE,
    isEditing: false,
    isDirty: false,
    saving: false,
    supersededBy: null,
    conflict: null,
    error: null,
    beginEdit: vi.fn(),
    change: vi.fn(),
    cancel: vi.fn(),
    save: vi.fn(),
    acceptIncoming: vi.fn(),
    keepMine: vi.fn(),
    overwriteConflict: vi.fn(),
    dismissError: vi.fn(),
    ...overrides,
  };
}

function props(overrides: Partial<React.ComponentProps<typeof CaseNoteColumn>> = {}): React.ComponentProps<typeof CaseNoteColumn> {
  return {
    hasConsultation: true,
    isRecording: false,
    live: null,
    draft: DRAFT,
    draftLoading: false,
    progress: null,
    assurance: null,
    onGenerate: vi.fn(),
    generatePending: false,
    approved: false,
    ...overrides,
  };
}

const article = () => screen.getByRole('article', { name: 'Personalized draft note' });
/** The note's own text: what a flag marker adds is not part of it. */
const noteText = (root: HTMLElement) => {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-slot="note-line-flags"]').forEach((node) => node.remove());
  return clone.textContent;
};

describe('TASK-1124 — flags on the note', () => {
  it('shows each flag right after its line, naming the words, the reason and the source', () => {
    render(<CaseNoteColumn {...props({ criticalTermFlags: FLAGS })} />);
    const markers = within(article()).getAllByRole('note');
    expect(markers).toHaveLength(2);
    expect(markers[0].textContent).toContain('366kg');
    expect(markers[0].textContent).toContain('Number outside the expected range');
    expect(markers[0].textContent).toContain('S12');
    expect(markers[1].textContent).toContain('Side differs from the cited transcript');
    expect(markers[0].previousSibling?.textContent).toContain('Weight now about 366kg [S12 E1].');
  });

  it('reads the segment in plain words and stays selectable so a clinician can copy it', () => {
    render(<CaseNoteColumn {...props({ criticalTermFlags: FLAGS })} />);
    const marker = within(article()).getAllByRole('note')[0];
    expect(marker.textContent).toContain('transcript segment S12');
    expect(marker.textContent).not.toContain('(S12)');
    expect(marker.className).not.toContain('select-none');
  });

  it('leaves the note text byte-identical, with flags on and off', () => {
    const { unmount } = render(<CaseNoteColumn {...props({ criticalTermFlags: FLAGS })} />);
    expect(noteText(article())).toBe(NOTE);
    unmount();
    render(<CaseNoteColumn {...props()} />);
    expect(article().textContent).toBe(NOTE);
  });

  it('is never colour alone: a flag carries words and a hidden icon', () => {
    render(<CaseNoteColumn {...props({ criticalTermFlags: FLAGS })} />);
    const marker = within(article()).getAllByRole('note')[0];
    expect(marker.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(marker.textContent).toContain('Check');
  });

  it('shows nothing when no flag rules are configured', () => {
    const none = { ...FLAGS, counts: { flaggedLines: 0, flags: 0, transcriptFlags: 0 }, lines: [] };
    render(<CaseNoteColumn {...props({ criticalTermFlags: none })} />);
    expect(screen.queryByRole('note')).toBeNull();
    expect(article().textContent).toBe(NOTE);
  });

  it('does not place a flag on a line the unsaved text has changed', () => {
    const edited = NOTE.replace('366kg', '66kg');
    render(<CaseNoteColumn {...props({ criticalTermFlags: FLAGS, editor: editor({ value: edited }) })} />);
    const markers = within(article()).getAllByRole('note');
    expect(markers).toHaveLength(1);
    expect(markers[0].textContent).toContain('left knee');
    expect(noteText(article())).toBe(edited);
  });

  it('lists the flagged lines above the text box while editing, where nothing can sit beside a line', () => {
    render(<CaseNoteColumn {...props({ criticalTermFlags: FLAGS, editor: editor({ isEditing: true }) })} />);
    expect((screen.getByRole('textbox', { name: 'Case note' }) as HTMLTextAreaElement).value).toBe(NOTE);
    const list = screen.getByRole('list', { name: 'Note lines to check' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list.textContent).toContain('Weight now about 366kg [S12 E1].');
    expect(list.textContent).toContain('366kg');
  });

  it('has no axe violations', async () => {
    const { container } = render(<CaseNoteColumn {...props({ criticalTermFlags: FLAGS })} />);
    expect((await axe(container)).violations).toEqual([]);
  });
});

describe('TASK-1124 — the count beside "Fill from live summary"', () => {
  const editing = (criticalTermFlags: NoteCriticalTermFlags | null, change = vi.fn()) =>
    render(<CaseNoteColumn {...props({ live: LIVE, criticalTermFlags, editor: editor({ isEditing: true, change }) })} />);

  it('names the count in words and ties it to the button', () => {
    editing(FLAGS);
    const button = screen.getByRole('button', { name: /Fill from live summary/ });
    const count = screen.getByText('3 values in the transcript may need checking');
    expect(button.getAttribute('aria-describedby')).toBe(count.id);
    expect(count.closest('[data-slot="autofill-flag-count"]')?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('uses the singular, and shows nothing at zero', () => {
    const { unmount } = editing({ ...FLAGS, counts: { ...FLAGS.counts, transcriptFlags: 1 } });
    expect(screen.queryByText('1 value in the transcript may need checking')).not.toBeNull();
    unmount();
    editing({ ...FLAGS, counts: { ...FLAGS.counts, transcriptFlags: 0 } });
    expect(screen.queryByText(/may need checking/)).toBeNull();
    expect(screen.getByRole('button', { name: /Fill from live summary/ }).getAttribute('aria-describedby')).toBeNull();
  });

  it('inserts exactly what it inserts without flags', () => {
    const expected = composeAutofill(NOTE, formatSoapSections(LIVE.sections ?? []));
    const flagged = vi.fn();
    const { unmount } = editing(FLAGS, flagged);
    fireEvent.click(screen.getByRole('button', { name: /Fill from live summary/ }));
    unmount();
    const clean = vi.fn();
    editing(null, clean);
    fireEvent.click(screen.getByRole('button', { name: /Fill from live summary/ }));
    expect(flagged).toHaveBeenCalledWith(expected);
    expect(clean).toHaveBeenCalledWith(expected);
  });
});
