/**
 * TASK-1050 W3b — the case note keeps its inline guardrail BADGE in its header. Signing with
 * warnings / a hold moved to `SignAction` (sign-action.test.tsx) and the guardrail slot to the
 * "Needs attention" column (needs-attention-column.test.tsx) in TASK-1109 (board 50.1).
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CaseNoteColumn } from '../case-note-column';
import type { SummaryResult } from '../../../api';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

afterEach(cleanup);

const DRAFT: SummaryResult = { id: 'note-1', consultationId: 'c-1', type: 'summary', content: 'S: stable.', version: 2 };

describe('CaseNoteColumn — guardrail', () => {
  it('renders the guardrail badge in the note header', () => {
    render(
      <CaseNoteColumn
        hasConsultation
        isRecording={false}
        live={null}
        draft={DRAFT}
        draftLoading={false}
        progress={null}
        assurance={null}
        onGenerate={null}
        generatePending={false}
        approved={false}
        guardrailBadge={<span>badge-content</span>}
      />,
    );
    expect(within(screen.getByRole('region', { name: 'Case note' })).getByText('badge-content')).toBeDefined();
  });
});
