/**
 * TASK-1071 — provider wiring for host-injected loggers, global capture and the gateway OTLP sink.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import React from 'react';
import { AgenticProvider, useSDKLogger } from '../AgenticProvider';
import type { AgenticConfig } from '../../types';
import { mockFetch, createMockResponse } from '../../__tests__/setup';
import { createSDKLogger } from '../../core/logger';

vi.mock('../../core/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/logger')>();
  return { ...actual, createSDKLogger: vi.fn(actual.createSDKLogger) };
});
import { __resetGlobalCaptureForTests } from '../../core/logger/globalCapture';

const baseConfig: AgenticConfig = {
  api: { baseUrl: 'http://gw.test/api/v1', apiKey: 'test-api-key', tenantId: 'test-tenant' },
  personalization: { storage: 'local', defaults: { language: 'en' } },
};

let seen: ReturnType<typeof useSDKLogger> | null = null;
function Probe() {
  seen = useSDKLogger();
  return null;
}

beforeEach(() => {
  seen = null;
  __resetGlobalCaptureForTests();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(createMockResponse([]));
});

afterEach(() => {
  __resetGlobalCaptureForTests();
});

describe('AgenticProvider — injected logger (OD-6)', () => {
  it('routes SDK logging to the host logger and does not build its own', async () => {
    const host = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    vi.mocked(createSDKLogger).mockClear();
    render(
      <AgenticProvider config={{ ...baseConfig, logger: host }}>
        <Probe />
      </AgenticProvider>,
    );
    await waitFor(() => expect(host.info).toHaveBeenCalledWith('Initializing ARCAAI Agentic SDK', expect.any(Object)));
    expect(createSDKLogger).not.toHaveBeenCalled();
    seen!.warn('from-hook');
    expect(host.warn).toHaveBeenCalledWith('from-hook', expect.any(Object));
  });
});

describe('AgenticProvider — global capture default (OD-5)', () => {
  it('does not capture the host page errors unless logging.capture.globalErrors is set', async () => {
    const host = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    render(
      <AgenticProvider config={{ ...baseConfig, logger: host }}>
        <Probe />
      </AgenticProvider>,
    );
    await waitFor(() => expect(seen).not.toBeNull());
    window.dispatchEvent(new ErrorEvent('error', { message: 'host-page-error' }));
    expect(host.error).not.toHaveBeenCalledWith('host-page-error', expect.anything());
  });
});

describe('AgenticProvider — OTLP log transport targets the gateway ingest (OD-2c)', () => {
  it('ships an error log to /telemetry/v1/logs with the client credentials', async () => {
    render(
      <AgenticProvider config={{ ...baseConfig, logging: { console: { enabled: false }, otel: { enabled: true } } }}>
        <Probe />
      </AgenticProvider>,
    );
    // Until the mount effect runs the context hands out a bare fallback logger.
    await waitFor(() => expect((seen as unknown as { getTransportNames?: () => string[] })?.getTransportNames?.()).toContain('otel'));
    seen!.error('gateway-bound', { error: { code: 'X' } });
    await seen!.flush();

    const call = mockFetch.mock.calls.find(([url]) => String(url) === 'http://gw.test/api/v1/telemetry/v1/logs');
    expect(call).toBeDefined();
    const init = call![1] as RequestInit & { headers: Record<string, string> };
    expect(init.headers['X-API-Key']).toBe('test-api-key');
    expect(init.headers['X-Tenant-ID']).toBe('test-tenant');
    expect(String(init.body)).toContain('gateway-bound');
  });
});
