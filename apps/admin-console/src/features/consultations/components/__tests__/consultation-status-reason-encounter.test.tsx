/**
 * `processingReason` is written when the latest encounter's note is persisted, so its count
 * (`NOTE_COVERAGE_GAPS:n`) is that encounter's, not the visit's. On a multi-encounter consultation the
 * chip says which encounter the count belongs to.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ConsultationStatusBadge, processingReasonMeta } from '../consultation-status-badge';

afterEach(cleanup);

describe('processingReasonMeta with an encounter', () => {
  it('labels a counted reason with the encounter it belongs to on a later encounter', () => {
    expect(processingReasonMeta('NOTE_COVERAGE_GAPS:3', 3)?.label).toBe('Note coverage gaps (3, encounter 3)');
  });

  it('keeps the plain label on a single-encounter consultation or without an encounter', () => {
    expect(processingReasonMeta('NOTE_COVERAGE_GAPS:3', 1)?.label).toBe('Note coverage gaps (3)');
    expect(processingReasonMeta('NOTE_COVERAGE_GAPS:3')?.label).toBe('Note coverage gaps (3)');
  });

  it('does not qualify a reason that carries no count', () => {
    expect(processingReasonMeta('GUARDRAIL_HOLD', 2)?.label).toBe('Guardrail hold');
  });
});

describe('ConsultationStatusBadge encounterSeq', () => {
  it('shows the encounter-scoped count in the grid cell', () => {
    render(<ConsultationStatusBadge compact status="STOPPED" processing="AWAITING_REVIEW" processingReason="NOTE_COVERAGE_GAPS:3" encounterSeq={3} />);
    expect(screen.getByTestId('status-secondary').textContent).toContain('Note coverage gaps (3, encounter 3)');
  });
});
