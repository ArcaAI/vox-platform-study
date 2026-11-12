/**
 * The contract the log pipeline reads the gateway's stdout with.
 *
 * TASK-1180 updated this to the frozen log-line contract
 * (`docs/operations/observability/log-line-contract.md`): `context` became
 * `logger`, `timestampMs` is gone, and the `LOG_CONSOLE_*` knobs became one
 * `LOG_FORMAT=json|pretty`. Every line is also checked against the reference
 * checker in `log-line-contract.emitter.test.ts`.
 *
 * Measured in `hope-v2-dev` on 2026-09-19, over 30 minutes: 4,821 of 4,846
 * gateway lines carried `detected_level=unknown`, and the 22 Loki DID label
 * `error` were mislabelled — Loki had matched the word "error" inside the
 * payload of lines whose real level was `warn`. Every Python service, on the
 * same cluster and through the same Alloy pipeline, parsed cleanly.
 *
 * Three separate causes, all pinned here:
 *
 *   1. the console transport chose pretty+ANSI whenever `NODE_ENV=development`,
 *      which is exactly what the dev cluster sets — "development" is not the
 *      same question as "a human is watching this stream";
 *   2. the JSON shape it would have emitted used `msg` / `time` / `trace_id`,
 *      none of which match what the fleet's other services emit or what
 *      Grafana's Loki->Tempo derived field looks for (`"traceId":"..."`);
 *   3. NestJS's `Logger.log({ message, ...fields })` arrived as an OBJECT and
 *      was `JSON.stringify`-ed into the message string, so even in JSON mode
 *      every field would have been a string inside a string.
 */

import { ConsoleTransport } from '../transports/console.transport';
import { LoggingService } from '../logging.service';
import type { LogEntry } from '../transports/types';
import { hermeticLoggingEnv } from './hermetic-logging-env';

const ANSI = /\[\d+m/;

function entryOf(overrides: Partial<LogEntry> = {}): LogEntry {
  return {
    level: 'info',
    message: 'Request completed',
    timestamp: '2026-09-19T18:22:08.883Z',
    logger: 'ContextInterceptor',
    serviceName: 'api',
    serviceVersion: '1.0.0',
    environment: 'dev',
    ...overrides,
  } as LogEntry;
}

function captureStdout(fn: () => void): string {
  const written: string[] = [];
  const original = process.stdout.write;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- replacing a Node stream method for the duration of one assertion
  (process.stdout as any).write = (chunk: any) => {
    written.push(String(chunk));
    return true;
  };
  try {
    fn();
  } finally {
    process.stdout.write = original;
  }
  return written.join('');
}

describe('Loki line contract', () => {
  describe('the emitted line', () => {
    it('is one parseable JSON object, with no ANSI escapes', () => {
      const transport = new ConsoleTransport({ name: 'console', format: 'json' });

      const output = captureStdout(() => transport.log(entryOf()));

      expect(output.endsWith('\n')).toBe(true);
      expect(output.trimEnd()).not.toMatch(ANSI);
      expect(output.trimEnd().includes('\n')).toBe(false);
      expect(() => JSON.parse(output)).not.toThrow();
    });

    it('names the level and the message the way Loki and the fleet do', () => {
      const transport = new ConsoleTransport({ name: 'console', format: 'json' });

      const line = JSON.parse(captureStdout(() => transport.log(entryOf({ level: 'warn' }))));

      // `level` is what Loki 3.x derives `detected_level` from, and lowercase
      // is the value set it recognises.
      expect(line.level).toBe('warn');
      expect(line.message).toBe('Request completed');
      expect(line.timestamp).toBe('2026-09-19T18:22:08.883Z');
      expect(line.logger).toBe('ContextInterceptor');
      expect(line.msg).toBeUndefined();
      expect(line.time).toBeUndefined();
      expect(line.context).toBeUndefined();
      expect(line.timestampMs).toBeUndefined();
    });

    it('carries traceId in the spelling the Grafana derived field matches', () => {
      // `deployment/k8s/base/observability-config.yaml` matches
      // `"traceId"\s*:\s*"(\w+)"` to turn a log line into a trace link.
      // Renaming this key to snake_case silently unlinks logs from traces.
      const transport = new ConsoleTransport({ name: 'console', format: 'json' });

      const raw = captureStdout(() => transport.log(entryOf({ traceId: 'abc123', spanId: 'def456', requestId: 'req-1', tenantId: 't-1' })));

      expect(raw).toMatch(/"traceId":"abc123"/);
      const line = JSON.parse(raw);
      expect(line.spanId).toBe('def456');
      expect(line.requestId).toBe('req-1');
      expect(line.tenantId).toBe('t-1');
      expect(line.trace_id).toBeUndefined();
    });
  });

  describe('format selection', () => {
    const saved = hermeticLoggingEnv();
    const savedTty = process.stdout.isTTY;

    afterEach(() => {
      process.env = { ...saved };
      Object.defineProperty(process.stdout, 'isTTY', { value: savedTty, configurable: true });
    });

    function consoleConfigFor(env: Record<string, string | undefined>, isTTY: boolean) {
      process.env = { ...saved, ...env };
      Object.defineProperty(process.stdout, 'isTTY', { value: isTTY, configurable: true });
      const service = new LoggingService();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- reaching a private field is the point: the transport config is what selects the format
      const transport = (service as any).shared.transports.find((t: any) => t.name === 'console');
      return transport.config as { format?: string; colorize?: boolean };
    }

    it('emits JSON in a container, even when NODE_ENV is development', () => {
      // The dev cluster runs NODE_ENV=development. Nobody reads that stream
      // with their eyes; the pipeline does.
      const config = consoleConfigFor({ NODE_ENV: 'development' }, false);

      expect(config.format).toBe('json');
      expect(config.colorize).toBe(false);
    });

    it('still prints for a human on an attached terminal', () => {
      const config = consoleConfigFor({ NODE_ENV: 'development' }, true);

      expect(config.format).toBe('pretty');
      expect(config.colorize).toBe(true);
    });

    it('lets an operator override either way with LOG_FORMAT', () => {
      expect(consoleConfigFor({ NODE_ENV: 'development', LOG_FORMAT: 'json' }, true).format).toBe('json');
      expect(consoleConfigFor({ NODE_ENV: 'production', LOG_FORMAT: 'pretty' }, false).format).toBe('pretty');
    });
  });

  describe('a NestJS Logger call that passes an object', () => {
    const saved = hermeticLoggingEnv();

    afterEach(() => {
      process.env = { ...saved };
    });

    it('lands as top-level keys, not as JSON inside the message string', () => {
      // `this.logger.log({ message: 'Streaming session finalized', sessionId, reason })`
      // — apps/api/src/modules/streaming/stt-ws.gateway.ts and every other
      // structured call site in the gateway.
      process.env.LOG_FORMAT = 'json';
      const service = new LoggingService();

      const raw = captureStdout(() =>
        service.log({
          message: 'Streaming session finalized',
          sessionId: 's-1',
          reason: 'client_closed',
          traceId: 'abc123',
        }),
      );

      const line = JSON.parse(raw);
      expect(line.message).toBe('Streaming session finalized');
      expect(line.sessionId).toBe('s-1');
      expect(line.reason).toBe('client_closed');
      expect(line.traceId).toBe('abc123');
    });

    it('does the same for warn and error, which reach the service directly', () => {
      process.env.LOG_FORMAT = 'json';
      const service = new LoggingService();

      const raw = captureStdout(() =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- exercising the NestJS LoggerService overload, which is typed as `any`
        (service as any).warn({ message: 'Effective-config value refused', key: 'storage.x' }),
      );

      const line = JSON.parse(raw);
      expect(line.level).toBe('warn');
      expect(line.message).toBe('Effective-config value refused');
      expect(line.key).toBe('storage.x');
    });

    it('keeps an object with no message field as fields (TASK-1180 TS-5)', () => {
      process.env.LOG_FORMAT = 'json';
      const service = new LoggingService();

      const raw = captureStdout(() =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- exercising the NestJS LoggerService overload, which is typed as `any`
        (service as any).info({ shape: 'unknown' }),
      );

      const line = JSON.parse(raw);
      expect(line.message).toBe('(no message)');
      expect(line.shape).toBe('unknown');
    });
  });
});

describe('identity of the emitting service', () => {
  const saved = hermeticLoggingEnv();

  afterEach(() => {
    process.env = { ...saved };
  });

  it('a payload field cannot overwrite who emitted the line', () => {
    // Seen in `hope-v2-dev` minutes after the flat-JSON rollout:
    // `logger.log({ message: 'Health check completed', service: 'Guardrail' })`
    // names the service being PROBED, and it overwrote the emitter's own
    // `service` — 120 gateway lines in 10 minutes claimed to come from a
    // downstream service.
    process.env.LOG_FORMAT = 'json';
    process.env.SERVICE_NAME = 'hope-api';
    const service = new LoggingService();

    const raw = captureStdout(() => service.log({ message: 'Health check completed', service: 'Guardrail', status: 'up' }));

    const line = JSON.parse(raw);
    expect(line.service).toBe('hope-api');
    expect(line.payload_service).toBe('Guardrail');
    expect(line.status).toBe('up');
  });

  it('falls back to the name the deployment gave the workload', () => {
    delete process.env.SERVICE_NAME;
    process.env.OTEL_SERVICE_NAME = 'hope-api';
    process.env.LOG_FORMAT = 'json';

    const raw = captureStdout(() => new LoggingService().info('up'));

    expect(JSON.parse(raw).service).toBe('hope-api');
  });
});
