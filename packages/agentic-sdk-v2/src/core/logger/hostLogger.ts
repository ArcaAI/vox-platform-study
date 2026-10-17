/**
 * @arcaai/vox - Host logger adapter (TASK-1071 OD-6)
 *
 * Lets a host inject its own logger (`AgenticConfig.logger`). The contract shape is the minimal
 * `{ debug, info, warn, error }(msg, fields?)`; the SDK internally needs the richer
 * {@link ISDKLogger} (child loggers, correlation ids, operation timers), so `toSDKLogger` lifts
 * one to the other. A full `ISDKLogger` passes through untouched.
 *
 * Fields are run through `redactPHI` before the host sees them — the same in-process PHI
 * boundary `SDKLogger.dispatch()` applies before any of its transports. A throwing host logger
 * never breaks the SDK.
 */

import { redactPHI } from './redactor';
import { generateId } from './utils';
import { LOG_LEVEL_VALUES } from './types';
import type { CorrelationContext, HostLogger, HttpMeta, ISDKLogger, LogLevel, LogMeta, OperationTimer, UserContext } from './types';

/** True when `logger` already implements the whole SDK logger interface. */
export function isFullSDKLogger(logger: unknown): logger is ISDKLogger {
  const l = logger as Partial<ISDKLogger> | null | undefined;
  return (
    !!l &&
    typeof l.child === 'function' &&
    typeof l.withMeta === 'function' &&
    typeof l.getCorrelationId === 'function' &&
    typeof l.startOperation === 'function' &&
    typeof l.http === 'function' &&
    typeof l.flush === 'function'
  );
}

interface AdapterState {
  level: LogLevel;
  correlationId?: string;
}

type HostLevel = keyof HostLogger;

function errorFields(error: Error): Record<string, unknown> {
  return { name: error.name, message: error.message, ...(error.stack ? { stack: error.stack } : {}) };
}

class HostLoggerAdapter implements ISDKLogger {
  constructor(
    private readonly host: HostLogger,
    private readonly state: AdapterState,
    private readonly defaults: Record<string, unknown> = {},
  ) {}

  private emit(level: LogLevel, hostLevel: HostLevel, message: string, meta?: LogMeta | Error): void {
    if (LOG_LEVEL_VALUES[level] < LOG_LEVEL_VALUES[this.state.level]) return;
    try {
      const own = meta instanceof Error ? { error: errorFields(meta) } : (meta ?? {});
      const merged: Record<string, unknown> = { ...this.defaults, ...(own as Record<string, unknown>) };
      if (merged.error instanceof Error) merged.error = errorFields(merged.error);
      if (this.state.correlationId && merged.correlationId === undefined) merged.correlationId = this.state.correlationId;
      this.host[hostLevel](message, redactPHI(merged) as Record<string, unknown>);
    } catch {
      // The host's logger is not allowed to break the SDK.
    }
  }

  fatal(message: string, meta?: LogMeta): void {
    this.emit('fatal', 'error', message, meta);
  }
  error(message: string, meta?: LogMeta | Error): void {
    this.emit('error', 'error', message, meta);
  }
  warn(message: string, meta?: LogMeta): void {
    this.emit('warn', 'warn', message, meta);
  }
  info(message: string, meta?: LogMeta): void {
    this.emit('info', 'info', message, meta);
  }
  debug(message: string, meta?: LogMeta): void {
    this.emit('debug', 'debug', message, meta);
  }
  trace(message: string, meta?: LogMeta): void {
    this.emit('trace', 'debug', message, meta);
  }

  child(context: string): ISDKLogger {
    return new HostLoggerAdapter(this.host, this.state, { ...this.defaults, logger: context });
  }
  withMeta(meta: LogMeta): ISDKLogger {
    return new HostLoggerAdapter(this.host, this.state, { ...this.defaults, ...(meta as Record<string, unknown>) });
  }
  withCorrelation(correlation: CorrelationContext): ISDKLogger {
    return this.withMeta(correlation);
  }
  withUser(user: UserContext): ISDKLogger {
    return this.withMeta(user);
  }

  setCorrelationId(correlationId: string): void {
    this.state.correlationId = correlationId;
  }
  getCorrelationId(): string | undefined {
    return this.state.correlationId;
  }
  generateCorrelationId(): string {
    return generateId();
  }

  startOperation(name: string, meta?: LogMeta): OperationTimer {
    const startTime = Date.now();
    return {
      name,
      startTime,
      end: (success = true, endMeta?: LogMeta) => {
        this.debug(`${name} ${success ? 'completed' : 'failed'}`, {
          ...meta,
          ...endMeta,
          operation: name,
          success,
          durationMs: Date.now() - startTime,
        });
      },
      error: (error: Error | string, endMeta?: LogMeta) => {
        const err = typeof error === 'string' ? new Error(error) : error;
        this.error(`${name} failed`, { ...meta, ...endMeta, operation: name, success: false, durationMs: Date.now() - startTime, error: err });
      },
    };
  }

  http(message: string, meta: HttpMeta & LogMeta): void {
    this.debug(message, meta);
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }
  getLevel(): LogLevel {
    return this.state.level;
  }
  setLevel(level: LogLevel): void {
    this.state.level = level;
  }
}

/**
 * Lift a host logger to the SDK's {@link ISDKLogger}; a full `ISDKLogger` is returned as is.
 * The adapter's own level floor starts at `level` (default `trace`: everything is handed over and
 * the HOST filters; `setLevel` narrows it).
 */
export function toSDKLogger(logger: HostLogger | ISDKLogger, level: LogLevel = 'trace'): ISDKLogger {
  if (isFullSDKLogger(logger)) return logger;
  return new HostLoggerAdapter(logger, { level });
}
