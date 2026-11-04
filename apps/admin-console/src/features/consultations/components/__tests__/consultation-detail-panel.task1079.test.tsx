/**
 * TASK-1149 OD-4 — Session info, opened from the consultation page: the summary, usage and prompt
 * inspector, with no link back to the page it opened from and no developer wording.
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
  it('shows Overview, Usage and Prompt inspector, with no way back to the page it opened from', async () => {
    stub();
    renderWithProviders(<ConsultationDetailPanel consultationId="c_9f2ka7aa11" onOpenChange={() => {}} />);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('dr.vasquez');
    expect(within(dialog).getByRole('heading', { name: 'Session info' })).toBeTruthy();
    expect(within(dialog).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Overview', 'Usage', 'Prompt inspector']);
    expect(within(dialog).queryByRole('link', { name: 'Open session' })).toBeNull();
    expect(dialog.textContent).not.toMatch(/GET \/admin|plain DOCTOR/);
    expect(await axe(dialog)).toHaveNoViolations();
  });
});
