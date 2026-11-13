/**
 * The gateway logger (TASK-1180).
 *
 * One structured call → one redacted entry → one line on stdout, in the
 * shape `docs/operations/observability/log-line-contract.md` freezes. The
 * console transport is the only transport (CP-1): where a line goes after
 * stdout is the node agent's and the OTel Collector's business, never this
 * process's.
 *
 * Levels: `LOG_LEVEL` is the bootstrap level; the `logLevel` and `logLevels`
 * platform settings change the root level and per-logger thresholds live
 * (`PlatformKnobsBinder`). A logger's name is its Nest context.
 */

import { readFileSync } from 'node:fs';
import { Injectable, OnModuleInit, OnModuleDestroy, LoggerService } from '@nestjs/common';
import { ILoggingService, LogMeta } from './ILoggingService';
import { type ILogTransport, type LogEntry, type LogFormat, type LogLevel, ConsoleTransport, isLogLevel, shouldLogLevel } from './transports';
import { getEnvString, isHumanReadableStdout } from './env.utils';
import { redactEntry } from './redactor';
import { readAmbientContext } from './ambient-context';
import { installPrismaLogSink } from './prisma-log-sink';

/** Upper bound on `flush()`: a crashing process must not hang on one transport. */
const FLUSH_TIMEOUT_MS = 2_000;

/** The logger name on a line whose call site named none. */
const DEFAULT_LOGGER = 'app';

/** A line written from a structured payload that carried no message. */
const NO_MESSAGE = '(no message)';

/**
 * Nest's boot wiring loggers: one info line per module and per route on every
 * start (~1,500 per gateway boot on dev). Their `info` is treated as `debug`
 * (TASK-1180, contract §4.4), like py-obs's third-party cap; a `logLevels`
 * override on the name still shows them. `NestApplication` keeps its one
 * "successfully started" line.
 */
const FRAMEWORK_WIRING_LOGGERS: ReadonlySet<string> = new Set(['InstanceLoader', 'RouterExplorer', 'RoutesResolver']);

/** Where CI bakes the build identity in every image (`BuildInfoService`). */
const BUILD_INFO_PATH = '/app/build-info.json';

/** Nest's `ConsoleLogger` recognises a stack argument by this shape; so do we. */
const STACK_LIKE = /^(.)+\n\s+at .+:\d+:\d+/;

/** Fields the entry carries as named keys rather than as free meta. */
const KNOWN_KEYS = ['traceId', 'spanId', 'requestId', 'userId', 'tenantId', 'credentialClass', 'agentSlug', 'error'] as const;

type CorrelationKey = Exclude<(typeof KNOWN_KEYS)[number], 'error'>;

/**
 * State one root logger shares BY REFERENCE with every `child()` / `withMeta()`
 * derived from it, so the live level knobs and a transport added after a child
 * was created reach every logger at once.
 */
interface SharedLoggerState {
  level: LogLevel;
  /** Logger-name prefix → threshold; the longest matching prefix wins. */
  loggerLevels: ReadonlyArray<readonly [string, LogLevel]>;
  transports: ILogTransport[];
}

/** `version` on every line: `SERVICE_VERSION`, else the image's baked build identity. */
function readServiceVersion(): string {
  const explicit = getEnvString('SERVICE_VERSION');
  if (explicit) return explicit;
  try {
    const parsed = JSON.parse(readFileSync(BUILD_INFO_PATH, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.length > 0) return parsed.version;
  } catch {
    // swallow-ok: no baked build-info outside an image; the line says `unknown` rather than inventing a version
  }
  return 'unknown';
}

/** `LOG_FORMAT=json|pretty`; unset ⇒ `pretty` on a terminal, `json` otherwise. */
function resolveFormat(raw: string | undefined): { format: LogFormat; invalid?: string } {
  const fallback: LogFormat = isHumanReadableStdout() ? 'pretty' : 'json';
  if (raw === undefined || raw === '') return { format: fallback };
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'json' || normalized === 'pretty') return { format: normalized };
  return { format: fallback, invalid: raw };
}

@Injectable()
export class LoggingService implements ILoggingService, LoggerService, OnModuleInit, OnModuleDestroy {
  private readonly shared: SharedLoggerState = { level: 'info', loggerLevels: [], transports: [] };
  private context?: string;
  private defaultMeta: LogMeta = {};
  private readonly serviceName: string;
  private readonly serviceVersion: string;
  private readonly environment: string;
  private readonly format: LogFormat;
  /**
   * Deployment-specific PHI field names, on top of the canonical list in
   * `redactor.ts`. Comma-separated via `LOG_REDACT_FIELDS`.
   */
  private readonly extraRedactFields: string[];

  constructor() {
    // `OTEL_SERVICE_NAME` is what the Deployment calls this workload
    // (`hope-api`) and what the trace resource says; an explicit SERVICE_NAME wins.
    this.serviceName = getEnvString('SERVICE_NAME') || getEnvString('OTEL_SERVICE_NAME') || 'api';
    this.serviceVersion = readServiceVersion();
    this.environment = getEnvString('DEPLOYMENT_ENVIRONMENT') || getEnvString('NODE_ENV') || 'development';
    this.extraRedactFields = (getEnvString('LOG_REDACT_FIELDS', '') || '')
      .split(',')
      .map((f) => f.trim())
      .filter(Boolean);

    const { format, invalid: invalidFormat } = resolveFormat(getEnvString('LOG_FORMAT'));
    this.format = format;
    // Built at `trace` on purpose: the service is the ONE level gate (`emit`),
    // so the live level knobs can widen output as well as narrow it.
    this.shared.transports.push(
      new ConsoleTransport({ name: 'console', enabled: true, level: 'trace', format, colorize: format === 'pretty' && isHumanReadableStdout() }),
    );

    const rawLevel = getEnvString('LOG_LEVEL');
    const bootLevel = (rawLevel || 'info').trim().toLowerCase();
    if (isLogLevel(bootLevel)) {
      this.shared.level = bootLevel;
    } else {
      this.warn('Invalid LOG_LEVEL ignored', { logLevel: rawLevel, keptLevel: this.shared.level }, 'LoggingService');
    }
    if (invalidFormat !== undefined) {
      this.warn('Invalid LOG_FORMAT ignored', { logFormat: invalidFormat, format }, 'LoggingService');
    }

    // Prisma's own warn/error events (L-1) become contract lines from this logger.
    installPrismaLogSink(this.child('prisma'));
  }

  async onModuleInit(): Promise<void> {
    await Promise.all(this.shared.transports.map((t) => t.initialize()));
    // Operator question: what level and format is this process logging at?
    this.info('LoggingService initialized', { logLevel: this.shared.level, logFormat: this.format }, 'LoggingService');
  }

  async onModuleDestroy(): Promise<void> {
    await this.flush();
    await Promise.all(this.shared.transports.map((t) => t.shutdown()));
  }

  // ========== Entry building ==========

  /**
   * Nest's `(message, ...optionalParams)` contract (TS-4), and this service's
   * own `(message, meta?, context?)` — the two agree on every shape below.
   *
   *  - The LAST param is the context when it is a string and either another
   *    param precedes it or it does not look like a stack. Nest's `Logger`
   *    appends its context after the caller's params (`error()` pads with
   *    `undefined` first), so `new Logger('X').error('m')` arrives as
   *    `('m', undefined, 'X')` and `new Logger('X').log('m', {a})` as
   *    `('m', {a}, 'X')`.
   *  - A stack-shaped string is the error's stack (`logger.error('m', err.stack)`).
   *  - An `Error` is the error; an object is meta; other strings are `detail`.
   */
  private parseParams(params: unknown[]): { meta: LogMeta; context?: string; stack?: string } {
    const rest = [...params];
    let context: string | undefined;
    let stack: string | undefined;

    const last = rest[rest.length - 1];
    if (typeof last === 'string' && (rest.length >= 2 || !STACK_LIKE.test(last))) {
      context = last;
      rest.pop();
    }

    const meta: LogMeta = {};
    const details: string[] = [];
    for (const param of rest) {
      if (param === undefined || param === null) continue;
      if (typeof param === 'string') {
        if (stack === undefined && STACK_LIKE.test(param)) stack = param;
        else details.push(param);
      } else if (param instanceof Error) {
        if (meta.error === undefined) meta.error = param;
      } else if (typeof param === 'object' && !Array.isArray(param)) {
        Object.assign(meta, param);
      } else {
        details.push(String(param));
      }
    }
    if (details.length > 0 && meta.detail === undefined) meta.detail = details.length === 1 ? details[0] : details;
    return { meta, context, stack };
  }

  /**
   * Split a message argument into its text and its fields.
   *
   * A Nest `Logger.log({ message, ...fields })` call arrives with the WHOLE
   * object as `message`; its fields become top-level keys. An object with no
   * string `message` is meta too (TS-5): it used to be `JSON.stringify`-ed
   * into the message, where the redactor could only regex-scrub it, so
   * `warn({ patientName })` reached the line verbatim.
   */
  private splitMessage(message: unknown): { text: string; fields: LogMeta } {
    if (typeof message === 'string') return { text: message.length > 0 ? message : NO_MESSAGE, fields: {} };
    if (message instanceof Error) return { text: message.message || message.name || NO_MESSAGE, fields: { error: message } };
    if (message !== null && typeof message === 'object' && !Array.isArray(message)) {
      const { message: text, ...fields } = message as Record<string, unknown>;
      if (typeof text === 'string' && text.length > 0) return { text, fields };
      return { text: NO_MESSAGE, fields: text === undefined ? fields : (message as LogMeta) };
    }
    if (message === undefined || message === null) return { text: NO_MESSAGE, fields: {} };
    return { text: String(message), fields: {} };
  }

  /** The threshold for one logger: the longest `logLevels` prefix that matches, else the root level. */
  private thresholdFor(logger: string): LogLevel {
    let best: LogLevel | undefined;
    let bestLength = -1;
    for (const [prefix, level] of this.shared.loggerLevels) {
      if (prefix.length > bestLength && logger.startsWith(prefix)) {
        best = level;
        bestLength = prefix.length;
      }
    }
    return best ?? this.shared.level;
  }

  /**
   * The one level gate. Checked BEFORE the entry is built, so a suppressed
   * line costs neither the ambient-context reads nor redaction.
   */
  private emit(requested: LogLevel, message: unknown, params: unknown[]): void {
    const { meta: paramMeta, context, stack } = this.parseParams(params);
    const logger = context || this.context || DEFAULT_LOGGER;
    const level: LogLevel = requested === 'info' && FRAMEWORK_WIRING_LOGGERS.has(logger) ? 'debug' : requested;
    if (!shouldLogLevel(level, this.thresholdFor(logger))) return;

    const { text, fields } = this.splitMessage(message);
    const resolved: LogMeta = { ...fields, ...paramMeta };
    if (stack !== undefined && resolved.error === undefined) {
      const error = new Error(text);
      error.stack = stack;
      resolved.error = error;
    }

    // Precedence: explicit meta > `withMeta()` defaults > the ambient span,
    // request and invocation context. Absent everywhere ⇒ the key is omitted.
    const ambient = readAmbientContext();
    const pick = (key: CorrelationKey): string | undefined => {
      const value = resolved[key] ?? this.defaultMeta[key] ?? ambient[key];
      return typeof value === 'string' && value.length > 0 ? value : undefined;
    };

    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries({ ...this.defaultMeta, ...resolved })) {
      if (value !== undefined && !(KNOWN_KEYS as readonly string[]).includes(key)) extra[key] = value;
    }

    this.dispatch({
      level,
      message: text,
      timestamp: new Date().toISOString(),
      logger,
      traceId: pick('traceId'),
      spanId: pick('spanId'),
      requestId: pick('requestId'),
      userId: pick('userId'),
      tenantId: pick('tenantId'),
      agentSlug: pick('agentSlug'),
      credentialClass: pick('credentialClass'),
      error: resolved.error ?? this.defaultMeta.error,
      meta: Object.keys(extra).length > 0 ? extra : undefined,
      serviceName: this.serviceName,
      serviceVersion: this.serviceVersion,
      environment: this.environment,
    });
  }

  /** Redact once, then hand the entry to every transport. */
  private dispatch(entry: LogEntry): void {
    // PHI redaction happens HERE, once, before any transport sees the entry.
    // `LOG_REDACT_FIELDS` extends the canonical PHI key list per deployment.
    let safeEntry: LogEntry;
    try {
      safeEntry = redactEntry(entry, this.extraRedactFields);
    } catch {
      // A redactor failure must not leak the unredacted payload: keep the line, drop the payload.
      safeEntry = {
        ...entry,
        meta: { redactionFailed: true },
        error: entry.error === undefined ? undefined : { type: 'Error', message: '[redaction failed]' },
      };
    }

    for (const transport of this.shared.transports) {
      try {
        transport.log(safeEntry);
      } catch {
        // swallow-ok: a transport failure must never throw into the caller (the logger cannot log about itself)
      }
    }
  }

  // ========== ILoggingService / Nest LoggerService ==========

  fatal(message: string, ...optionalParams: unknown[]): void {
    this.emit('fatal', message, optionalParams);
  }

  error(message: string, ...optionalParams: unknown[]): void {
    this.emit('error', message, optionalParams);
  }

  warn(message: string, ...optionalParams: unknown[]): void {
    this.emit('warn', message, optionalParams);
  }

  info(message: string, ...optionalParams: unknown[]): void {
    this.emit('info', message, optionalParams);
  }

  debug(message: string, ...optionalParams: unknown[]): void {
    this.emit('debug', message, optionalParams);
  }

  verbose(message: string, ...optionalParams: unknown[]): void {
    this.emit('trace', message, optionalParams);
  }

  /** Nest's `log` is `info`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Nest hands `Logger.log()` whatever the call site passed; `emit` decides its shape
  log(message: any, ...optionalParams: unknown[]): void {
    this.emit('info', message, optionalParams);
  }

  http(message: string, meta?: LogMeta, context?: string): void {
    this.emit('info', message, [{ ...meta, http: true }, context]);
  }

  logWithLevel(level: LogLevel, message: string, meta?: LogMeta, context?: string): void {
    this.emit(isLogLevel(level) ? level : 'info', message, [meta, context]);
  }

  setContext(context: string): void {
    this.context = context;
  }

  child(context: string): ILoggingService {
    return this.derive(context, { ...this.defaultMeta });
  }

  withMeta(meta: LogMeta): ILoggingService {
    return this.derive(this.context, { ...this.defaultMeta, ...meta });
  }

  /**
   * A lightweight view over this logger: its own context and default meta,
   * everything else read through the prototype, so no constructor runs and
   * the root's `shared` state is the child's.
   */
  private derive(context: string | undefined, defaultMeta: LogMeta): LoggingService {
    const derived = Object.create(this) as LoggingService;
    derived.context = context;
    derived.defaultMeta = defaultMeta;
    return derived;
  }

  /**
   * Flush every transport, bounded: resolves after `timeoutMs` even if a
   * transport hangs, and never rejects — this runs on the crash path.
   */
  async flush(timeoutMs: number = FLUSH_TIMEOUT_MS): Promise<void> {
    const work = Promise.allSettled(this.shared.transports.map((t) => Promise.resolve().then(() => t.flush())));
    let timer: NodeJS.Timeout | undefined;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    });
    try {
      await Promise.race([work, cap]);
    } finally {
      clearTimeout(timer);
    }
  }

  getLevel(): LogLevel {
    return this.shared.level;
  }

  /**
   * Set the root level (TS-1). Only the six contract levels are accepted: an
   * unvalidated `WARN` or `verbose` once made the threshold `undefined`, which
   * silenced the gateway entirely, `fatal` included. An invalid value keeps
   * the previous level and writes ONE warn. Shared state: a child's call moves
   * the root.
   */
  setLevel(level: string): boolean {
    if (!isLogLevel(level)) {
      this.warn('Invalid log level ignored', { logLevel: String(level), keptLevel: this.shared.level }, 'LoggingService');
      return false;
    }
    this.shared.level = level;
    return true;
  }

  /**
   * Replace the per-logger thresholds (`logLevels` setting): logger-name
   * prefix → level, longest prefix wins. Invalid entries are skipped and
   * named in ONE warn; the valid rest still applies.
   */
  setLoggerLevels(levels: Record<string, string>): boolean {
    const valid: Array<readonly [string, LogLevel]> = [];
    const invalid: string[] = [];
    for (const [prefix, level] of Object.entries(levels ?? {})) {
      if (prefix.length > 0 && isLogLevel(level)) valid.push([prefix, level] as const);
      else invalid.push(prefix);
    }
    this.shared.loggerLevels = valid;
    if (invalid.length > 0) {
      this.warn('Invalid per-logger log levels ignored', { loggers: invalid }, 'LoggingService');
    }
    return invalid.length === 0;
  }

  getLoggerLevels(): Record<string, LogLevel> {
    return Object.fromEntries(this.shared.loggerLevels);
  }

  /** Nest's adapter path: the most verbose level in the list wins. */
  setLogLevels?(levels: string[]): void {
    if (levels.includes('verbose')) this.shared.level = 'trace';
    else if (levels.includes('debug')) this.shared.level = 'debug';
    else if (levels.includes('log')) this.shared.level = 'info';
    else if (levels.includes('warn')) this.shared.level = 'warn';
    else if (levels.includes('error')) this.shared.level = 'error';
    else if (levels.includes('fatal')) this.shared.level = 'fatal';
  }

  // ========== Utility ==========

  /** Capture seam for tests. Not a way to add a backend (CP-1). */
  addTransport(transport: ILogTransport): void {
    this.shared.transports.push(transport);
  }

  getTransportNames(): string[] {
    return this.shared.transports.map((t) => t.name);
  }
}
