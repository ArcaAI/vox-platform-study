/**
 * TASK-1094 M13 — a host agent that did not answer reads "Unknown — <host> did not report", never
 * "pinned but not loaded"; the banner does not push rows; the busy note does not push the button.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ModelsTable } from '../models-table';
import { deriveAttentionItems, formatModelStatus, formatStateWhere, isProblemModel } from '../residency-display';
import { makeCatalogue, makeDevice, makeModel, makeService, PINNED_NOT_LOADED } from './residency-test-data';

afterEach(cleanup);

const UNKNOWN_PINNED = makeModel({
  ...PINNED_NOT_LOADED,
  modelRef: 'gemma-4-e2b-it-qat',
  slug: 'gemma-4-e2b-it-qat',
  name: 'Gemma 4 E2B',
  status: 'unknown',
  actions: ['edit_policy'],
});
const SILENT_LMS = makeService({ service: 'lm-studio', label: 'Language models (LM Studio)', reachable: false, models: [UNKNOWN_PINNED] });

describe('unknown residency state', () => {
  it('formatStateWhere says the host did not report, with a neutral tone', () => {
    expect(formatStateWhere(UNKNOWN_PINNED, [makeDevice()], 'lm-studio')).toMatchObject({
      state: 'Unknown',
      tone: 'neutral',
      where: 'LM Studio did not report',
    });
  });

  it('formatModelStatus (drawer line) names the silent host', () => {
    expect(formatModelStatus(UNKNOWN_PINNED, [makeDevice()], 'lm-studio')).toBe('Unknown — LM Studio did not report');
  });

  it('an unknown pinned model is not a "pinned but not loaded" problem and raises no cold-load warning', () => {
    expect(isProblemModel(UNKNOWN_PINNED)).toBe(false);
    const items = deriveAttentionItems(makeCatalogue({ services: [SILENT_LMS] }));
    expect(items.some((item) => /pinned but not loaded/.test(item.title))).toBe(false);
    expect(items.some((item) => /cold load/.test(item.body))).toBe(false);
  });

  it('the table row reads Unknown and offers no Load', () => {
    renderWithProviders(
      <ModelsTable
        services={[SILENT_LMS]}
        devices={[makeDevice()]}
        pendingKeys={new Set()}
        onLoad={vi.fn()}
        onUnload={vi.fn()}
        onLink={vi.fn()}
        onOpenDrawer={vi.fn()}
      />,
    );
    const row = screen.getByTestId('model-name').closest('tr')!;
    expect(within(row).getByText('Unknown')).toBeTruthy();
    expect(within(row).getByText('LM Studio did not report')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: /load/i })).toBeNull();
  });
});

describe('no layout shift', () => {
  it('keeps the "did not answer" notice inside the one-line group header instead of adding a banner row', () => {
    renderWithProviders(
      <ModelsTable
        services={[SILENT_LMS]}
        devices={[makeDevice()]}
        pendingKeys={new Set()}
        onLoad={vi.fn()}
        onUnload={vi.fn()}
        onLink={vi.fn()}
        onOpenDrawer={vi.fn()}
      />,
    );
    const header = screen.getByRole('rowheader');
    const notice = within(header).getByRole('alert');
    // On the header's single flex line (shrink-0 chips), not a block that stacks under it.
    expect(notice.parentElement).toBe(header.firstElementChild);
  });

  it('shows the in-progress note under the action, so the button does not move sideways', () => {
    const loading = makeModel({ ...PINNED_NOT_LOADED, status: 'loading', actions: ['edit_policy'] });
    renderWithProviders(
      <ModelsTable
        services={[makeService({ models: [loading] })]}
        devices={[makeDevice()]}
        pendingKeys={new Set()}
        onLoad={vi.fn()}
        onUnload={vi.fn()}
        onLink={vi.fn()}
        onOpenDrawer={vi.fn()}
      />,
    );
    const note = screen.getByRole('status');
    expect(note.parentElement?.className).toMatch(/flex-col/);
  });
});
