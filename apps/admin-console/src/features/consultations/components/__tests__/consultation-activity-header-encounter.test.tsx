import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ConsultationActivityScreen } from '../activity/consultation-activity-screen';

vi.mock('@arcaai/ui/components/timeline/renderers/image-grid-renderer', () => ({ ImageGridRenderer: () => null }));

const PAGE = {
  consultationId: 'c-1',
  status: 'STOPPED',
  processing: 'AWAITING_REVIEW',
  processingReason: 'NOTE_COVERAGE_GAPS:3',
  encounters: [
    { seq: 1, visitType: 'new', externalRef: null, startedAt: '2026-10-05T09:00:00.000Z', endedAt: '2026-10-05T09:15:00.000Z', recordingStartMs: 0, recordingEndMs: 900000 },
    { seq: 2, visitType: 'revisit', externalRef: null, startedAt: '2026-10-05T12:20:00.000Z', endedAt: null, recordingStartMs: 900000, recordingEndMs: null },
  ],
  items: [],
  nextCursor: null,
  hasMore: false,
  aggregates: { aiRunCount: 0, tokensIn: 0, tokensOut: 0, costMicros: 0, costBasis: [], editedItems: 0, feedbackUp: 0, feedbackDown: 0 },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('consultation detail header status badge', () => {
  it('names the current encounter on a counted reason, like the list does', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input), 'http://test.local');
        if (url.pathname.endsWith('/activity')) return Response.json(PAGE);
        return Response.json({}, { status: 404 });
      }),
    );
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    expect(await screen.findByText(/\(3, encounter 2\)/)).toBeTruthy();
  });
});
