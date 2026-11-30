/**
 * TASK-1177 — the workflow settings dialog's "Fact ledger" section: use the tenant setting (the
 * default), on, or off, saved into `graph.settings.factLedger` with the rest of the settings and
 * written only when it differs from the default; read-only on a published version.
 */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { useEffect, type ReactNode } from 'react';
import type { WorkflowSettings } from '@arcaai/workflow-contract';
import { renderWithProviders } from '@/test/render';
import { GraphStoreProvider, useGraphStoreApi } from '../../../store';
import type { GraphStoreNode } from '../../../store/types';
import { SettingsDialog } from '../settings-dialog';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
});

function node(id: string, type: string, config: Record<string, unknown> = {}): GraphStoreNode {
  return { id, type, position: { x: 0, y: 0 }, safetyClasses: [], config };
}

const holder: { api: ReturnType<typeof useGraphStoreApi> | null } = { api: null };
function Capture({ children }: { children: ReactNode }) {
  const storeApi = useGraphStoreApi();
  useEffect(() => {
    holder.api = storeApi;
  }, [storeApi]);
  return <>{children}</>;
}

function mount(settings: Record<string, unknown>, readOnly = false) {
  const onOpenChange = vi.fn();
  renderWithProviders(
    <GraphStoreProvider>
      <Capture>
        <SettingsDialog open onOpenChange={onOpenChange} readOnly={readOnly} />
      </Capture>
    </GraphStoreProvider>,
  );
  act(() => holder.api?.getState().hydrate([node('t', 'core.trigger'), node('o', 'core.output')], [], settings as unknown as WorkflowSettings));
  return { onOpenChange };
}

// TASK-1183 added a second On / Off group (source citations): scope to this section's group.
const radio = (name: RegExp) => within(screen.getByRole('radiogroup', { name: 'Fact ledger for this workflow' })).getByRole('radio', { name });
const save = () => fireEvent.click(screen.getByRole('button', { name: /save settings/i }));

describe('SettingsDialog — the fact ledger', () => {
  it('defaults to the tenant setting, each choice described', () => {
    mount({ connections: ['api'], sources: ['consultation'] });
    expect(radio(/use the tenant setting/i).getAttribute('aria-checked')).toBe('true');
    expect(radio(/^off$/i).getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText(/no recorded-facts list in the note.*it is never shown/i)).toBeTruthy();
  });

  it('choosing Off and saving writes factLedger.mode = off into graph.settings', () => {
    mount({ connections: ['api'], sources: ['consultation'] });
    fireEvent.click(radio(/^off$/i));
    save();
    expect(holder.api?.getState().settings).toEqual({ connections: ['api'], sources: ['consultation'], factLedger: { mode: 'off' } });
  });

  it('a workflow that is off shows it; back to the tenant setting removes the override', () => {
    mount({ connections: ['api'], sources: ['consultation'], factLedger: { mode: 'off' } });
    expect(radio(/^off$/i).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(radio(/use the tenant setting/i));
    save();
    expect(holder.api?.getState().settings).toEqual({ connections: ['api'], sources: ['consultation'] });
  });

  it('keeps a named extractor the tenant no longer lists, and says so', () => {
    mount({ connections: ['api'], sources: ['consultation'], factLedger: { extractorAgentSlug: 'gone-ledger' } });
    expect(screen.getByRole('combobox', { name: /extractor agent/i }).textContent).toContain('gone-ledger');
  });

  it('is read-only on a published version', () => {
    mount({ connections: ['api'], sources: ['consultation'] }, true);
    expect(radio(/^on$/i).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('combobox', { name: /extractor agent/i }).hasAttribute('disabled')).toBe(true);
  });

  it('has no axe violations', async () => {
    mount({ connections: ['api'], sources: ['consultation'] });
    expect(await axe(screen.getByRole('dialog'), { rules: { 'color-contrast': { enabled: false } } })).toHaveNoViolations();
  });
});
