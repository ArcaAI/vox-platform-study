/**
 * Transport types for the gateway logger.
 *
 * TASK-1180 (CP-1 / OD-2): the console (stdout) transport is the ONLY
 * transport. An app writes one JSON object per line to stdout; the node agent
 * and the OTel Collector own shipping, enrichment, PHI scrubbing and the
 * backend (`docs/operations/observability/log-line-contract.md` §1). The
 * `ILogTransport` seam stays because tests capture entries through it, not as
 * a place to add a backend.
 */

/** The six contract levels (`tests/contracts/log-line.fixture.json#levels`). */
export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

/** Is `value` exactly one of the six contract levels (lower-case)? */
export function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === 'string' && (LOG_LEVELS as readonly string[]).includes(value);
}

/**
 * Log entry structure passed to transports. Already redacted by the service.
 */
export interface LogEntry {
  level: LogLevel;

  /** Log message: a stable literal; variables travel as fields. */
  message: string;

  /** ISO-8601 UTC timestamp with ms precision. */
  timestamp: string;

  /** Logger name (the Nest context / class name). Always set. */
  logger: string;

  traceId?: string;
  spanId?: string;
  requestId?: string;
  userId?: string;
  tenantId?: string;
  /** The agent an invocation runs for (TASK-1179/TASK-1180 TS-15). */
  agentSlug?: string;
  /** Which credential class authenticated the request (`jwt` | `apiKey` | `serviceAccount` | `anonymous`). */
  credentialClass?: string;

  /** Error object (or whatever the call site passed as `error`). */
  error?: unknown;

  /** Additional fields. */
  meta?: Record<string, unknown>;

  /** `service` on the line (resource `service.name`). */
  serviceName: string;
  /** `version` on the line (resource `service.version`). */
  serviceVersion: string;
  /** `env` on the line (resource `deployment.environment.name`). */
  environment: string;
}

export type TransportState = 'initialized' | 'running' | 'stopped' | 'error';

export interface BaseTransportConfig {
  name: string;
  /** Minimum log level to process. Built-in transports run at `trace`: the service is the level gate. */
  level?: LogLevel;
  enabled?: boolean;
  includeLevels?: LogLevel[];
  excludeLevels?: LogLevel[];
}

/** `json` is the contract line; `pretty` is for a person at a terminal. */
export type LogFormat = 'json' | 'pretty';

export interface ConsoleTransportConfig extends BaseTransportConfig {
  name: 'console';
  format?: LogFormat;
  /** ANSI colour, pretty format only. */
  colorize?: boolean;
}

export interface ILogTransport {
  readonly name: string;
  readonly state: TransportState;
  readonly config: BaseTransportConfig;
  initialize(): Promise<void>;
  log(entry: LogEntry): void;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
  shouldLog(level: LogLevel): boolean;
}

/** Numeric ordering of the levels (pino values). */
export const LOG_LEVEL_VALUES: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

/** Convert a numeric level to a `LogLevel`. */
export function numericToLevel(num: number): LogLevel {
  if (num >= 60) return 'fatal';
  if (num >= 50) return 'error';
  if (num >= 40) return 'warn';
  if (num >= 30) return 'info';
  if (num >= 20) return 'debug';
  return 'trace';
}

/** Check if a level should be logged against a minimum level. */
export function shouldLogLevel(level: LogLevel, minLevel: LogLevel): boolean {
  return LOG_LEVEL_VALUES[level] >= LOG_LEVEL_VALUES[minLevel];
}
