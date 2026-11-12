/**
 * The console transport — the gateway's ONLY log transport (TASK-1180 CP-1).
 *
 * Every level goes to STDOUT, one line per entry. `json` writes the contract
 * line (`render.ts`); `pretty` is a human rendering for a developer terminal
 * and is never the shape a collector parses.
 */

import { BaseTransport } from './base.transport';
import { renderLine } from './render';
import type { ConsoleTransportConfig, LogEntry, LogFormat, LogLevel } from './types';

export class ConsoleTransport extends BaseTransport {
  private readonly format: LogFormat;
  private readonly colorize: boolean;

  constructor(config: ConsoleTransportConfig) {
    super(config);
    this.format = config.format ?? 'json';
    this.colorize = this.format === 'pretty' && (config.colorize ?? false);
  }

  log(entry: LogEntry): void {
    if (!this.shouldLog(entry.level)) return;
    const output = this.format === 'json' ? renderLine(entry) : this.formatPretty(entry);
    process.stdout.write(`${output}\n`);
  }

  private formatPretty(entry: LogEntry): string {
    const c = (code: string, text: string) => (this.colorize ? `${code}${text}${this.resetColor}` : text);
    const parts: string[] = [
      c('\x1b[90m', this.formatTimestamp(entry.timestamp)),
      this.formatLevel(entry.level),
      c('\x1b[33m', `[${entry.logger}]`),
      entry.message,
    ];

    if (entry.requestId) parts.push(c('\x1b[90m', `req=${entry.requestId.substring(0, 8)}`));
    if (entry.traceId) parts.push(c('\x1b[90m', `trace=${entry.traceId.substring(0, 8)}`));

    if (entry.meta && Object.keys(entry.meta).length > 0) {
      const metaStr = this.formatMetaPretty(entry.meta);
      if (metaStr) parts.push(c('\x1b[90m', metaStr));
    }

    let out = parts.join(' ');
    const error = this.formatError(entry.error);
    if (error) {
      out += `\n${c('\x1b[31m', `${String(error.type)}: ${String(error.message)}`)}`;
      if (typeof error.stack === 'string') {
        const frames = error.stack
          .split('\n')
          .slice(1)
          .map((line) => `  ${line.trim()}`)
          .join('\n');
        if (frames) out += `\n${c('\x1b[90m', frames)}`;
      }
    }
    return out;
  }

  private formatTimestamp(isoTimestamp: string): string {
    const date = new Date(isoTimestamp);
    if (Number.isNaN(date.getTime())) return isoTimestamp;
    const pad = (n: number, w = 2) => n.toString().padStart(w, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
  }

  private formatLevel(level: LogLevel): string {
    const levelStr = level.toUpperCase().padEnd(5);
    return this.colorize ? `${this.getLevelColor(level)}${levelStr}${this.resetColor}` : levelStr;
  }

  private formatMetaPretty(meta: Record<string, unknown>): string {
    const pairs = Object.entries(meta)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => {
        if (typeof value !== 'object') return `${key}=${String(value)}`;
        try {
          return `${key}=${JSON.stringify(value)}`;
        } catch {
          return `${key}=[Unserializable]`;
        }
      });
    return pairs.length > 0 ? `{ ${pairs.join(', ')} }` : '';
  }
}

export function createConsoleTransport(config: Partial<ConsoleTransportConfig> = {}): ConsoleTransport {
  return new ConsoleTransport({ name: 'console', enabled: true, ...config });
}
