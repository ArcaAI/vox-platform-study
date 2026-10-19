/**
 * TASK-1079 C2 (OD-5) — a consultations-list row opens a summary DetailDrawer whose primary action,
 * "Open session", goes to the full session page `/consultations/[id]`.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ConsultationDetailPanel } from '../consultation-detail-panel';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const DETAIL = {
  id: 'c_9f2ka7aa11',
  patientId: 'pt_44s1x9',
  doctorId: 'usr-vasquez',
  doctor: { id: 'usr-vasquez', username: 'dr.vasquez' },
  appointmentDate: '2026-07-04',
  status: 'STOPPED',
  processing: 'IDLE',
  createdAt: '2026-07-04T14:02:00.000Z',
  updatedAt: '2026-07-04T15:00:00.000Z',
};

function stub() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if (path === '/api/hope/admin/consultations/c_9f2ka7aa11') return Response.json(DETAIL);
      return Response.json({});
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ConsultationDetailPanel — summary drawer', () => {
  it('pins an "Open session" primary action that links to the full session page', async () => {
    stub();
    renderWithProviders(<ConsultationDetailPanel consultationId="c_9f2ka7aa11" onOpenChange={() => {}} />);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('dr.vasquez');
    const open = within(dialog).getByRole('link', { name: 'Open session' });
    expect(open.getAttribute('href')).toBe('/consultations/c_9f2ka7aa11');
    expect(open.getAttribute('data-variant')).toBe('default');
    // One way into the session: the old header "Open activity" link is gone.
    expect(within(dialog).queryByRole('link', { name: /open activity/i })).toBeNull();
    expect(await axe(dialog)).toHaveNoViolations();
  });
});
