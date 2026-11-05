/**
 * TASK-1150 — the Model Registry and the agent picker read the catalogue, and it holds its answer for
 * five minutes. A saved model list has to show there at once.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useModelCatalogue } from '@/shared/catalog/hooks';
import { useDeclareConnectionModels } from '../hooks';

function stubCatalogue() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('ai-models/catalogue')) return Response.json({ providers: [], models: [] });
      if (url.includes('/models')) return Response.json({ provider: 'openai', models: [] });
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('saving a connection model list', () => {
  it('refreshes the tenant catalogue, so the registry shows the new models at once', async () => {
    stubCatalogue();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let declare!: ReturnType<typeof useDeclareConnectionModels>;
    let catalogue!: ReturnType<typeof useModelCatalogue>;
    function Harness() {
      declare = useDeclareConnectionModels();
      catalogue = useModelCatalogue();
      return null;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(catalogue.isSuccess).toBe(true));
    const reads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('ai-models/catalogue')).length;
    const before = reads();

    await act(async () => {
      await declare.mutateAsync({ service: 'llm', slug: 'openai', tenantId: 't-1', body: { models: [] } });
    });

    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });
});
