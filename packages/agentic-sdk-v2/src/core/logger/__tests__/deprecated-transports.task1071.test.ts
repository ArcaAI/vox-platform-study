/**
 * TASK-1071 OD-4 — Highlight.io, Microsoft Clarity and direct-Loki transports are DEPRECATED.
 *
 * They keep working for one release, and each says so exactly once per page: a warning per
 * construction would flood the console of every provider re-mount (React Strict Mode mounts
 * twice), and silence would let the removal arrive unannounced.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  vi.resetModules();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

function deprecationWarnings(name: string): unknown[][] {
  return warn.mock.calls.filter((args) => typeof args[0] === 'string' && args[0].includes(name) && /deprecated/i.test(args[0]));
}

describe('deprecated transports warn once', () => {
  it('HighlightTransport', async () => {
    const { HighlightTransport } = await import('../transports/highlight.transport.js');
    new HighlightTransport({ enabled: true, projectId: 'p' });
    new HighlightTransport({ enabled: true, projectId: 'p' });
    expect(deprecationWarnings('HighlightTransport')).toHaveLength(1);
    expect(String(deprecationWarnings('HighlightTransport')[0][0])).toMatch(/telemetry\/v1\/logs|otel/i);
  });

  it('ClarityTransport', async () => {
    const { ClarityTransport } = await import('../transports/clarity.transport.js');
    new ClarityTransport({ projectId: 'p' });
    new ClarityTransport({ projectId: 'p' });
    expect(deprecationWarnings('ClarityTransport')).toHaveLength(1);
  });

  it('LokiTransport', async () => {
    const { LokiTransport } = await import('../transports/loki.transport.js');
    new LokiTransport({ enabled: true, url: 'http://loki:3100' });
    new LokiTransport({ enabled: true, url: 'http://loki:3100' });
    expect(deprecationWarnings('LokiTransport')).toHaveLength(1);
  });

  it('the OTel and console transports are NOT deprecated', async () => {
    const { OTelTransport } = await import('../transports/otel.transport.js');
    const { ConsoleTransport } = await import('../transports/console.transport.js');
    new OTelTransport({ enabled: true, endpoint: 'http://c:4318' });
    new ConsoleTransport({ enabled: true });
    expect(warn.mock.calls.filter((a) => /deprecated/i.test(String(a[0])))).toHaveLength(0);
  });
});
