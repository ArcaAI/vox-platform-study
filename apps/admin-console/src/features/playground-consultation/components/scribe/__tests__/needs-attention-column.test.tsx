/**
 * TASK-1109 board 50.1 — the 4th "Needs attention" column: guardrail, correction proposals,
 * clinical suggestions and cited evidence, moved out of the case-note column. Behaviour carried
 * over from `case-note-w2-surfaces` / `case-note-column` (corrections write through the
 * clinician's own edit buffer; evidence only for a persisted draft).
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import { NeedsAttentionColumn } from '../needs-attention-column';
import type { UseNoteEditorResult } from '../../../hooks/use-note-editor';
import type { ClinicalSuggestion, CorrectionsEnvelope } from '../../../api/live-assist';
import { sha256Hex } from '../../../lib/text-digest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

const NOTE = 'Patient started metfromin 500mg.';

function editor(overrides: Partial<UseNoteEditorResult> = {}): UseNoteEditorResult {
  return {
    value: NOTE,
    isEditing: true,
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

async function corrections(): Promise<CorrectionsEnvelope> {
  return {
    applied: false,
    appliedCount: 0,
    textSha256: await sha256Hex(NOTE),
    proposals: [
      {
        proposalId: 'p1',
        start: 16,
        end: 25,
        original: 'metfromin',
        proposed: 'metformin',
        category: 'drugName',
        confidence: 0.93,
        rationale: 'misspelling of metformin',
        detectedBy: 'nlp.ner',
        proposedBy: 'lmstudio:hope-scribe',
        status: 'PROPOSED',
      },
    ],
  };
}

const SUGGESTIONS: ClinicalSuggestion[] = [{ suggestionId: 's1', text: 'Ask about ankle swelling.', category: 'history', status: 'PROPOSED' }];
const SEGMENTS = [{ id: 'seg-1', idx: 0, t0Ms: 0, t1Ms: 3000, speaker: 'patient', charStart: 0, charEnd: 27 }];

function props(overrides: Partial<React.ComponentProps<typeof NeedsAttentionColumn>> = {}): React.ComponentProps<typeof NeedsAttentionColumn> {
  return { hasConsultation: true, noteText: NOTE, hasNote: true, approved: false, ...overrides };
}

describe('NeedsAttentionColumn', () => {
  it('is a named region with an empty state before a consultation is picked', () => {
    render(<NeedsAttentionColumn {...props({ hasConsultation: false })} />);
    const region = screen.getByRole('region', { name: 'Needs attention' });
    expect(within(region).getByText(/select a consultation/i)).toBeTruthy();
  });

  it('renders the guardrail slot', () => {
    render(<NeedsAttentionColumn {...props({ guardrailSlot: <div>slot-content</div> })} />);
    expect(within(screen.getByRole('region', { name: 'Needs attention' })).getByText('slot-content')).toBeTruthy();
  });

  it('an accepted correction goes through the clinician edit buffer', async () => {
    const change = vi.fn();
    render(<NeedsAttentionColumn {...props({ editor: editor({ change }), correctionProposals: await corrections() })} />);
    fireEvent.click(screen.getByRole('button', { name: /accept correction: metfromin/i }));
    await waitFor(() => expect(change).toHaveBeenCalledWith('Patient started metformin 500mg.'));
  });

  it('offers corrections read-only, with a stated reason, when not editing', async () => {
    render(<NeedsAttentionColumn {...props({ editor: editor({ isEditing: false }), correctionProposals: await corrections() })} />);
    expect((screen.getByRole('button', { name: /accept correction: metfromin/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Choose "Edit note" to accept or reject a correction.')).toBeTruthy();
  });

  it('blocks corrections on a signed note', async () => {
    render(<NeedsAttentionColumn {...props({ approved: true, editor: editor({ isEditing: false }), correctionProposals: await corrections() })} />);
    expect(screen.getByText('This note is signed — corrections can no longer be applied.')).toBeTruthy();
  });

  it('shows suggestions', () => {
    render(<NeedsAttentionColumn {...props({ suggestions: SUGGESTIONS })} />);
    expect(screen.getByText('Ask about ankle swelling.')).toBeTruthy();
  });

  it('shows cited evidence for a persisted draft and reports the clicked citation', () => {
    const onSelectCitation = vi.fn();
    render(<NeedsAttentionColumn {...props({ citedSegments: SEGMENTS, transcriptText: 'Patient reports chest pain. More.', onSelectCitation })} />);
    fireEvent.click(screen.getByText('Patient reports chest pain.'));
    expect(onSelectCitation).toHaveBeenCalledWith(SEGMENTS[0]);
  });

  it('shows no evidence panel before a persisted draft exists', () => {
    render(<NeedsAttentionColumn {...props({ hasNote: false, citedSegments: SEGMENTS, transcriptText: 'Patient reports chest pain. More.' })} />);
    expect(screen.queryByLabelText(/cited transcript evidence/i)).toBeNull();
  });

  it('0 axe violations with every surface present', async () => {
    const { container } = render(
      <NeedsAttentionColumn
        {...props({ editor: editor(), correctionProposals: await corrections(), suggestions: SUGGESTIONS, citedSegments: SEGMENTS, transcriptText: 'Patient reports chest pain. More.' })}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
