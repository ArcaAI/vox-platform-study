/**
 * TASK-1180 — the gateway's rendered lines satisfy the frozen log-line contract.
 *
 * Every case renders a REAL line through `LoggingService` and its console
 * transport (the only transport), captures what reached stdout, and runs the
 * reference checker `checkLogLine` from `tests/contracts/log-line.contract.ts`
 * over it. The checker is the same one the fixture-parity suite runs, so this
 * file cannot pass on a line the Python checker would reject.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkLogLine, LOG_LINE_FIXTURE } from '../../../../../../../tests/contracts/log-line.contract';
import { LoggingService } from '../logging.service';
import { hermeticLoggingEnv } from './hermetic-logging-env';

function captureStdout(): { lines: () => string[]; restore: () => void } {
  const chunks: string[] = [];
  const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  });
  const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    chunks.push(`STDERR:${String(chunk)}`);
    return true;
  });
  return {
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter((l) => l.length > 0),
    restore: () => {
      out.mockRestore();
      err.mockRestore();
    },
  };
}

describe('LoggingService renders contract lines (TASK-1180)', () => {
  const originalEnv = process.env;
  let capture: ReturnType<typeof captureStdout>;

  beforeEach(() => {
    process.env = {
      ...hermeticLoggingEnv(originalEnv),
      LOG_FORMAT: 'json',
      LOG_LEVEL: 'trace',
      OTEL_SERVICE_NAME: 'hope-api',
      SERVICE_VERSION: '2.3.0',
      DEPLOYMENT_ENVIRONMENT: 'dev',
    };
    capture = captureStdout();
  });

  afterEach(() => {
    capture.restore();
    process.env = originalEnv;
  });

  function onlyLine(): Record<string, unknown> & { raw: string } {
    const lines = capture.lines();
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith('STDERR:')).toBe(false);
    expect(checkLogLine(lines[0])).toEqual([]);
    return { ...(JSON.parse(lines[0]) as Record<string, unknown>), raw: lines[0] };
  }

  it('an info line carries every required key and no legacy key', () => {
    new LoggingService().info('Request completed', { route: '/api/v1/x/:id', statusCode: 200 }, 'ContextInterceptor');

    const line = onlyLine();
    expect(line).toMatchObject({
      level: 'info',
      message: 'Request completed',
      service: 'hope-api',
      version: '2.3.0',
      env: 'dev',
      logger: 'ContextInterceptor',
      route: '/api/v1/x/:id',
      statusCode: 200,
    });
    expect(line).not.toHaveProperty('context');
    expect(line).not.toHaveProperty('timestampMs');
  });

  it('a line with no context still names a logger', () => {
    new LoggingService().warn('Something degraded');
    expect(typeof onlyLine().logger).toBe('string');
  });

  it('an error with a cause renders as error: {type, message, stack, code?, cause}', () => {
    const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const err = new TypeError('upstream failed', { cause });

    new LoggingService().error('Job failed', { error: err }, 'JobContext');

    const error = onlyLine().error as Record<string, unknown>;
    expect(error.type).toBe('TypeError');
    expect(error.message).toBe('upstream failed');
    expect(typeof error.stack).toBe('string');
    expect(error.cause).toMatchObject({ type: 'Error', message: 'socket hang up', code: 'ECONNRESET' });
  });

  it('an error passed as a bare string still renders as a structured error', () => {
    new LoggingService().warn('Lookup failed', { error: 'connection refused' }, 'X');
    expect(onlyLine().error).toEqual({ type: 'Error', message: 'connection refused' });
  });

  it('caps an oversize line at maxLineBytes, truncating strings and the stack first', () => {
    const err = new Error('deep failure');
    err.stack = `Error: deep failure\n${'    at frame (file.js:1:1)\n'.repeat(5000)}`;

    new LoggingService().error('Job failed', { error: err, blob: 'a'.repeat(1024 * 1024) }, 'JobContext');

    const line = onlyLine();
    expect(Buffer.byteLength(line.raw, 'utf8')).toBeLessThanOrEqual(LOG_LINE_FIXTURE.maxLineBytes);
    expect(line.truncated).toBe(true);
    expect((line.error as Record<string, unknown>).type).toBe('Error');
  });

  it('never loses a line to circular or BigInt meta', () => {
    const circular: Record<string, unknown> = { id: 'a' };
    circular.self = circular;

    new LoggingService().info('Graph built', { graph: circular, count: 10n }, 'X');

    const line = onlyLine();
    expect(line.count).toBe('10');
    expect((line.graph as Record<string, unknown>).self).toBe('[Circular]');
  });

  it('drops forbidden content keys and renames legacy keys so the line stays valid', () => {
    new LoggingService().info('Call made', { text: 'patient says', body: { a: 1 }, context: 'legacy', event: 'x.y' }, 'X');

    const line = onlyLine();
    expect(line).not.toHaveProperty('text');
    expect(line).not.toHaveProperty('body');
    expect(line.logger).toBe('X');
    expect(line.payload_context).toBe('legacy');
    expect(line.payload_event).toBe('x.y');
  });

  it('writes every level, error and fatal included, to stdout', () => {
    const logger = new LoggingService();
    logger.error('e', undefined, 'X');
    logger.fatal('f', undefined, 'X');
    const lines = capture.lines();
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l.startsWith('STDERR:')).toBe(false);
      expect(checkLogLine(l)).toEqual([]);
    }
  });
});
