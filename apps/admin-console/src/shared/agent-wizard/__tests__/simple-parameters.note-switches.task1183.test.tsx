/**
 * TASK-1183 A-5 (issue #104) — a text agent's own fact-ledger and inline-citation switches:
 * "Use the tenant setting" (absent key) / On / Off, written to `parameters.note.*`, kept apart per
 * switch, and read-only when the form is disabled (a published version).
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { AgentSimpleParameters } from '../simple-parameters';

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('auth/session')) return Response.json({ user: { id: 'u', roles: [] }, effectiveIsElevated: false, isElevated: false });
      if (url.includes('ai-models/catalogue')) return Response.json({ providers: [], models: [] });
      return Response.json([]);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function render(value: Record<string, unknown>, options: { disabled?: boolean } = {}) {
  const onChange = vi.fn();
  const view = renderWithProviders(<AgentSimpleParameters task="TEXT_GENERATION" modelId="" value={value} onChange={onChange} disabled={options.disabled} />);
  return { onChange, view };
}

const group = async (name: string) => screen.findByRole('radiogroup', { name });

describe('AgentSimpleParameters — note output switches (TASK-1183)', () => {
  it('absent keys show "Use the tenant setting" for both', async () => {
    render({});
    for (const name of ['Fact ledger', 'Source citations in the note']) {
      const radios = (await group(name)).querySelectorAll('[role="radio"]');
      expect(radios).toHaveLength(3);
      expect(screen.getAllByRole('radio', { name: 'Use the tenant setting' }).some((r) => r.getAttribute('aria-checked') === 'true')).toBe(true);
    }
  });

  it('Off on the fact ledger writes note.factLedger only', async () => {
    const { onChange } = render({ generation: { temperature: 0.2 } });
    const ledger = await group('Fact ledger');
    fireEvent.click(ledger.querySelector('[value="off"]') as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({ generation: { temperature: 0.2 }, note: { factLedger: 'off' } });
  });

  it('back to "Use the tenant setting" removes the key, keeping the other switch', async () => {
    const { onChange } = render({ note: { factLedger: 'off', citations: 'off' } });
    const citations = await group('Source citations in the note');
    expect((citations.querySelector('[value="off"]') as HTMLElement).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(citations.querySelector('[value="inherit"]') as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({ note: { factLedger: 'off' } });
  });

  it('disabled (a published version): read-only', async () => {
    render({ note: { citations: 'on' } }, { disabled: true });
    const citations = await group('Source citations in the note');
    citations.querySelectorAll('[role="radio"]').forEach((radio) => expect(radio.hasAttribute('disabled')).toBe(true));
  });

  it('has no axe violations', async () => {
    const { view } = render({});
    await group('Fact ledger');
    expect(await axe(view.container)).toHaveNoViolations();
  });
});
