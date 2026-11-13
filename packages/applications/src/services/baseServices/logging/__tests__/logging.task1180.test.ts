/**
 * TASK-1180 — gateway logger behaviours: the Nest argument contract (TS-4),
 * level validation and per-logger thresholds (TS-1), a payload with no
 * message (TS-5), the credential keys and suffix rule (TS-6), the bound
 * `agentSlug` (TS-15) and the `LOG_FORMAT` default.
 */
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withLogContext } from '../ambient-context';
import { LoggingService } from '../logging.service';
import { redactValue, REDACTED_VALUE } from '../redactor';
import type { ILogTransport, LogEntry, TransportState } from '../transports/types';
import { hermeticLoggingEnv } from './hermetic-logging-env';

class RecordingTransport implements ILogTransport {
  public logs: LogEntry[] = [];
  public readonly name = 'recording';
  public readonly config = { name: 'recording', enabled: true };
  get state(): TransportState {
    return 'running';
  }
  async initialize(): Promise<void> {}
  log(entry: LogEntry): void {
    this.logs.push(entry);
  }
  async flush(): Promise<void> {}
  async shutdown(): Promise<void> {}
  shouldLog(): boolean {
    return true;
  }
}

const originalEnv = process.env;
let service: LoggingService;
let t: RecordingTransport;

beforeEach(() => {
  process.env = { ...hermeticLoggingEnv(originalEnv), LOG_FORMAT: 'json', LOG_LEVEL: 'trace' };
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  service = new LoggingService();
  t = new RecordingTransport();
  service.addTransport(t);
});

afterEach(() => {
  Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose', 'fatal']);
  process.env = originalEnv;
  vi.restoreAllMocks();
});

describe("TS-4 — Nest's (message, ...optionalParams) contract, through a real Logger", () => {
  beforeEach(() => {
    Logger.overrideLogger(service);
  });

  it("log('m') keeps the Logger's context as the logger name", () => {
    new Logger('X').log('started');
    expect(t.logs[0]).toMatchObject({ level: 'info', message: 'started', logger: 'X' });
  });

  it("log('m', meta) keeps the meta AND the context", () => {
    new Logger('X').log('started', { port: 8868 });
    expect(t.logs[0]).toMatchObject({ logger: 'X', meta: { port: 8868 } });
  });

  it("error('m') keeps the context (Nest pads with undefined)", () => {
    new Logger('X').error('boom');
    expect(t.logs[0]).toMatchObject({ level: 'error', logger: 'X' });
  });

  it("error('m', err.stack) renders the stack as the error, not as the context", () => {
    const err = new Error('boom');
    new Logger('X').error('Handler failed', err.stack);
    const entry = t.logs[0];
    expect(entry.logger).toBe('X');
    expect((entry.error as Error).stack).toBe(err.stack);
  });

  it("error('m', err) carries the Error", () => {
    const err = new TypeError('bad');
    new Logger('X').error('Handler failed', err);
    expect(t.logs[0]).toMatchObject({ logger: 'X', error: err });
  });

  it('warn({ message, ...fields }) splits the payload', () => {
    new Logger('X').warn({ message: 'Degraded', reason: 'slow' });
    expect(t.logs[0]).toMatchObject({ level: 'warn', message: 'Degraded', logger: 'X', meta: { reason: 'slow' } });
  });

  it('the static Logger with an explicit context', () => {
    Logger.log('hello', 'Bootstrap');
    expect(t.logs[0]).toMatchObject({ message: 'hello', logger: 'Bootstrap' });
  });
});

describe('TS-1 — level validation and per-logger thresholds', () => {
  it.each(['WARN', 'verbose', 'loud', ''])('setLevel(%j) keeps the previous level and warns once', (bad) => {
    service.setLevel('warn');
    t.logs = [];
    expect(service.setLevel(bad)).toBe(false);
    expect(service.getLevel()).toBe('warn');
    expect(t.logs).toHaveLength(1);
    expect(t.logs[0]).toMatchObject({ level: 'warn', message: 'Invalid log level ignored', meta: { logLevel: bad, keptLevel: 'warn' } });
    service.fatal('still alive');
    expect(t.logs.at(-1)?.message).toBe('still alive');
  });

  it('accepts each of the six contract levels', () => {
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) {
      expect(service.setLevel(level)).toBe(true);
      expect(service.getLevel()).toBe(level);
    }
  });

  it('a bootstrap LOG_LEVEL that is not a contract level falls back to info with one warn', () => {
    process.env.LOG_LEVEL = 'LOUD';
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => {
      chunks.push(String(c));
      return true;
    });
    const fresh = new LoggingService();
    expect(fresh.getLevel()).toBe('info');
    expect(chunks.filter((c) => c.includes('Invalid LOG_LEVEL ignored'))).toHaveLength(1);
  });

  it('a per-logger threshold raises one area without changing the root', () => {
    service.setLevel('info');
    service.setLoggerLevels({ SttWsGateway: 'debug' });
    t.logs = [];
    service.debug('frame', undefined, 'SttWsGateway');
    service.debug('other', undefined, 'AuthService');
    expect(t.logs.map((e) => e.message)).toEqual(['frame']);
  });

  it('the longest matching prefix wins, and can lower a logger below the root', () => {
    service.setLevel('debug');
    service.setLoggerLevels({ prisma: 'warn', Stt: 'info', SttWs: 'trace' });
    t.logs = [];
    service.info('q', undefined, 'prisma');
    service.debug('a', undefined, 'SttService');
    service.verbose('b', undefined, 'SttWsGateway');
    expect(t.logs.map((e) => e.message)).toEqual(['b']);
    expect(service.getLoggerLevels()).toEqual({ prisma: 'warn', Stt: 'info', SttWs: 'trace' });
  });

  // Nest writes one info line per module and per route at boot (~1,500 per gateway start on dev:
  // RouterExplorer 922, InstanceLoader 402, RoutesResolver 170). Wiring detail, so it is debug;
  // a `logLevels` override still brings it back for an investigation.
  it("Nest's boot wiring lines are debug, not info", () => {
    service.setLevel('info');
    t.logs = [];
    service.log('Mapped {/api/v1/x, GET} route', 'RouterExplorer');
    service.log('AppModule dependencies initialized', 'InstanceLoader');
    service.log('AppController {/api/v1}:', 'RoutesResolver');
    service.log('Nest application successfully started', 'NestApplication');
    expect(t.logs.map((e) => e.message)).toEqual(['Nest application successfully started']);

    service.setLoggerLevels({ RouterExplorer: 'debug' });
    service.log('Mapped {/api/v1/y, GET} route', 'RouterExplorer');
    expect(t.logs.at(-1)?.message).toBe('Mapped {/api/v1/y, GET} route');
  });

  it('a child logger is gated by its own name', () => {
    service.setLevel('warn');
    service.setLoggerLevels({ Child: 'debug' });
    t.logs = [];
    service.child('ChildService').debug('visible');
    service.child('Other').debug('hidden');
    expect(t.logs.map((e) => e.message)).toEqual(['visible']);
  });

  it('invalid entries are skipped with one warn; valid ones still apply', () => {
    service.setLevel('info');
    t.logs = [];
    expect(service.setLoggerLevels({ A: 'debug', B: 'LOUD', '': 'debug' })).toBe(false);
    expect(t.logs).toHaveLength(1);
    expect(t.logs[0]).toMatchObject({ level: 'warn', meta: { loggers: ['B', ''] } });
    expect(service.getLoggerLevels()).toEqual({ A: 'debug' });
  });
});

describe('TS-5 — an object with no message is meta, never stringified into the message', () => {
  it('redacts a PHI key in a message-less payload', () => {
    (service.warn as (m: unknown) => void)({ patientName: 'Jane Doe', count: 2 });
    const entry = t.logs[0];
    expect(entry.message).toBe('(no message)');
    expect(entry.message).not.toContain('Jane');
    expect(entry.meta).toEqual({ patientName: REDACTED_VALUE, count: 2 });
  });
});

describe('TS-6 — credential keys and the *token/*secret/*signature suffix rule', () => {
  it.each(['x-internal-service-key', 'x-service-account-token', 'x-hope-webhook-signature', 'x-hope-run-key', 'clientSecret', 'serviceToken'])(
    'blanks %s',
    (key) => {
      expect(redactValue({ [key]: 'v' })).toEqual({ [key]: REDACTED_VALUE });
    },
  );

  it.each(['idToken', 'webhookSecret', 'requestSignature', 'next_page_token', 'X-Upstream-Secret'])('blanks the suffix match %s', (key) => {
    expect(redactValue({ [key]: 'abc' })).toEqual({ [key]: REDACTED_VALUE });
  });

  it('does not over-match counters and fields that merely start with token', () => {
    const counters = { tokenCount: 12, tokensUsed: 40, promptToken: 512, maxToken: 4096, inputTokens: 9, secretRef: 'vault://x' };
    expect(redactValue(counters)).toBe(counters);
  });
});

describe('TS-15 — agentSlug bound for the duration of an invocation', () => {
  it('lines written inside withLogContext carry agentSlug; lines after do not', async () => {
    await withLogContext({ agentSlug: 'note-writer' }, async () => {
      await Promise.resolve();
      service.info('Agent invocation served', undefined, 'AgentInvocationService');
    });
    service.info('after', undefined, 'X');
    expect(t.logs[0].agentSlug).toBe('note-writer');
    expect(t.logs[1].agentSlug).toBeUndefined();
  });

  it('an explicit agentSlug wins over the bound one', () => {
    withLogContext({ agentSlug: 'outer' }, () => service.info('x', { agentSlug: 'inner' }, 'X'));
    expect(t.logs[0].agentSlug).toBe('inner');
  });
});

describe('LOG_FORMAT', () => {
  function firstWrite(env: Record<string, string | undefined>, isTTY: boolean): string {
    process.env = { ...hermeticLoggingEnv(originalEnv), ...env };
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => {
      chunks.push(String(c));
      return true;
    });
    const desc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { value: isTTY, configurable: true });
    try {
      new LoggingService().info('hello', undefined, 'X');
    } finally {
      if (desc) Object.defineProperty(process.stdout, 'isTTY', desc);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
    return chunks[0];
  }

  it('defaults to json when stdout is not a terminal', () => {
    expect(() => JSON.parse(firstWrite({}, false))).not.toThrow();
  });

  it('defaults to pretty on a terminal', () => {
    expect(() => JSON.parse(firstWrite({}, true))).toThrow();
  });

  it('an explicit LOG_FORMAT wins either way', () => {
    expect(() => JSON.parse(firstWrite({ LOG_FORMAT: 'json' }, true))).not.toThrow();
    expect(() => JSON.parse(firstWrite({ LOG_FORMAT: 'pretty' }, false))).toThrow();
  });
});
