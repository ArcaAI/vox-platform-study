import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkLogLine } from '../../../../tests/contracts/log-line.contract';

const APP_ROOT = resolve(__dirname, '../..');

describe('instrumentation hook (BUG-101)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // Next.js ignores a root-level instrumentation file when the app uses `src/`.
  it('lives in src/, where Next.js looks for it when an src/app directory exists', () => {
    expect(existsSync(resolve(APP_ROOT, 'src/app'))).toBe(true);
    expect(existsSync(resolve(APP_ROOT, 'src/instrumentation.ts'))).toBe(true);
    expect(existsSync(resolve(APP_ROOT, 'instrumentation.ts'))).toBe(false);
  });

  const lines: string[] = [];

  async function loadWithSink() {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    lines.length = 0;
    const logger = await import('../server/logger');
    logger.setLogSink((line) => lines.push(line));
    return await import('../instrumentation');
  }

  async function runRegister(origin: string | undefined) {
    vi.stubEnv('CONSOLE_GATEWAY_ORIGIN', origin ?? '');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    const { register } = await loadWithSink();
    register();
    process.emit('SIGTERM');
    await vi.waitFor(() => expect(lines.some((line) => line.includes('Service release registered'))).toBe(true));
    return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  it('logs the browser gateway origin at startup as an info contract line', async () => {
    const parsed = await runRegister('http://192.168.112.6:32458');
    const line = parsed.find((entry) => entry.message === 'Browser gateway origin resolved');
    expect(line).toMatchObject({ level: 'info', gatewayOrigin: 'http://192.168.112.6:32458', service: 'hope-admin-console' });
    for (const raw of lines) expect(checkLogLine(raw)).toEqual([]);
  });

  it('logs same-origin when no origin is configured', async () => {
    const parsed = await runRegister(undefined);
    expect(parsed.find((entry) => entry.message === 'Browser gateway origin resolved')).toMatchObject({ gatewayOrigin: 'same-origin' });
  });

  it('writes nothing to the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await runRegister('http://x.test');
    expect(warn).not.toHaveBeenCalled();
  });

  describe('service-release registration logs state changes only (FE-9)', () => {
    it('a persistent 401 is ONE warn line, not one per heartbeat; recovery is one info line', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));
      const mod = await loadWithSink();
      await mod.registerOnce();
      await mod.registerOnce();
      await mod.registerOnce();
      const rejected = lines.map((l) => JSON.parse(l)).filter((l) => l.message === 'Service release registration rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toMatchObject({ level: 'warn', status: 401 });

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));
      await mod.registerOnce();
      await mod.registerOnce();
      const recovered = lines.map((l) => JSON.parse(l)).filter((l) => l.message === 'Service release registered');
      expect(recovered).toHaveLength(1);
    });

    it('a network failure never logs the error message', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED secret-host')));
      const mod = await loadWithSink();
      await mod.registerOnce();
      await mod.registerOnce();
      const failed = lines.filter((l) => JSON.parse(l).message === 'Service release registration failed');
      expect(failed).toHaveLength(1);
      expect(JSON.parse(failed[0]!)).toMatchObject({ level: 'warn', error: { type: 'Error' } });
      expect(lines.join('\n')).not.toContain('secret-host');
    });
  });

  describe('onRequestError (FE-1)', () => {
    it('logs one error line with digest, route and requestId, and never the message', async () => {
      const mod = await loadWithSink();
      const error = Object.assign(new Error('patient Jane Doe has diabetes'), { digest: 'abc123' });
      await mod.onRequestError(
        error,
        { path: '/admin/agents/123e4567-e89b-12d3-a456-426614174000', method: 'GET', headers: { 'x-request-id': 'req-9' } },
        { routerKind: 'App Router', routePath: '/admin/agents/[id]', routeType: 'render', renderSource: 'react-server-components' },
      );
      expect(lines).toHaveLength(1);
      expect(checkLogLine(lines[0]!)).toEqual([]);
      expect(JSON.parse(lines[0]!)).toMatchObject({
        level: 'error',
        route: '/admin/agents/[id]',
        method: 'GET',
        routeType: 'render',
        requestId: 'req-9',
        error: { type: 'Error', code: 'abc123' },
      });
      expect(lines[0]).not.toContain('Jane Doe');
      expect(lines[0]).not.toContain('123e4567');
    });

    it('ignores a malformed request id', async () => {
      const mod = await loadWithSink();
      await mod.onRequestError(new Error('x'), { path: '/', method: 'GET', headers: { 'x-request-id': 'bad id with spaces' } }, { routerKind: 'App Router', routePath: '/', routeType: 'route' });
      expect(JSON.parse(lines[0]!).requestId).toBeUndefined();
    });
  });
});
