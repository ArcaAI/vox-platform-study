/**
 * TASK-1188 Phase 2 lane 2c (OD-7) — the platform admin's read-only "Inference engines" list:
 * only what is registered, with a skeleton while it loads and an empty state when nothing is.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ENGINES, stubProviderFetch } from '@/features/ai-providers/components/__tests__/provider-fixtures.task1166';
import { renderWithProviders } from '@/test/render';
import { InferenceEnginesScreen } from '../inference-engines-screen';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const engine = (over: Record<string, unknown>) => ({ ...ENGINES[0]!, ...over });

describe('InferenceEnginesScreen', () => {
  it('lists slug, name, type, status, served tasks and accepted formats of each registered engine', async () => {
    stubProviderFetch({
      engines: [
        engine({ slug: 'lm-studio', name: 'LM Studio', engineType: 'lmstudio', status: 'HEALTHY', servedTasks: ['llm'], acceptedFormats: ['GGUF'] }),
        engine({
          id: 'e2',
          slug: 'vllm-asr',
          name: 'vLLM ASR',
          engineType: 'vllm',
          status: 'DEGRADED',
          servedTasks: ['stt', 'llm'],
          acceptedFormats: ['HF', 'GGUF'],
        }),
        engine({ id: 'e3', slug: 'tts-kokoro', name: 'Kokoro', engineType: 'tts', status: 'REGISTERED', servedTasks: ['tts'], acceptedFormats: [] }),
      ],
    });
    const { container } = renderWithProviders(<InferenceEnginesScreen />);
    const table = await screen.findByRole('table', { name: 'Inference engines' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const first = within(rows[0]!);
    expect(first.getByText('lm-studio')).toBeTruthy();
    expect(first.getByText('LM Studio')).toBeTruthy();
    expect(first.getByText('lmstudio')).toBeTruthy();
    expect(first.getByText('Healthy')).toBeTruthy();
    expect(first.getByText('LLM')).toBeTruthy();
    expect(first.getByText('GGUF')).toBeTruthy();
    const second = within(rows[1]!);
    expect(second.getByText('Degraded')).toBeTruthy();
    expect(second.getByText('Speech-to-text')).toBeTruthy();
    expect(within(rows[2]!).getByText('Registered')).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows a skeleton while the list loads', () => {
    stubProviderFetch({ override: () => new Promise<Response>(() => {}) as unknown as Response });
    renderWithProviders(<InferenceEnginesScreen />);
    expect(screen.getByRole('status', { name: 'Loading inference engines' })).toBeTruthy();
  });

  it('shows an empty state when no engine is registered', async () => {
    stubProviderFetch({ engines: [] });
    renderWithProviders(<InferenceEnginesScreen />);
    expect(await screen.findByText('No inference engines are registered')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('offers a retry when the list fails', async () => {
    stubProviderFetch({ engines: 500 });
    renderWithProviders(<InferenceEnginesScreen />);
    expect(await screen.findByText('Inference engines didn’t load')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
