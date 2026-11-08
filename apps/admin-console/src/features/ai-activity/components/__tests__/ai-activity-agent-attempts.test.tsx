/**
 * TASK-1166 L3/L4 — the agent on the activity screen (column, filter, drawer), the Attempts tab, and
 * persisted connection health on the Providers tab (tenant endpoints included, not just the caller's
 * own directory).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { renderWithProviders } from '@/test/render';

import { AiActivityScreen } from '../ai-activity-screen';
import { DETAIL, NILAVU, PROVIDERS, SAHYA, request, stubFetch } from './fixtures';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const REQUESTS = [
  request({ requestId: 'req_agent', agentSlug: 'clinical-note-writer' }),
  request({ requestId: 'req_none', service: 'stt', operation: 'transcribe.batch' }),
];

function attempt(over: Record<string, unknown>) {
  return {
    id: 'att-1',
    tenantId: NILAVU,
    tenantName: 'Nilavu Care Hospital',
    requestId: 'req_agent',
    startedAt: '2026-11-08T09:00:00.000Z',
    tier: 1,
    candidateKind: 'primary',
    attempt: 0,
    service: 'text',
    operation: 'generate',
    provider: 'openai-compatible',
    connectionId: 'conn-nilavu',
    model: 'nilavu-med-14b',
    agentSlug: 'clinical-note-writer',
    status: 'ok',
    errorClass: null,
    httpStatus: null,
    ttftMs: 120,
    totalMs: 3400,
    locality: 'local',
    pseudonymized: false,
    ...over,
  };
}

const ATTEMPTS = {
  data: [
    attempt({ id: 'att-2', attempt: 1, status: 'timeout', errorClass: 'ReadTimeout', totalMs: 4000 }),
    attempt({
      id: 'att-3',
      tenantId: SAHYA,
      tenantName: 'Sahya Heart Institute',
      requestId: 'req_none',
      agentSlug: null,
      candidateKind: 'platform-default',
      tier: 4,
      service: 'stt',
      operation: 'transcribe.batch',
    }),
  ],
  nextCursor: null,
  hasMore: false,
  limit: 25,
};

describe('AiActivityScreen — agent (L3)', () => {
  it('shows the agent on each request row, and "No agent" when none made it', async () => {
    stubFetch({ requests: REQUESTS });
    renderWithProviders(<AiActivityScreen />);
    const table = await screen.findByRole('table', { name: 'Inference requests' });
    expect(within(table).getByRole('columnheader', { name: 'Agent and task' })).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /req_agent/ })).getByText('clinical-note-writer')).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /req_none/ })).getByText('No agent')).toBeDefined();
  });

  it('filters by agent, and by "No agent" as `-`', async () => {
    const seen: string[] = [];
    stubFetch({ requests: REQUESTS, seen });
    renderWithProviders(<AiActivityScreen />);
    await screen.findByRole('table', { name: 'Inference requests' });
    const agent = screen.getByLabelText('Agent') as HTMLSelectElement;
    await waitFor(() => expect(within(agent).getByRole('option', { name: 'clinical-note-writer' })).toBeDefined());

    fireEvent.change(agent, { target: { value: 'clinical-note-writer' } });
    await waitFor(() =>
      expect(seen.some((entry) => entry.includes('inference-requests?') && entry.includes('agentSlug=clinical-note-writer'))).toBe(true),
    );
    expect(seen.some((entry) => entry.includes('inference-activity/summary?') && entry.includes('agentSlug=clinical-note-writer'))).toBe(true);

    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: '-' } });
    await waitFor(() => expect(seen.some((entry) => entry.includes('inference-requests?') && entry.includes('agentSlug=-'))).toBe(true));
  });

  it('names the agent in the request drawer', async () => {
    stubFetch({ requests: REQUESTS, detail: { ...DETAIL, agentSlug: 'clinical-note-writer' } });
    renderWithProviders(<AiActivityScreen />);
    const table = await screen.findByRole('table', { name: 'Inference requests' });
    fireEvent.click(within(table).getByRole('button', { name: /req_agent/ }));
    const drawer = await screen.findByRole('dialog');
    await waitFor(() => expect(within(drawer).getByText('Agent')).toBeDefined());
    expect(within(drawer).getAllByText('clinical-note-writer').length).toBeGreaterThan(0);
  });
});

describe('AiActivityScreen — Attempts tab (L3)', () => {
  it('lists every attempt with its tenant, agent, tier, retry, status and error', async () => {
    const seen: string[] = [];
    stubFetch({ requests: REQUESTS, attempts: ATTEMPTS, seen });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=attempts' });
    expect(await screen.findByRole('tab', { name: 'Attempts' })).toBeDefined();
    const table = await screen.findByRole('table', { name: 'Inference attempts' });

    const retried = within(table).getByRole('row', { name: /att-2|Retry 1/ });
    expect(within(retried).getByText('Retry 1')).toBeDefined();
    expect(within(retried).getByText('Timed out')).toBeDefined();
    expect(within(retried).getByText('Read Timeout')).toBeDefined();
    expect(within(retried).getByText('clinical-note-writer')).toBeDefined();
    expect(within(retried).getByText('Nilavu Care Hospital')).toBeDefined();

    const platform = within(table).getByRole('row', { name: /Sahya/ });
    expect(within(platform).getByText('4 · Platform default')).toBeDefined();
    expect(within(platform).getByText('No agent')).toBeDefined();

    const call = seen.find((entry) => entry.startsWith('/api/hope/admin/inference-activity/attempts?'))!;
    const params = new URL(call, 'http://localhost').searchParams;
    expect(params.get('from')).not.toBeNull();
    expect(params.get('to')).not.toBeNull();
  });

  it('applies the shared filters to the attempts read', async () => {
    const seen: string[] = [];
    stubFetch({ requests: REQUESTS, attempts: ATTEMPTS, seen });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=attempts&status=timeout&agent=-' });
    await screen.findByRole('table', { name: 'Inference attempts' });
    const call = seen.find((entry) => entry.startsWith('/api/hope/admin/inference-activity/attempts?'))!;
    const params = new URL(call, 'http://localhost').searchParams;
    expect(params.get('status')).toBe('timeout');
    expect(params.get('agentSlug')).toBe('-');
  });

  it('opens the request drawer from an attempt', async () => {
    stubFetch({ requests: REQUESTS, attempts: ATTEMPTS });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=attempts' });
    const table = await screen.findByRole('table', { name: 'Inference attempts' });
    fireEvent.click(within(table).getAllByRole('button', { name: /Open request req_agent/ })[0]!);
    expect(await screen.findByRole('dialog')).toBeDefined();
  });

  it('says so when no attempt matches', async () => {
    stubFetch({ requests: REQUESTS });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=attempts' });
    expect(await screen.findByText('No attempts in this time range')).toBeDefined();
  });

  it('is axe-clean', async () => {
    stubFetch({ requests: REQUESTS, attempts: ATTEMPTS });
    const { container } = renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=attempts' });
    await screen.findByRole('table', { name: 'Inference attempts' });
    expect((await axe(container)).violations).toEqual([]);
  });
});

describe('AiActivityScreen — Providers tab health (L4)', () => {
  it('reads health from the activity row, so a tenant endpoint outside the directory still shows it', async () => {
    const providers = {
      ...PROVIDERS,
      data: [
        {
          ...PROVIDERS.data[1]!,
          connectionId: 'conn-sahya',
          name: 'Sahya OpenAI',
          tenantId: SAHYA,
          tenantName: 'Sahya Heart Institute',
          healthStatus: 'DEGRADED',
        },
        {
          ...PROVIDERS.data[1]!,
          connectionId: 'conn-mb',
          name: 'Meadowbrook speech',
          attempts: 0,
          errors: 0,
          errorRatePct: 0,
          healthStatus: 'HEALTHY',
          suspended: true,
        },
        {
          ...PROVIDERS.data[1]!,
          connectionId: 'conn-off',
          name: 'Spare server',
          attempts: 0,
          errors: 0,
          errorRatePct: 0,
          healthStatus: 'NOT_TESTED',
          enabled: false,
        },
      ],
    };
    stubFetch({ providers });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=providers' });
    const table = await screen.findByRole('table', { name: 'Provider health' });
    expect(within(within(table).getByRole('row', { name: /Sahya OpenAI/ })).getByText('Degraded')).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /Meadowbrook speech/ })).getByText('Suspended')).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /Spare server/ })).getByText('Off')).toBeDefined();
  });
});
