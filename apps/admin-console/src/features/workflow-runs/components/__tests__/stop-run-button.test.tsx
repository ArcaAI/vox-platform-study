/** F-07 — "Stop run": confirm first, POST the cancel route for the run's definition slug, toast the outcome. */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { StopRunButton } from '../stop-run-button';
import { installFetchStub, sessionPayload, type RecordedCall } from './fetch-stub';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stub() {
  return installFetchStub(({ url, method }: RecordedCall) => {
    if (url === '/api/auth/session') return sessionPayload({});
    if (url.includes('/users/me/settings')) return method === 'GET' ? [] : { ok: true };
    return { runId: 'run-1', status: 'cancel_requested' };
  });
}

describe('StopRunButton', () => {
  it('renders nothing for a run that is not running', () => {
    stub();
    renderWithProviders(<StopRunButton slug="triage" runId="run-1" status="COMPLETED" />);
    expect(screen.queryByRole('button', { name: /stop run/i })).toBeNull();
  });

  it('asks for confirmation, then posts the cancel route', async () => {
    const calls = stub();
    renderWithProviders(<StopRunButton slug="triage" runId="run-1" status="RUNNING" />);
    fireEvent.click(screen.getByRole('button', { name: /stop run/i }));
    expect(calls.some((call) => call.url.includes('/cancel'))).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: /stop the run/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.url === '/api/hope/workflows/triage/runs/run-1/cancel')).toBe(true));
  });
});
