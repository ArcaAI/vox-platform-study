/**
 * TASK-1188 J3 — the catalogue OMITS a model not published to the tenant (server-side); `NOT_IN_PLAN` stays
 * greyed. The picker must neither re-add the hidden row nor treat its absence as an error: an agent still bound to
 * it opens with an explanation and a free choice, and the catalogue's other rows stay selectable.
 */
import { useState } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ModelPicker, isModelBlocked, modelLabel } from '../model-picker';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CATALOGUE = {
  providers: [{ id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 1 }],
  models: [
    {
      id: 'm-ok',
      slug: 'medgemma-7b-q4',
      name: 'medgemma-7b-q4',
      description: null,
      taskType: 'TEXT_GENERATION',
      providerId: 'hope',
      provider: 'vllm',
      providerClass: 'platform-self-host',
      readiness: 'ready',
      readinessCheckedAt: null,
      readinessDetail: null,
      usable: true,
      unusableReason: null,
    },
  ],
};

function Host({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return <ModelPicker task="TEXT_GENERATION" value={value} onChange={setValue} />;
}

describe('ModelPicker — a bound model the tenant can no longer see (TASK-1188 J3)', () => {
  it('explains the missing model without listing it or raising an error, and offers the published ones', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => (String(input).includes('ai-models/catalogue') ? Response.json(CATALOGUE) : Response.json(null))));
    renderWithProviders(<Host initial="m-unpublished" />);
    expect(await screen.findByText('The model this was set to is not available to your organization. Choose another one.')).toBeTruthy();
    expect(screen.queryByText('The model catalogue is unavailable.')).toBeNull();
    fireEvent.click(screen.getByLabelText('Model'));
    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]!.textContent).toContain('medgemma-7b-q4');
  });
});

describe('ModelPicker — a model whose monthly spend cap is reached (TASK-1188 C-4)', () => {
  const capped = { ...CATALOGUE.models[0]!, id: 'm-cap', name: 'gpt-4o', usable: false, unusableReason: 'spend-cap-reached' };

  it('is listed greyed with the reason in plain words, and cannot be chosen', () => {
    expect(modelLabel(capped as never)).toContain('monthly spend cap reached');
    expect(modelLabel(capped as never)).not.toContain('spend-cap-reached');
    expect(isModelBlocked(capped as never)).toBe(true);
  });
});
