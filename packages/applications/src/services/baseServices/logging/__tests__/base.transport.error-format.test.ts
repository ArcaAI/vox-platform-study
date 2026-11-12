/**
 * The JSON `error` object on a log line: the contract's `{ type, message,
 * stack, code?, status?, cause: {...} }` (TASK-1180 renamed `name` to `type`).
 * `code` and `status` separate one 5xx from another (`P2002` from a timeout);
 * and the transport must only ever render the REDACTED cause chain.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LoggingService } from '../logging.service';
import { ConsoleTransport } from '../transports/console.transport';
import type { LogEntry } from '../transports/types';
import { hermeticLoggingEnv } from './hermetic-logging-env';

function lastJsonLine(write: { mock: { calls: unknown[][] } }): Record<string, any> {
  return JSON.parse(String(write.mock.calls.at(-1)?.[0]));
}

function entry(error: unknown): LogEntry {
  return {
    level: 'error',
    message: 'x',
    timestamp: '2026-11-12T10:00:00.000Z',
    logger: 'T',
    serviceName: 'hope-api',
    serviceVersion: '1.0.0',
    environment: 'test',
    error,
  };
}

describe('formatError on the JSON line', () => {
  let stdout: ReturnType<typeof vi.spyOn>;
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...hermeticLoggingEnv(originalEnv), LOG_FORMAT: 'json' };
    stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  const transport = () => new ConsoleTransport({ name: 'console', format: 'json', level: 'trace' });

  it('emits type, code and status when present', () => {
    const err = Object.assign(new Error('unique violation'), { code: 'P2002', status: 409 });

    transport().log(entry(err));

    expect(lastJsonLine(stdout).error).toMatchObject({ type: 'Error', message: 'unique violation', code: 'P2002', status: 409 });
  });

  it('emits statusCode as status', () => {
    transport().log(entry(Object.assign(new Error('nope'), { statusCode: 503 })));

    expect(lastJsonLine(stdout).error.status).toBe(503);
  });

  it('names a subclass by its constructor when it never set name', () => {
    class UpstreamTimeout extends Error {}
    transport().log(entry(new UpstreamTimeout('slow')));

    expect(lastJsonLine(stdout).error.type).toBe('UpstreamTimeout');
  });

  it('renders the cause chain with code/status at each level', () => {
    const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

    transport().log(entry(new Error('upstream failed', { cause })));

    expect(lastJsonLine(stdout).error.cause).toMatchObject({ type: 'Error', message: 'socket hang up', code: 'ECONNRESET' });
  });

  it('does not recurse forever on a self-referencing cause', () => {
    const err = new Error('loop') as Error & { cause?: unknown };
    err.cause = err;

    expect(() => transport().log(entry(err))).not.toThrow();
  });

  it.each([
    ['a string', 'connection refused', { type: 'Error', message: 'connection refused' }],
    ['a number', 42, { type: 'Error', message: '42' }],
    [
      'a plain object',
      { name: 'AxiosError', message: 'timeout', code: 'ECONNABORTED' },
      { type: 'AxiosError', message: 'timeout', code: 'ECONNABORTED' },
    ],
  ])('renders %s passed as error as a structured error', (_label, value, expected) => {
    transport().log(entry(value));

    expect(lastJsonLine(stdout).error).toEqual(expected);
  });

  it('through the service, a PHI-bearing cause never reaches the line un-redacted', () => {
    const service = new LoggingService();
    const cause = Object.assign(new Error('lookup failed for jane.doe@example.com'), { patientName: 'Jane Doe' });

    service.error('write failed', new Error('outer', { cause }));

    const raw = String(stdout.mock.calls.at(-1)?.[0]);
    expect(raw).not.toContain('Jane Doe');
    expect(raw).not.toContain('jane.doe@example.com');
    expect(JSON.parse(raw).error.cause.message).toContain('[REDACTED-EMAIL]');
  });
});
