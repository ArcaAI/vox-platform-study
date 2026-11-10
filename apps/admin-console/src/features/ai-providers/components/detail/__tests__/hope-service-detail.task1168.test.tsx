/**
 * TASK-1168 AC-13 — one HOPE service: Overview (health, version, last check, Refresh, the STT worker
 * and its queue, the provider it is reached through) and Models. "Not reported" for a null version
 * or queue value (OD-7); the degraded, unreachable and not-checked states (board
 * `AIProviders-HopeService-States`).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { HOPE_SERVICES, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { HopeServiceDetail } from '../hope-service-detail';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function withService(id: string, over: Record<string, unknown>) {
  return { ...HOPE_SERVICES, services: HOPE_SERVICES.services.map((service) => (service.id === id ? { ...service, ...over } : service)) };
}

describe('HopeServiceDetail (TASK-1168 AC-13)', () => {
  it('shows the Speech-to-text overview with its worker, queue Not reported, and the provider it is reached through', async () => {
    stubProviderFetch({ hopeServices: HOPE_SERVICES });
    renderWithProviders(<HopeServiceDetail id="stt" />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Speech-to-text' })).toBeDefined();
    expect(screen.getByText(/HOPE service · Version 2\.3\.4/)).toBeDefined();

    const service = screen.getByRole('region', { name: 'Service' });
    expect(within(service).getByText('Healthy')).toBeDefined();
    expect(within(service).getByText('2.3.4')).toBeDefined();

    const worker = screen.getByRole('region', { name: 'Worker' });
    expect(within(worker).getByText('stt-batch')).toBeDefined();
    expect(within(worker).getAllByText('Not reported')).toHaveLength(2);

    const reached = screen.getByRole('region', { name: 'Reached through' });
    expect(within(reached).getByRole('link', { name: 'Open HOPE vLLM' }).getAttribute('href')).toBe('/ai-providers/vllm');
  });

  it('lists the models the service runs on the Models tab', async () => {
    stubProviderFetch({ hopeServices: HOPE_SERVICES });
    renderWithProviders(<HopeServiceDetail id="stt" initialTab="models" />);
    const table = await screen.findByRole('table', { name: 'Models Speech-to-text runs' });
    expect(within(table).getByText('whisper-large-v3')).toBeDefined();
    expect(within(table).getByText('Whisper large v3')).toBeDefined();
    expect(screen.getByRole('tab', { name: /Models\s*1/ })).toBeDefined();
  });

  it('refreshes through the readiness refresh route', async () => {
    const calls = stubProviderFetch({ hopeServices: HOPE_SERVICES });
    renderWithProviders(<HopeServiceDetail id="guardrail" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.path === '/api/hope/admin/ai-services/readiness/refresh')).toBe(true));
  });

  it('shows the degraded state with its detail', async () => {
    stubProviderFetch({ hopeServices: HOPE_SERVICES });
    renderWithProviders(<HopeServiceDetail id="guardrail" />);
    const banner = await screen.findByRole('status', { name: 'Service state' });
    expect(within(banner).getByText('Degraded')).toBeDefined();
    expect(within(banner).getByText('Injection checks slower than usual since 13:40')).toBeDefined();
  });

  it('shows the unreachable state', async () => {
    stubProviderFetch({ hopeServices: withService('nlp', { status: 'UNREACHABLE', detail: 'Not answering since 12:10' }) });
    renderWithProviders(<HopeServiceDetail id="nlp" />);
    const banner = await screen.findByRole('status', { name: 'Service state' });
    expect(within(banner).getByText('Unreachable')).toBeDefined();
    expect(within(banner).getByText('Not answering since 12:10')).toBeDefined();
  });

  it('shows Not reported for a missing version and Never for a service not checked yet', async () => {
    stubProviderFetch({ hopeServices: HOPE_SERVICES });
    renderWithProviders(<HopeServiceDetail id="tts" />);
    const service = await screen.findByRole('region', { name: 'Service' });
    expect(within(service).getByText('Not reported')).toBeDefined();
    expect(within(service).getByText('Never')).toBeDefined();
    expect(screen.getByText('No check yet. Refresh to run one.')).toBeDefined();
    expect(screen.queryByRole('region', { name: 'Worker' })).toBeNull();
  });

  it('shows a skeleton while the services load', async () => {
    stubProviderFetch({ override: (call) => (call.path.endsWith('/hope-services') ? new Promise<Response>(() => {}) : undefined) });
    renderWithProviders(<HopeServiceDetail id="stt" />);
    expect(await screen.findByRole('status', { name: 'Loading the service' })).toBeDefined();
  });

  it('shows an error with Try again when the services cannot be read', async () => {
    stubProviderFetch({ hopeServices: 500 });
    renderWithProviders(<HopeServiceDetail id="stt" />);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeDefined();
  });

  it('is axe-clean', async () => {
    stubProviderFetch({ hopeServices: HOPE_SERVICES });
    const { container } = renderWithProviders(<HopeServiceDetail id="stt" />);
    await screen.findByRole('heading', { level: 1, name: 'Speech-to-text' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
