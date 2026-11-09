/** TASK-1166 browser pass 2 (N-3) — the provider Models tab matches the wizard on unusable and embedding ids. */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { BUILT_IN_ROWS, SYSTEM_TENANT, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { BuiltInProviderDetail } from '../built-in-provider-detail';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Models tab — unusable and embedding ids (N-3)', () => {
  it('hides discovered ids that cannot be used, keeps registered odd ids, and shows embeddings as provided by HOPE', async () => {
    stubProviderFetch({
      rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS },
      discover: {
        ok: true,
        message: 'Connected',
        connectionId: `${SYSTEM_TENANT}:llm:ollama-gpu-2`,
        service: 'llm',
        slug: 'ollama-gpu-2',
        provider: 'openai-compatible',
        providerType: 'ollama',
        models: [
          { id: 'phi-4', status: 'discovered', listed: true },
          { id: 'gemma-4-e4b-it-qat@?', status: 'discovered', listed: true },
          { id: 'text-embedding-3-small', status: 'discovered', listed: true },
          { id: 'odd id@?', status: 'registered', listed: true, modelId: 'm-9' },
        ],
      },
    });
    renderWithProviders(<BuiltInProviderDetail id="ollama-gpu-2" initialTab="models" />);
    const table = await screen.findByRole('table', { name: 'Models on this provider' });
    expect(within(table).queryByText('gemma-4-e4b-it-qat@?')).toBeNull();
    expect(screen.getByText(/1 id hidden/)).toBeTruthy();
    expect(within(table).getByText('odd id@?')).toBeTruthy();

    const embedding = within(table).getByText('text-embedding-3-small').closest('tr')!;
    expect(within(embedding).getByText('Embeddings')).toBeTruthy();
    expect(within(embedding).queryByText('LLM')).toBeNull();
    expect(within(embedding).getByText('Provided by HOPE')).toBeTruthy();
    expect(within(embedding).queryByRole('checkbox')).toBeNull();

    const phi = within(table).getByText('phi-4').closest('tr')!;
    expect(within(phi).getByRole('checkbox', { name: 'Select phi-4' })).toBeTruthy();
  });
});
