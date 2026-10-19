/**
 * TASK-1079 round 9 — the item detail shows each version's human-readable change note (the
 * gateway's `changeNote`, e.g. "Append 2nd encounter transcript" on the full transcript): in the
 * version list, for the viewed version, and in the Changes tab's compare picker.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ItemDetailPanel } from '../item-detail-panel';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const VERSIONS = [
  {
    versionNumber: 2,
    changeSource: 'ai',
    changedBy: 'system',
    changedByName: 'System',
    changeReason: 'stt_session_final',
    changeNote: 'Append 2nd encounter transcript',
    createdAt: '2026-10-05T10:20:00.000Z',
  },
  {
    versionNumber: 1,
    changeSource: 'ai',
    changedBy: 'system',
    changedByName: 'System',
    changeReason: 'stt_session_final',
    changeNote: 'Encounter 1 transcript',
    createdAt: '2026-10-05T10:00:00.000Z',
  },
];

function stub(versions: unknown[] = VERSIONS) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://t');
      if (url.pathname.endsWith('/versions')) return Response.json(versions);
      const one = /\/versions\/(\d+)$/.exec(url.pathname);
      if (one)
        return Response.json({
          contextItemId: 'ft-1',
          versionNumber: Number(one[1]),
          content: `body v${one[1]}`,
          changeSource: 'ai',
          changedBy: 'system',
          createdAt: '2026-10-05T10:00:00.000Z',
        });
      if (url.pathname.endsWith('/diff')) {
        return Response.json({ contextItemId: 'ft-1', from: { versionNumber: 1, content: 'body v1' }, to: { versionNumber: 2, content: 'body v2' } });
      }
      return Response.json([]);
    }),
  );
}

const panel = (tab: 'content' | 'changes' = 'content') => (
  <ItemDetailPanel
    consultationId="c-1"
    itemId="ft-1"
    version={null}
    onVersionChange={() => undefined}
    tab={tab}
    onTabChange={() => undefined}
    onClose={() => undefined}
    onSelectItem={() => undefined}
  />
);

describe('ItemDetailPanel — version change notes (TASK-1079 r9)', () => {
  it('lists each version with its change note, and names the viewed version`s note instead of the machine reason', async () => {
    stub();
    renderWithProviders(panel());

    const v2 = await screen.findByRole('button', { name: /v2 \(current\)/ });
    expect(within(v2).getByText('Append 2nd encounter transcript')).toBeTruthy();
    const v1 = screen.getByRole('button', { name: /^v1/ });
    expect(within(v1).getByText('Encounter 1 transcript')).toBeTruthy();

    expect(screen.getByTestId('viewed-version-note').textContent).toContain('Append 2nd encounter transcript');
    expect(screen.queryByText(/stt_session_final/)).toBeNull();
  });

  it('labels the compare picker options and the viewed version with their notes in the Changes tab', async () => {
    stub();
    renderWithProviders(panel('changes'));

    const option = await screen.findByRole('option', { name: 'v1 — Encounter 1 transcript' });
    expect(option).toBeTruthy();
    expect(screen.getByTestId('changes-viewed-version').textContent).toBe('v2 — Append 2nd encounter transcript');
  });

  it('keeps the plain version labels when the gateway sends no note', async () => {
    stub(VERSIONS.map(({ changeNote: _drop, ...rest }) => rest));
    renderWithProviders(panel('changes'));

    expect(await screen.findByRole('option', { name: 'v1' })).toBeTruthy();
    expect(screen.getByTestId('changes-viewed-version').textContent).toBe('v2');
  });
});
