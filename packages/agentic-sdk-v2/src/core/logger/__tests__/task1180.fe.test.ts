/**
 * TASK-1180 FE-3 / FE-6 / FE-7 — browser SDK logging defaults.
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSDKLogger } from '../SDKLogger';
import { redactPHI, redactText, PHI_KEYS } from '../redactor';
import { reportInternalError, setInternalErrorHandler } from '../internalError';

describe('FE-3 console transport default level', () => {
  let spies: Record<'info' | 'warn' | 'error' | 'debug', ReturnType<typeof vi.spyOn>>;
  beforeEach(() => {
    spies = {
      info: vi.spyOn(console, 'info').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      debug: vi.spyOn(console, 'debug').mockImplementation(() => {}),
    };
  });
  afterEach(() => vi.restoreAllMocks());

  it('development: info is silent, warn is printed', () => {
    const logger = createSDKLogger({ environment: 'development' });
    logger.info('hello');
    logger.warn('careful');
    expect(spies.info).not.toHaveBeenCalled();
    expect(spies.warn).toHaveBeenCalledTimes(1);
  });

  it('undeclared environment behaves as development', () => {
    const logger = createSDKLogger({ environment: undefined as unknown as string });
    logger.info('hello');
    expect(spies.info).not.toHaveBeenCalled();
  });

  it('production: console transport is silent even for errors', () => {
    const logger = createSDKLogger({ environment: 'production' });
    logger.warn('careful');
    logger.error('boom');
    expect(spies.warn).not.toHaveBeenCalled();
    expect(spies.error).not.toHaveBeenCalled();
    expect(logger.getTransportNames()).not.toContain('console');
  });

  it('opt-in: console.level info prints info', () => {
    const logger = createSDKLogger({ environment: 'development', console: { enabled: true, level: 'info' } });
    logger.info('hello');
    expect(spies.info).toHaveBeenCalledTimes(1);
  });
});

describe('FE-6 redaction', () => {
  it('redacts text, content and utterance keys', () => {
    for (const key of ['text', 'content', 'utterance']) expect(PHI_KEYS).toContain(key);
    const out = redactPHI({ text: 'chest pain', content: 'x', utterance: 'y', ok: 1 }) as Record<string, unknown>;
    expect(out).toEqual({ text: '[REDACTED]', content: '[REDACTED]', utterance: '[REDACTED]', ok: 1 });
  });

  it('scrubs identifier shapes out of Error.message', () => {
    const err = new Error('bad input for jane@example.com id 123e4567-e89b-12d3-a456-426614174000 phone 0412345678 code 404');
    const out = redactPHI(err) as { message: string };
    expect(out.message).not.toContain('jane@example.com');
    expect(out.message).not.toContain('123e4567');
    expect(out.message).not.toContain('0412345678');
    expect(out.message).toContain('404');
    expect(redactText('status 500')).toBe('status 500');
  });
});

describe('FE-7 onInternalError', () => {
  afterEach(() => {
    setInternalErrorHandler(undefined);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('routes to the override and never to console', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handler = vi.fn();
    setInternalErrorHandler(handler);
    reportInternalError('LokiTransport', 'Flush error', new Error('x'));
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ scope: 'LokiTransport', message: 'Flush error' }));
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back to console outside production', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reportInternalError('LokiTransport', 'Flush error', new Error('x'));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('is silent in production without an override', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportInternalError('LokiTransport', 'Flush error', new Error('x'));
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('a throwing handler never escapes', () => {
    setInternalErrorHandler(() => {
      throw new Error('handler broke');
    });
    expect(() => reportInternalError('X', 'y')).not.toThrow();
  });
});
