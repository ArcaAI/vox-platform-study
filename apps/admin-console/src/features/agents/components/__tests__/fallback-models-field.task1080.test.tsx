/** TASK-1080 C1 #21 — the fallback chain can be REORDERED, with a single-pointer, keyboard-reachable control. */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { FallbackModelsField } from '../fallback-models-field';

const CATALOGUE = {
  providers: [{ id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 3 }],
  models: ['m-1', 'm-2', 'm-3'].map((id, index) => ({
    id,
    slug: id,
    name: `Model ${index + 1}`,
    taskType: 'TEXT_GENERATION',
    providerId: 'hope',
    provider: 'lm-studio',
    providerClass: 'engine-served',
    readiness: 'ready',
    readinessCheckedAt: null,
    readinessDetail: null,
    usable: true,
    unusableReason: null,
  })),
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('FallbackModelsField — reorder', () => {
  it('moves a fallback up and down, and disables the move that has nowhere to go', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(CATALOGUE)));
    const onChange = vi.fn();
    renderWithProviders(<FallbackModelsField task="TEXT_GENERATION" primaryModelId="m-1" value={[{ modelId: 'm-2', enabled: true }, { modelId: 'm-3', enabled: true }]} onChange={onChange} />);

    const up = await screen.findByRole('button', { name: /Move .*Model 3.* up/ });
    fireEvent.click(up);
    expect(onChange).toHaveBeenLastCalledWith([{ modelId: 'm-3', enabled: true }, { modelId: 'm-2', enabled: true }]);

    fireEvent.click(screen.getByRole('button', { name: /Move .*Model 2.* down/ }));
    expect(onChange).toHaveBeenLastCalledWith([{ modelId: 'm-3', enabled: true }, { modelId: 'm-2', enabled: true }]);

    expect((screen.getByRole('button', { name: /Move .*Model 2.* up/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Move .*Model 3.* down/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

/** TASK-1087 — each row carries an on/off switch; off keeps the row in place. */
describe('FallbackModelsField — enabled switch', () => {
  it('toggles one entry without changing order, and a disabled row is marked', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(CATALOGUE)));
    const onChange = vi.fn();
    renderWithProviders(
      <FallbackModelsField task="TEXT_GENERATION" primaryModelId="m-1" value={[{ modelId: 'm-2', enabled: true }, { modelId: 'm-3', enabled: false }]} onChange={onChange} />,
    );
    const second = await screen.findByRole('switch', { name: /Model 2/ });
    const third = screen.getByRole('switch', { name: /Model 3/ });
    expect(second.getAttribute('aria-checked')).toBe('true');
    expect(third.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(second);
    expect(onChange).toHaveBeenLastCalledWith([{ modelId: 'm-2', enabled: false }, { modelId: 'm-3', enabled: false }]);
  });
});
