/**
 * TASK-1071 OD-6 — a host-injected logger.
 *
 * The contract shape is `{ debug, info, warn, error }(msg, fields?)` — what pino, console and
 * most app loggers already are. `toSDKLogger` lifts it to the SDK's richer `ISDKLogger`
 * (child loggers, correlation, timers) without the host having to implement any of that, and
 * a full `ISDKLogger` passes through untouched.
 */
import { describe, it, expect, vi } from 'vitest';
import { toSDKLogger, isFullSDKLogger } from '../hostLogger';
import { createSDKLogger } from '../SDKLogger';

function hostLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe('toSDKLogger', () => {
  it('passes a full ISDKLogger through unchanged', () => {
    const full = createSDKLogger({ console: { enabled: false }, level: 'info' });
    expect(isFullSDKLogger(full)).toBe(true);
    expect(toSDKLogger(full)).toBe(full);
  });

  it('forwards each level as (msg, fields) and maps fatal → error, trace → debug', () => {
    const host = hostLogger();
    const logger = toSDKLogger(host);
    logger.info('hello', { operation: 'op' });
    logger.fatal('dead');
    logger.trace('fine');
    expect(host.info).toHaveBeenCalledWith('hello', expect.objectContaining({ operation: 'op' }));
    expect(host.error).toHaveBeenCalledWith('dead', expect.any(Object));
    expect(host.debug).toHaveBeenCalledWith('fine', expect.any(Object));
  });

  it('carries child context and withMeta fields on every line', () => {
    const host = hostLogger();
    const logger = toSDKLogger(host).child('AgenticClient').withMeta({ component: 'X' });
    logger.warn('careful');
    expect(host.warn).toHaveBeenCalledWith('careful', expect.objectContaining({ logger: 'AgenticClient', component: 'X' }));
  });

  it('redacts PHI keys before the host sees them', () => {
    const host = hostLogger();
    toSDKLogger(host).error('failed', { attributes: { patientName: 'Jane Roe', transcript: 'secret words', status: 500 } });
    const fields = host.error.mock.calls[0][1] as { attributes: Record<string, unknown> };
    expect(JSON.stringify(fields)).not.toContain('Jane Roe');
    expect(JSON.stringify(fields)).not.toContain('secret words');
    expect(fields.attributes.status).toBe(500);
  });

  it('turns an Error argument into a name/message field', () => {
    const host = hostLogger();
    toSDKLogger(host).error('boom', new TypeError('bad'));
    expect(host.error).toHaveBeenCalledWith(
      'boom',
      expect.objectContaining({ error: expect.objectContaining({ name: 'TypeError', message: 'bad' }) }),
    );
  });

  it('implements the rest of ISDKLogger without the host doing anything', async () => {
    const host = hostLogger();
    const logger = toSDKLogger(host);
    expect(logger.getCorrelationId()).toBeUndefined();
    logger.setCorrelationId('c-1');
    expect(logger.getCorrelationId()).toBe('c-1');
    expect(typeof logger.generateCorrelationId()).toBe('string');
    const timer = logger.startOperation('load');
    timer.end(true);
    expect(host.debug).toHaveBeenCalledWith(expect.stringContaining('load'), expect.objectContaining({ operation: 'load', success: true }));
    logger.http('GET /x 200', { statusCode: 200 });
    await expect(logger.flush()).resolves.toBeUndefined();
    logger.setLevel('warn');
    expect(logger.getLevel()).toBe('warn');
    logger.info('dropped');
    expect(host.info).not.toHaveBeenCalledWith('dropped', expect.anything());
  });

  it('never lets a throwing host logger break the SDK', () => {
    const logger = toSDKLogger({
      debug: () => {
        throw new Error('x');
      },
      info: () => {
        throw new Error('x');
      },
      warn: () => {
        throw new Error('x');
      },
      error: () => {
        throw new Error('x');
      },
    });
    expect(() => logger.error('e')).not.toThrow();
  });
});
