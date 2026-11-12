/**
 * ConsoleTransport — the gateway's only log transport (TASK-1180 CP-1).
 *
 * Every level goes to STDOUT (the contract: an app writes to stdout and
 * nothing else). `json` writes the contract line; `pretty` is for a person.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsoleTransport, createConsoleTransport } from '../transports/console.transport';
import type { LogEntry, LogLevel } from '../transports/types';

const ANSI = /\x1b\[\d+m/;

function entry(overrides: Partial<LogEntry> = {}): LogEntry {
  return {
    level: 'info',
    message: 'Test message',
    timestamp: '2024-01-15T10:30:45.123Z',
    logger: 'TestLogger',
    serviceName: 'hope-api',
    serviceVersion: '1.0.0',
    environment: 'test',
    ...overrides,
  };
}

describe('ConsoleTransport', () => {
  let stdout: ReturnType<typeof vi.spyOn>;
  let stderr: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const written = () => String(stdout.mock.calls.at(-1)?.[0]);

  describe('routing', () => {
    it.each<LogLevel>(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])('writes %s to stdout, never stderr', (level) => {
      new ConsoleTransport({ name: 'console', format: 'json' }).log(entry({ level }));
      expect(stdout).toHaveBeenCalledTimes(1);
      expect(stderr).not.toHaveBeenCalled();
    });

    it('does not log below its minimum level', () => {
      new ConsoleTransport({ name: 'console', format: 'json', level: 'warn' }).log(entry({ level: 'info' }));
      expect(stdout).not.toHaveBeenCalled();
    });

    it('ends every line with exactly one newline', () => {
      new ConsoleTransport({ name: 'console', format: 'json' }).log(entry());
      expect(written().endsWith('\n')).toBe(true);
      expect(written().trimEnd().includes('\n')).toBe(false);
    });

    it('defaults to json', () => {
      new ConsoleTransport({ name: 'console' }).log(entry());
      expect(() => JSON.parse(written())).not.toThrow();
    });
  });

  describe('json format', () => {
    it('writes the contract keys', () => {
      new ConsoleTransport({ name: 'console', format: 'json' }).log(
        entry({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), requestId: 'req-1', tenantId: 't-1', userId: 'u-1', meta: { durationMs: 5 } }),
      );
      expect(JSON.parse(written())).toEqual({
        timestamp: '2024-01-15T10:30:45.123Z',
        level: 'info',
        message: 'Test message',
        service: 'hope-api',
        version: '1.0.0',
        env: 'test',
        logger: 'TestLogger',
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
        requestId: 'req-1',
        tenantId: 't-1',
        userId: 'u-1',
        durationMs: 5,
      });
    });

    it('never writes ANSI escapes', () => {
      new ConsoleTransport({ name: 'console', format: 'json', colorize: true }).log(entry());
      expect(written()).not.toMatch(ANSI);
    });

    it('writes the error as an object with a type', () => {
      new ConsoleTransport({ name: 'console', format: 'json' }).log(entry({ level: 'error', error: new RangeError('bad') }));
      expect(JSON.parse(written()).error).toMatchObject({ type: 'RangeError', message: 'bad' });
    });
  });

  describe('pretty format', () => {
    const pretty = (colorize = false) => new ConsoleTransport({ name: 'console', format: 'pretty', colorize });

    it('shows time, level, logger and message', () => {
      pretty().log(entry());
      expect(written()).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3} INFO  \[TestLogger\] Test message/);
    });

    it('shows short request and trace ids', () => {
      pretty().log(entry({ requestId: 'abcdefgh-1234', traceId: '1234567890abcdef' }));
      expect(written()).toContain('req=abcdefgh');
      expect(written()).toContain('trace=12345678');
    });

    it('shows meta as key=value pairs, skipping empty values', () => {
      pretty().log(entry({ meta: { userId: 'u1', n: 3, nested: { a: 1 }, empty: '', nil: null } }));
      expect(written()).toContain('{ userId=u1, n=3, nested={"a":1} }');
    });

    it('shows the error and its frames', () => {
      const err = new Error('boom');
      err.stack = 'Error: boom\n    at a (x.ts:1:1)';
      pretty().log(entry({ level: 'error', error: err }));
      expect(written()).toContain('Error: boom');
      expect(written()).toContain('at a (x.ts:1:1)');
    });

    it('colours only when asked', () => {
      pretty(true).log(entry({ level: 'warn' }));
      expect(written()).toMatch(ANSI);
      pretty(false).log(entry({ level: 'warn' }));
      expect(written()).not.toMatch(ANSI);
    });

    it('survives an unparseable timestamp and unserializable meta', () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      expect(() => pretty().log(entry({ timestamp: 'nope', meta: { circular } }))).not.toThrow();
      expect(written()).toContain('nope');
    });
  });

  describe('createConsoleTransport', () => {
    it('creates an enabled console transport', () => {
      const t = createConsoleTransport({ format: 'pretty' });
      expect(t.name).toBe('console');
      expect(t.enabled).toBe(true);
    });
  });
});
