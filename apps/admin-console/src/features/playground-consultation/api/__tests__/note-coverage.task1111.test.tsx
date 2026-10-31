/**
 * TASK-1111 — the scribe reads the coverage of the note on screen from the BUSINESS plane
 * (`GET consultations/:id/notes/:noteId/coverage-gaps`), keyed on the note's version so a
 * regenerate or a late-final re-finalisation (`unchecked` → `complete`) refetches it (AC-5).
 * A 404 is "no coverage", never an error on the column (AC-7).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getNoteCoverage, useNoteCoverage, type NoteCoverage } from '../note-coverage';

const COVERAGE: NoteCoverage = {
  noteId: 'note-1',
  consultationId: 'c-1',
  encounterSeq: 1,
  available: true,
  status: 'unchecked',
  reviewRequired: false,
  counts: { total: 1, safetyCritical: 0 },
  gaps: [
    {
      kind: 'ledger_unavailable',
      category: 'other',
      safetyCritical: false,
      sectionKey: null,
      sectionTitle: null,
      detail: 'Encounter 1 carried verbatim.',
      source: null,
    },
  ],
};

function installFetch(response: () => Response): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      urls.push(String(input));
      return response();
    }),
  );
  return urls;
}

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return Wrapper;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('getNoteCoverage (TASK-1111)', () => {
  it('reads the business coverage-gaps route for the note', async () => {
    const urls = installFetch(() => Response.json(COVERAGE));
    await expect(getNoteCoverage('c-1', 'note-1')).resolves.toEqual(COVERAGE);
    expect(urls).toEqual(['/api/hope/consultations/c-1/notes/note-1/coverage-gaps']);
  });

  it('answers null on a 404 (AC-7)', async () => {
    installFetch(() => Response.json({ message: 'Not found' }, { status: 404 }));
    await expect(getNoteCoverage('c-1', 'note-1')).resolves.toBeNull();
  });
});

describe('useNoteCoverage (TASK-1111)', () => {
  it('does not fetch without a note', async () => {
    const urls = installFetch(() => Response.json(COVERAGE));
    const { result } = renderHook(() => useNoteCoverage('c-1', null, undefined), { wrapper: wrapper() });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.data).toBeUndefined();
    expect(urls).toEqual([]);
  });

  it('refetches when the note version changes (AC-5)', async () => {
    const urls = installFetch(() => Response.json(COVERAGE));
    const { result, rerender } = renderHook(({ version }) => useNoteCoverage('c-1', 'note-1', version), {
      wrapper: wrapper(),
      initialProps: { version: 1 },
    });
    await waitFor(() => expect(result.current.data).toEqual(COVERAGE));
    rerender({ version: 2 });
    await waitFor(() => expect(urls).toHaveLength(2));
  });
});
