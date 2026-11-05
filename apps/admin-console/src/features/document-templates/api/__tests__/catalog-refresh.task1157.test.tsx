/** TASK-1157 AC-19 — a template change reaches the shared picker catalog with no staleness window. */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOCUMENT_TEMPLATE_CATALOG_KEY } from '@/shared/catalog';
import { useCreateDocumentTemplate } from '../hooks';

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 't1' }))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TASK-1157 AC-19', () => {
  it('invalidates the picker catalog after a write', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useCreateDocumentTemplate(), { wrapper });

    await act(() => result.current.mutateAsync({ slug: 'zz', name: 'ZZ' } as never));

    expect(invalidate).toHaveBeenCalledWith({ queryKey: DOCUMENT_TEMPLATE_CATALOG_KEY });
  });
});
