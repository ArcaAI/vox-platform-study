/**
 * Base transport: level filtering, lifecycle, and the contract record.
 */

import { formatError, toRecord } from './render';
import { type BaseTransportConfig, type ILogTransport, type LogEntry, type LogLevel, type TransportState, shouldLogLevel } from './types';

export abstract class BaseTransport implements ILogTransport {
  protected _state: TransportState = 'initialized';
  protected readonly minLevel: LogLevel;
  protected readonly includeLevels: Set<LogLevel> | null;
  protected readonly excludeLevels: Set<LogLevel>;

  constructor(public readonly config: BaseTransportConfig) {
    this.minLevel = config.level || 'trace';
    this.includeLevels = config.includeLevels ? new Set(config.includeLevels) : null;
    this.excludeLevels = new Set(config.excludeLevels || []);
  }

  get name(): string {
    return this.config.name;
  }

  get state(): TransportState {
    return this._state;
  }

  get enabled(): boolean {
    return this.config.enabled !== false;
  }

  shouldLog(level: LogLevel): boolean {
    if (!this.enabled) return false;
    if (this.excludeLevels.has(level)) return false;
    if (this.includeLevels !== null) return this.includeLevels.has(level);
    return shouldLogLevel(level, this.minLevel);
  }

  async initialize(): Promise<void> {
    this._state = 'running';
  }

  abstract log(entry: LogEntry): void;

  async flush(): Promise<void> {
    // Nothing buffered: stdout is written synchronously per line.
  }

  async shutdown(): Promise<void> {
    await this.flush();
    this._state = 'stopped';
  }

  /** The contract's `error` object: `{ type, message, stack?, code?, status?, cause? }`. */
  protected formatError(error: unknown): Record<string, unknown> | undefined {
    return formatError(error);
  }

  /**
   * The contract record (`docs/operations/observability/log-line-contract.md`
   * §2). Key names are a contract with the collector's OTel mapping and the
   * Python fleet; see `render.ts`.
   */
  protected toStructuredLog(entry: LogEntry): Record<string, unknown> {
    return toRecord(entry);
  }

  protected getLevelColor(level: LogLevel): string {
    const colors: Record<LogLevel, string> = {
      trace: '\x1b[90m',
      debug: '\x1b[36m',
      info: '\x1b[32m',
      warn: '\x1b[33m',
      error: '\x1b[31m',
      fatal: '\x1b[35m',
    };
    return colors[level] || '\x1b[0m';
  }

  protected readonly resetColor = '\x1b[0m';
}
