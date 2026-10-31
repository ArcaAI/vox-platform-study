/**
 * LLM Playground Guardrails tab. fetch is stubbed at the network
 * boundary; covers the idle prompt, the analyze flow (POST to the safety-checks
 * proxy), and the safe/unsafe verdict with issues + confidence.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { GuardrailsTab } from '../guardrails-tab';

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

function stubFetch(response: unknown): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(init.body as string) : undefined,
      });
      return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const WARN_RESULT = {
  decision: 'warn',
  checks: [{ name: 'pii_leak', verdict: 'flag', action: 'warn', actionTaken: 'warn', category: 'quasi_identifier' }],
};
const ALLOW_RESULT = {
  decision: 'allow',
  checks: [{ name: 'jailbreak_detection', verdict: 'pass', action: 'block', actionTaken: 'none' }],
};

describe('GuardrailsTab free-form analyzer (BUG-060 / BUG-061)', () => {
  it('shows the idle prompt before any run', () => {
    stubFetch({});
    renderWithProviders(<GuardrailsTab />);
    expect(screen.getByText(/run an analysis to see the safety verdict/i)).toBeDefined();
    expect((screen.getByRole('button', { name: /^analyze$/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('screens through the policy-aware route, not the legacy safety-checks proxy', async () => {
    const calls = stubFetch(WARN_RESULT);
    renderWithProviders(<GuardrailsTab />);
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Patient follow-up in 6 months' } });
    fireEvent.click(screen.getByRole('button', { name: /^analyze$/i }));

    await waitFor(() => {
      const call = calls.find((c) => c.url === '/api/hope/admin/guardrail/screen');
      expect(call?.method).toBe('POST');
      expect(call?.body).toEqual({ direction: 'inbound', text: 'Patient follow-up in 6 months' });
    });
    expect(calls.some((c) => c.url.endsWith('safety-checks'))).toBe(false);
  });

  it('a quasi-identifier warn is not shown as Unsafe, and no numeric confidence is invented', async () => {
    stubFetch(WARN_RESULT);
    renderWithProviders(<GuardrailsTab />);
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'note' } });
    fireEvent.click(screen.getByRole('button', { name: /^analyze$/i }));
    const verdict = within(await screen.findByRole('region', { name: 'Verdict' }));
    expect(verdict.queryByText('Unsafe')).toBeNull();
    expect(verdict.queryByText(/confidence/i)).toBeNull();
    expect(verdict.queryByText(/\b(0|100)%/)).toBeNull();
  });

  it('a pass without a score does not render "100%"; it lists the checks that ran', async () => {
    stubFetch(ALLOW_RESULT);
    renderWithProviders(<GuardrailsTab />);
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: /^analyze$/i }));
    const verdict = within(await screen.findByRole('region', { name: 'Verdict' }));
    expect(verdict.queryByText(/100%/)).toBeNull();
    expect(verdict.getByText(/1 check ran/i)).toBeDefined();
  });
});
