/**
 * TASK-1124 AC-7 — the scribe reads the flags from the BUSINESS plane, keyed on the note's version.
 * A 404 is "no flags", never an error on the column.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getNoteCriticalTermFlags, useNoteCriticalTermFlags, type NoteCriticalTermFlags } from '../note-critical-term-flags';

const FLAGS: NoteCriticalTermFlags = {
  noteId: 'n/1',
  consultationId: 'c1',
  available: true,
  counts: { flaggedLines: 0, flags: 0, transcriptFlags: 0 },
  lines: [],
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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TASK-1124 — note flags read', () => {
  it('calls the business route, encoding the ids', async () => {
    const urls = installFetch(() => new Response(JSON.stringify(FLAGS), { status: 200, headers: { 'content-type': 'application/json' } }));
    await expect(getNoteCriticalTermFlags('c1', 'n/1')).resolves.toEqual(FLAGS);
    expect(urls[0]).toContain('consultations/c1/notes/n%2F1/critical-term-flags');
  });

  it('answers null on a 404', async () => {
    installFetch(() => new Response(JSON.stringify({ message: 'nope' }), { status: 404, headers: { 'content-type': 'application/json' } }));
    await expect(getNoteCriticalTermFlags('c1', 'n1')).resolves.toBeNull();
  });

  it('asks nothing until a note exists', async () => {
    const urls = installFetch(() => new Response('{}', { status: 200 }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useNoteCriticalTermFlags('c1', null, undefined), { wrapper });
    await waitFor(() => expect(result.current.fetchStatus).toBe('idle'));
    expect(urls).toEqual([]);
  });
});
