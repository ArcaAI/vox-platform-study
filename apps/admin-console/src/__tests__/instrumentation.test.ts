import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

  async function runRegister(origin: string | undefined) {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('CONSOLE_GATEWAY_ORIGIN', origin ?? '');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { register } = await import('../instrumentation');
    register();
    process.emit('SIGTERM');
    return warn.mock.calls.map((call) => call.join(' '));
  }

  it('logs the browser gateway origin at startup', async () => {
    const lines = await runRegister('http://192.168.112.6:32458');
    expect(lines).toContain('[admin-console] browser gateway origin: http://192.168.112.6:32458');
  });

  it('logs same-origin when no origin is configured', async () => {
    const lines = await runRegister(undefined);
    expect(lines.some((line) => line.includes('same-origin (CONSOLE_GATEWAY_ORIGIN not set)'))).toBe(true);
  });
});
