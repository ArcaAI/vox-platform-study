/**
 * TASK-1092 w6d — the workflow settings dialog's "Case note" switch: "Add 'Today's Recorded Facts'
 * to the case note" (on by default), saved into `graph.settings.noteAddons` with the rest of the
 * settings, read-only on a published version.
 */
import { act, fireEvent, screen } from '@testing-library/react';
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

const recordedFacts = () => screen.getByRole('switch', { name: /add .today.s recorded facts. to the case note/i });
const save = () => fireEvent.click(screen.getByRole('button', { name: /save settings/i }));

describe('SettingsDialog — the Recorded Facts add-on', () => {
  it('is on by default, with helper text saying what it adds and what stays', () => {
    mount({ connections: ['api'], sources: ['consultation'] });
    expect(recordedFacts().getAttribute('aria-checked')).toBe('true');
    expect(recordedFacts().getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText(/template’s own sections/i)).toBeTruthy();
  });

  it('turning it off and saving writes noteAddons.recordedFacts = false into graph.settings', () => {
    mount({ connections: ['api'], sources: ['consultation'] });
    fireEvent.click(recordedFacts());
    save();
    expect(holder.api?.getState().settings).toEqual({ connections: ['api'], sources: ['consultation'], noteAddons: { recordedFacts: false } });
  });

  it('a workflow that has it off shows it off; turning it back on removes the override', () => {
    mount({ connections: ['api'], sources: ['consultation'], noteAddons: { recordedFacts: false } });
    expect(recordedFacts().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(recordedFacts());
    save();
    expect(holder.api?.getState().settings).toEqual({ connections: ['api'], sources: ['consultation'] });
  });

  it('is read-only on a published version', () => {
    mount({ connections: ['api'], sources: ['consultation'] }, true);
    expect(recordedFacts().hasAttribute('disabled')).toBe(true);
  });

  it('has no axe violations', async () => {
    mount({ connections: ['api'], sources: ['consultation'] });
    expect(await axe(screen.getByRole('dialog'), { rules: { 'color-contrast': { enabled: false } } })).toHaveNoViolations();
  });
});
