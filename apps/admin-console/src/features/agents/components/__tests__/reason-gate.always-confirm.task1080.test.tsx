/** TASK-1080 C1 #11 / #12 — `alwaysConfirm` asks first even when no reason is required, and states the consequence. */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { useActionConfirmation } from '@/shared/action-confirmations/use-action-confirmation';
import { useReasonGate } from '../reason-gate';

vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/api')>()),
  getJson: vi.fn(async () => ({ items: [{ actionId: 'agentAssignment.remove', kind: 'reason', mode: 'not-required', locked: false }] })),
}));

const run = vi.fn(async (_reason: string) => undefined);

function Harness() {
  const gate = useReasonGate('agentAssignment.remove', 'Removed from the Agents screen');
  const policy = useActionConfirmation('agentAssignment.remove');
  return (
    <>
      <output data-testid="mode">{policy.isLoading ? 'loading' : policy.mode}</output>
      <button
        type="button"
        onClick={() => gate.request({ title: 'Remove', description: 'd', confirmLabel: 'Remove assignment', run, alwaysConfirm: true, body: <p>Requests will be refused with AGENT_NOT_ASSIGNED.</p> })}
      >
        open
      </button>
      {gate.dialog}
    </>
  );
}

beforeEach(() => run.mockClear());
afterEach(cleanup);

describe('useReasonGate — alwaysConfirm', () => {
  it('opens the dialog with the consequence even when no reason is required, and runs only on confirm', async () => {
    renderWithProviders(<Harness />);
    await waitFor(() => expect(screen.getByTestId('mode').textContent).toBe('not-required'));
    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(await screen.findByText(/AGENT_NOT_ASSIGNED/)).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove assignment' }));
    await waitFor(() => expect(run).toHaveBeenCalledWith('Removed from the Agents screen'));
  });
});
