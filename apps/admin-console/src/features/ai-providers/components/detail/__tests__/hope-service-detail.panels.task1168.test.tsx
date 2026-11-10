/**
 * TASK-1168 OD-12 — the panels recovered from the retired AI services screen, now on the HOPE
 * service detail page: Guardrail Configuration, NLP per-model health, and a Readiness tab per
 * service. The guardrail and NLP documents are UPSTREAM-OWNED, so fixtures mix recognisable status
 * fields with arbitrary keys: the panels badge what they know and never crash on the rest.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { HOPE_SERVICES, stubProviderFetch, type RecordedCall } from '../../__tests__/provider-fixtures.task1166';
import { HopeServiceDetail } from '../hope-service-detail';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const GUARDRAIL_STATUS = {
  status: 'healthy',
  version: '2.4.1',
  components: { engine: { status: 'healthy', model: 'llama-guard-3-8b' }, redis: { status: 'unhealthy', detail: 'connection refused' } },
};
const GUARDRAIL_CONFIG = {
  medicalValidation: { provider: 'lmstudio', model: 'medgemma-27b', enabled: true, confidenceThreshold: 0.82 },
  analysisTypes: { pii: { description: 'Detects PII spans' } },
};
const NLP_STATUS = {
  status: 'healthy',
  components: { ner: { status: 'healthy', loaded: true }, classifier: { status: 'unhealthy', loaded: false, detail: 'weights missing' } },
};
const READINESS = {
  checkedAt: '2026-11-10T08:58:00.000Z',
  engines: [],
  services: [],
  models: [
    { id: 'm-whisper', slug: 'whisper-large-v3', taskType: 'stt', provider: 'vllm', providerClass: 'platform-self-host', readiness: 'ready', detail: null },
    { id: 'm-ner', slug: 'hope-med-ner-v2', taskType: 'ner', provider: null, providerClass: null, readiness: 'weights_missing', detail: 'Weights not found on disk' },
    { id: 'm-other', slug: 'gpt-4o', taskType: 'llm', provider: 'openai', providerClass: 'cloud-byo', readiness: 'ready', detail: null },
  ],
};

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function stub(extra?: (call: RecordedCall) => Response | Promise<Response> | undefined) {
  return stubProviderFetch({
    hopeServices: HOPE_SERVICES,
    override: (call) => {
      const custom = extra?.(call);
      if (custom) return custom;
      if (call.path.endsWith('/ai-services/guardrail/status')) return json(GUARDRAIL_STATUS);
      if (call.path.endsWith('/ai-services/guardrail/config')) return json(GUARDRAIL_CONFIG);
      if (call.path.endsWith('/ai-services/nlp/status')) return json(NLP_STATUS);
      if (call.path.endsWith('/ai-services/readiness') && call.method === 'GET') return json(READINESS);
      return undefined;
    },
  });
}

describe('Guardrail Configuration tab (OD-12)', () => {
  it('is a tab only on Guardrail, with the status and both config documents', async () => {
    stub();
    renderWithProviders(<HopeServiceDetail id="guardrail" initialTab="configuration" />);
    expect(await screen.findByRole('tab', { name: 'Configuration' })).toBeDefined();
    const status = await screen.findByRole('region', { name: 'Guardrail status' });
    expect(within(status).getAllByText('healthy').length).toBeGreaterThan(0);
    expect(within(status).getByText('unhealthy')).toBeDefined();
    const config = await screen.findByRole('region', { name: 'Guardrail configuration' });
    expect(within(config).getByText('medgemma-27b')).toBeDefined();
    expect(within(config).getByText('Detects PII spans')).toBeDefined();
    expect(JSON.stringify(document.body.textContent)).not.toMatch(/GET \/|\/api\/health|admin\/ai-services/);
  });

  it('has no Configuration tab on other services', async () => {
    stub();
    renderWithProviders(<HopeServiceDetail id="nlp" />);
    await screen.findByRole('heading', { level: 1, name: 'NLP' });
    expect(screen.queryByRole('tab', { name: 'Configuration' })).toBeNull();
  });

  it('degrades on an unexpected upstream shape instead of crashing', async () => {
    stub((call) => (call.path.endsWith('/guardrail/config') ? json({ medicalValidation: { weird: null, nested: { a: [1, { b: 2 }] } }, analysisTypes: {} }) : undefined));
    renderWithProviders(<HopeServiceDetail id="guardrail" initialTab="configuration" />);
    const config = await screen.findByRole('region', { name: 'Guardrail configuration' });
    expect(within(config).getByText('weird')).toBeDefined();
    expect(within(config).getByText('The service returned an empty document.')).toBeDefined();
  });

  it('shows a skeleton while loading, then an error with retry that does not hide the other document', async () => {
    stub((call) => (call.path.endsWith('/guardrail/config') ? json({ message: 'down' }, 503) : undefined));
    renderWithProviders(<HopeServiceDetail id="guardrail" initialTab="configuration" />);
    expect(await screen.findByRole('status', { name: 'Loading the guardrail status' })).toBeDefined();
    expect(await screen.findByRole('region', { name: 'Guardrail status' })).toBeDefined();
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeDefined();
  });
});

describe('NLP model health (OD-12)', () => {
  it('shows per-model checks with status badges on the Models tab', async () => {
    stub();
    renderWithProviders(<HopeServiceDetail id="nlp" initialTab="models" />);
    const health = await screen.findByRole('region', { name: 'Model health' });
    expect(within(health).getByText('ner')).toBeDefined();
    expect(within(health).getByText('weights missing')).toBeDefined();
    expect(within(health).getByText('unhealthy')).toBeDefined();
    expect(screen.getByRole('table', { name: 'Models NLP runs' })).toBeDefined();
  });

  it('shows an error with retry when the NLP health cannot be read', async () => {
    stub((call) => (call.path.endsWith('/nlp/status') ? json({ message: 'down' }, 503) : undefined));
    renderWithProviders(<HopeServiceDetail id="nlp" initialTab="models" />);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeDefined();
  });

  it('does not ask for NLP health on other services', async () => {
    const calls = stub();
    renderWithProviders(<HopeServiceDetail id="stt" initialTab="models" />);
    await screen.findByRole('table', { name: 'Models Speech-to-text runs' });
    expect(calls.some((call) => call.path.endsWith('/nlp/status'))).toBe(false);
  });
});

describe('Readiness tab (OD-12)', () => {
  it('lists only this service’s models with state and reason, and when it was observed', async () => {
    stub();
    renderWithProviders(<HopeServiceDetail id="nlp" initialTab="readiness" />);
    const section = await screen.findByRole('region', { name: 'Model readiness' });
    expect(within(section).getByText('hope-med-ner-v2')).toBeDefined();
    expect(within(section).getByText('Weights missing')).toBeDefined();
    expect(within(section).getByText('Weights not found on disk')).toBeDefined();
    expect(within(section).queryByText('whisper-large-v3')).toBeNull();
    expect(within(section).queryByText('gpt-4o')).toBeNull();
    expect(screen.getByText(/Last observed/)).toBeDefined();
  });

  it('says so when nothing has been observed yet', async () => {
    stub((call) => (call.path.endsWith('/ai-services/readiness') && call.method === 'GET' ? json({ checkedAt: null, engines: [], services: [], models: [] }) : undefined));
    renderWithProviders(<HopeServiceDetail id="stt" initialTab="readiness" />);
    expect(await screen.findByText('No readiness check yet')).toBeDefined();
  });

  it('shows a skeleton, then an error with retry', async () => {
    stub((call) => (call.path.endsWith('/ai-services/readiness') && call.method === 'GET' ? json({ message: 'down' }, 503) : undefined));
    renderWithProviders(<HopeServiceDetail id="tts" initialTab="readiness" />);
    expect(await screen.findByRole('status', { name: 'Loading readiness' })).toBeDefined();
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeDefined();
  });

  it('is a tab on every service and is axe-clean', async () => {
    stub();
    const { container } = renderWithProviders(<HopeServiceDetail id="guardrail" initialTab="readiness" />);
    expect(await screen.findByRole('tab', { name: 'Readiness' })).toBeDefined();
    await screen.findByRole('region', { name: 'Model readiness' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
