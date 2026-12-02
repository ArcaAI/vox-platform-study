/**
 * TASK-1188 Phase 2 lane 2c (OD-7) — llama.cpp has no registered engine, so `/ai-services/llama-cpp`
 * shows "not registered" and only forwards to the provider page once an engine of that type is registered.
 */
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENGINES, stubProviderFetch } from '@/features/ai-providers/components/__tests__/provider-fixtures.task1166';
import { NAV_ENTRIES } from '@/shared/navigation/nav-config';
import { renderWithProviders } from '@/test/render';
import LlamaCppPage from '../ai-services/llama-cpp/page';

const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  replace.mockReset();
});

describe('/ai-services/llama-cpp', () => {
  it('says llama.cpp is not registered and stays put when no llama-cpp engine exists', async () => {
    stubProviderFetch({ engines: ENGINES.filter((engine) => engine.engineType !== 'llama-cpp') });
    renderWithProviders(<LlamaCppPage />);
    expect(await screen.findByText('llama.cpp is not registered')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
  });

  it('forwards to the provider page when a llama-cpp engine is registered', async () => {
    stubProviderFetch({ engines: ENGINES });
    renderWithProviders(<LlamaCppPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ai-providers/llama-cpp'));
  });

  it('has no rail entry of its own', () => {
    expect(NAV_ENTRIES.some((entry) => entry.route.includes('llama-cpp'))).toBe(false);
  });
});
