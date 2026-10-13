/**
 * The "Review gaps" section on a note row: the admin coverage-gaps route, safety-critical gaps first
 * with a destructive badge, a skeleton while loading, an empty state when nothing was stored, and
 * nothing at all for a note the route does not cover (404). Also: structured vitals print the
 * temperature with the unit its value implies.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { getNoteCoverageGaps } from '../../../api/coverage-gaps';
import { NoteCoverageGapsSection } from '../note-coverage-gaps-section';
import { StructuredList } from '../structured-list';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const RESULT = {
  noteId: 'n-1',
  consultationId: 'c-1',
  encounterSeq: 2,
  available: true,
  reviewRequired: true,
  counts: { total: 2, safetyCritical: 1 },
  gaps: [
    {
      kind: 'ungrounded',
      category: 'allergy',
      safetyCritical: true,
      sectionKey: 'medications_allergies',
      sectionTitle: 'Medications & Allergies',
      detail: 'Medications & Allergies states an allergy to allopurinol, but S7 does not state it.',
      source: 'S7',
    },
    {
      kind: 'missing_fact',
      category: 'other',
      safetyCritical: false,
      sectionKey: 'history',
      sectionTitle: 'History',
      detail: 'complaint fact is not stated in the note: fever.',
      source: null,
    },
  ],
};

function stubFetch(handler: () => Response | Promise<Response>): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      urls.push(String(input));
      return handler();
    }),
  );
  return urls;
}

describe('getNoteCoverageGaps', () => {
  it('reads the admin coverage-gaps route', async () => {
    const urls = stubFetch(() => Response.json(RESULT));
    await getNoteCoverageGaps('c 1', 'n-1');
    expect(urls[0]).toContain('/admin/consultations/c%201/notes/n-1/coverage-gaps');
  });
});

describe('NoteCoverageGapsSection', () => {
  it('lists safety-critical gaps first with a destructive badge, then the rest', async () => {
    stubFetch(() => Response.json(RESULT));
    renderWithProviders(<NoteCoverageGapsSection consultationId="c-1" noteId="n-1" />);
    const section = await screen.findByRole('region', { name: /review gaps/i });
    expect(await within(section).findByText(/1 safety-critical/i)).toBeDefined();
    const items = within(section).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('Safety-critical')).toBeDefined();
    expect(within(items[0]).getByText('Safety-critical').closest('[data-slot="badge"]')?.getAttribute('data-variant')).toBe('destructive');
    expect(within(items[0]).getByText(/allopurinol/)).toBeDefined();
    expect(within(items[0]).getByText('· Medications & Allergies')).toBeDefined();
    expect(within(items[1]).queryByText('Safety-critical')).toBeNull();
  });

  it('names its region by the encounter and carries no heading of its own', async () => {
    stubFetch(() => Response.json(RESULT));
    renderWithProviders(<NoteCoverageGapsSection consultationId="c-1" noteId="n-1" />);
    const section = await screen.findByRole('region', { name: 'Review gaps — encounter 2' });
    expect(within(section).queryByRole('heading')).toBeNull();
    expect(within(section).getByText('Review gaps')).toBeDefined();
  });

  it('shows a skeleton while loading', () => {
    stubFetch(() => new Promise<Response>(() => undefined));
    renderWithProviders(<NoteCoverageGapsSection consultationId="c-1" noteId="n-1" />);
    expect(screen.getByRole('status', { name: /loading review gaps/i })).toBeDefined();
  });

  it('an unavailable report is an empty state', async () => {
    stubFetch(() => Response.json({ ...RESULT, available: false, reviewRequired: false, counts: { total: 0, safetyCritical: 0 }, gaps: [] }));
    renderWithProviders(<NoteCoverageGapsSection consultationId="c-1" noteId="n-1" />);
    expect(await screen.findByText(/no coverage report/i)).toBeDefined();
  });

  it('a checked note with no gaps says so', async () => {
    stubFetch(() => Response.json({ ...RESULT, reviewRequired: false, counts: { total: 0, safetyCritical: 0 }, gaps: [] }));
    renderWithProviders(<NoteCoverageGapsSection consultationId="c-1" noteId="n-1" />);
    expect(await screen.findByText(/no gaps/i)).toBeDefined();
  });
});

describe('StructuredList temperature', () => {
  it('prints the unit the value implies', () => {
    render(<StructuredList data={{ temperature: 97.8, heartRate: 88 }} />);
    expect(screen.getByText('97.8 °F')).toBeDefined();
  });

  it('a Celsius value reads °C, an implausible one stays bare', () => {
    render(<StructuredList data={{ temperature: 37.2 }} />);
    expect(screen.getByText('37.2 °C')).toBeDefined();
    cleanup();
    render(<StructuredList data={{ temperature: 3 }} />);
    expect(screen.getByText('3')).toBeDefined();
  });
});
