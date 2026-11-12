/**
 * @arcaai/vox - OpenTelemetry Transport
 *
 * Transport for OpenTelemetry with support for:
 * - OTLP log export (HTTP JSON/Protobuf)
 * - Trace context propagation
 * - Resource attributes
 * - Span correlation
 *
 * @see https://opentelemetry.io/docs/specs/otel/logs/
 */

import type { ILogTransport, LogEntry, OTelTransportConfig, LogLevel } from '../types';
import { LOG_LEVEL_VALUES } from '../types';
import { safeStringify } from '../utils';
import { SDK_NAME, SDK_VERSION, templatePathsInText, toRouteTemplate } from '../../telemetry';
import { reportInternalError } from '../internalError';

/**
 * OpenTelemetry severity numbers
 * @see https://opentelemetry.io/docs/specs/otel/logs/data-model/#field-severitynumber
 */
const OTEL_SEVERITY: Record<LogLevel, number> = {
  trace: 1, // TRACE
  debug: 5, // DEBUG
  info: 9, // INFO
  warn: 13, // WARN
  error: 17, // ERROR
  fatal: 21, // FATAL
};

const OTEL_SEVERITY_TEXT: Record<LogLevel, string> = {
  trace: 'TRACE',
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
  fatal: 'FATAL',
};

/**
 * OTLP Log Record
 * @see https://opentelemetry.io/docs/specs/otlp/#otlphttp
 */
interface OTLPLogRecord {
  timeUnixNano: string;
  observedTimeUnixNano: string;
  severityNumber: number;
  severityText: string;
  body: { stringValue: string };
  attributes: OTLPAttribute[];
  traceId?: string;
  spanId?: string;
  flags?: number;
}

interface OTLPAttribute {
  key: string;
  value: OTLPValue;
}

interface OTLPValue {
  stringValue?: string;
  intValue?: string;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values: OTLPValue[] };
  kvlistValue?: { values: OTLPAttribute[] };
}

interface OTLPResourceLogs {
  resource: {
    attributes: OTLPAttribute[];
  };
  scopeLogs: {
    scope: {
      name: string;
      version?: string;
    };
    logRecords: OTLPLogRecord[];
  }[];
}

interface OTLPLogsRequest {
  resourceLogs: OTLPResourceLogs[];
}

/**
 * OpenTelemetry transport implementation.
 *
 * **Gateway mode (TASK-1071, the supported path).** Given `config.send`, every payload goes
 * through it — the provider binds it to `AgenticClient.sendTelemetry('logs', …)`, i.e. the
 * gateway's first-party, authenticated `POST /api/v1/telemetry/v1/logs`, which stamps the tenant
 * from the credential and forwards to the in-cluster collector (whose `redaction/phi` processor is
 * the second PHI layer). Only that mode may run in production; it still needs `enabled: true`.
 *
 * **Attributes are an allow-list** (frozen contract, TASK-1071 §5): operation, request id, error
 * code/type, HTTP method, status and ROUTE TEMPLATE — never user / patient / consultation ids,
 * never id-bearing URL paths, never free-form `attributes` (an error body, a full URL). Path
 * tokens in the message body are templated too.
 *
 * **Sampling.** Non-error entries are head-sampled by `sampleRatio`; `error` and `fatal` always
 * ship.
 *
 * **Gated activation (explicit `endpoint`).**
 * Mirrors the `HighlightTransport` defence-in-depth pattern.
 * Shipping consultation telemetry to an OTLP collector is a HIPAA exposure
 * unless the operator has explicitly opted in to a vetted endpoint. This
 * transport therefore refuses to initialise unless ALL of the following are
 * true:
 *
 *   1. `process.env.NODE_ENV !== 'production'` (or `process` is undefined).
 *   2. The caller explicitly opted in via `config.enabled === true`.
 *   3. A non-empty `config.endpoint` (OTLP logs endpoint) is supplied.
 *
 * If any gate fails the transport enters a permanently-disabled state where
 * `initialize()` is a no-op (no flush timer is scheduled, no resource
 * attributes are built) and `log()` is a hard no-op — no in-memory queue,
 * no retries — so a misconfigured production deploy cannot silently buffer
 * PHI in memory that a later runtime gate-flip could ship to the collector.
 *
 * `SDKLogger.dispatch()` already pre-redacts every entry via `redactPHI` so
 * the primary in-process PHI safety boundary is upstream of this transport;
 * this activation gate is the second, fail-closed layer.
 */
export class OTelTransport implements ILogTransport {
  readonly name = 'otel';
  private config: OTelTransportConfig;
  private level: LogLevel;
  private buffer: LogEntry[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private isFlushing = false;
  private resourceAttributes: OTLPAttribute[] = [];
  /**
   * Once true, this transport will never POST another log and will not even
   * queue them. Set when the activation gate refuses activation (production env,
   * not opted in, or missing endpoint).
   */
  private permanentlyDisabled = false;

  constructor(config: OTelTransportConfig) {
    this.config = {
      protocol: 'http/json',
      propagateTraceContext: true,
      ...config,
    };
    // `config.level` is a pre-existing untyped extension carried over from the
    // SDK's original transport contract. Keeping the runtime behaviour intact.
    this.level = (config as OTelTransportConfig & { level?: LogLevel }).level || 'info';
    if (!OTelTransport.isAllowedToActivate(config)) {
      this.permanentlyDisabled = true;
      this.buffer = [];
    }
  }

  /**
   * Activation predicate.
   *
   * Pure & static so `SDKLogger.initializeTransports()` can also call it
   * to skip constructing the transport entirely.
   */
  static isAllowedToActivate(config: OTelTransportConfig): boolean {
    if (!config.enabled) return false;
    // Gateway mode: a first-party, authenticated ingest — allowed in every environment.
    if (typeof config.send === 'function') return true;
    if (!config.endpoint || config.endpoint.trim().length === 0) return false;
    // `process` may be undefined in some browser bundles — treat as non-prod.
    const env = typeof process !== 'undefined' ? process.env?.NODE_ENV : undefined;
    if (env === 'production') return false;
    return true;
  }

  async initialize(): Promise<void> {
    if (this.permanentlyDisabled) return;

    // Build resource attributes once
    this.resourceAttributes = this.buildResourceAttributes();

    // Start batch flush timer (every 5 seconds)
    this.flushTimer = setInterval(() => {
      this.flush().catch((err) => {
        reportInternalError('OTelTransport', 'Flush error', err);
      });
    }, 5000);
  }

  /**
   * Build OpenTelemetry resource attributes
   */
  private buildResourceAttributes(): OTLPAttribute[] {
    const attrs: OTLPAttribute[] = [
      { key: 'service.name', value: { stringValue: this.config.resourceAttributes?.['service.name'] || 'agentic-sdk' } },
      { key: 'telemetry.sdk.name', value: { stringValue: SDK_NAME } },
      { key: 'telemetry.sdk.language', value: { stringValue: 'javascript' } },
      { key: 'hope.sdk.name', value: { stringValue: SDK_NAME } },
      { key: 'hope.sdk.version', value: { stringValue: SDK_VERSION } },
    ];

    // Add configured resource attributes
    if (this.config.resourceAttributes) {
      for (const [key, value] of Object.entries(this.config.resourceAttributes)) {
        if (key !== 'service.name') {
          attrs.push({ key, value: { stringValue: value } });
        }
      }
    }

    return attrs;
  }

  /**
   * Check if level should be logged
   */
  private shouldLog(level: LogLevel): boolean {
    return LOG_LEVEL_VALUES[level] >= LOG_LEVEL_VALUES[this.level];
  }

  /**
   * Log entry (buffers for batch sending).
   *
   * When the transport is permanently disabled (production env,
   * not opted in, or missing endpoint) this is a hard no-op — we do not even
   * queue the entry, so a misconfigured deploy cannot silently buffer PHI in
   * memory that a later runtime gate-flip could flush to the OTLP collector.
   */
  log(entry: LogEntry): void {
    if (this.permanentlyDisabled) return;
    if (!this.shouldLog(entry.level)) return;

    // Head-sample non-error entries; errors always ship.
    const isError = entry.level === 'error' || entry.level === 'fatal';
    const ratio = this.config.sampleRatio ?? this.config.samplingRatio ?? 1;
    if (!isError && ratio < 1 && Math.random() >= ratio) {
      return;
    }

    this.buffer.push(entry);

    // Flush if buffer is large
    if (this.buffer.length >= 100) {
      this.flush().catch((err) => {
        reportInternalError('OTelTransport', 'Flush error', err);
      });
    }
  }

  /**
   * Build OTLP attributes from a log entry — the contract allow-list ONLY (see class doc).
   */
  private buildAttributes(entry: LogEntry): OTLPAttribute[] {
    const attrs: OTLPAttribute[] = [];
    const str = (key: string, value: string | undefined) => {
      if (value) attrs.push({ key, value: { stringValue: value } });
    };

    str('hope.operation', entry.operation?.operation);
    str('hope.request_id', entry.correlation?.requestId);
    str('hope.error.code', entry.error?.code);
    str('http.request.method', entry.http?.method);
    const status = entry.http?.statusCode ?? entry.error?.httpStatus;
    if (status !== undefined) {
      attrs.push({ key: 'http.response.status_code', value: { intValue: String(status) } });
    }
    if (entry.http?.url) str('url.template', toRouteTemplate(entry.http.url));
    const isFailure = entry.error !== undefined || entry.level === 'error' || entry.level === 'fatal';
    if (isFailure) {
      str('error.type', status !== undefined && status >= 400 ? String(status) : entry.error?.name);
    }
    str('exception.type', entry.error?.name);

    return attrs;
  }

  /**
   * Convert log entry to OTLP log record
   */
  private toOTLPLogRecord(entry: LogEntry): OTLPLogRecord {
    // Convert timestamp to nanoseconds
    const timeUnixNano = (entry.timestamp * 1000000).toString();

    const record: OTLPLogRecord = {
      timeUnixNano,
      observedTimeUnixNano: timeUnixNano,
      severityNumber: OTEL_SEVERITY[entry.level],
      severityText: OTEL_SEVERITY_TEXT[entry.level],
      body: { stringValue: templatePathsInText(entry.message) },
      attributes: this.buildAttributes(entry),
    };

    // Add trace context for correlation with traces
    if (this.config.propagateTraceContext) {
      if (entry.trace?.traceId) {
        // Convert UUID format to OTEL format (remove dashes, ensure 32 chars)
        record.traceId = this.normalizeTraceId(entry.trace.traceId);
      }
      if (entry.trace?.spanId) {
        // Ensure 16 chars for span ID
        record.spanId = this.normalizeSpanId(entry.trace.spanId);
      }
      if (entry.trace?.traceFlags !== undefined) {
        record.flags = entry.trace.traceFlags;
      }
    }

    return record;
  }

  /**
   * Normalize trace ID to 32 hex characters
   */
  private normalizeTraceId(traceId: string): string {
    const cleaned = traceId.replace(/-/g, '');
    if (cleaned.length === 32) return cleaned;
    if (cleaned.length < 32) return cleaned.padStart(32, '0');
    return cleaned.slice(0, 32);
  }

  /**
   * Normalize span ID to 16 hex characters
   */
  private normalizeSpanId(spanId: string): string {
    const cleaned = spanId.replace(/-/g, '');
    if (cleaned.length === 16) return cleaned;
    if (cleaned.length < 16) return cleaned.padStart(16, '0');
    return cleaned.slice(0, 16);
  }

  /**
   * Build OTLP logs request
   */
  private buildLogsRequest(entries: LogEntry[]): OTLPLogsRequest {
    const logRecords = entries.map((entry) => this.toOTLPLogRecord(entry));

    return {
      resourceLogs: [
        {
          resource: {
            attributes: this.resourceAttributes,
          },
          scopeLogs: [
            {
              scope: {
                name: SDK_NAME,
                version: SDK_VERSION,
              },
              logRecords,
            },
          ],
        },
      ],
    };
  }

  /**
   * Flush buffered logs
   */
  async flush(): Promise<void> {
    if (this.isFlushing || this.buffer.length === 0) {
      return;
    }

    this.isFlushing = true;
    const entries = [...this.buffer];
    this.buffer = [];

    try {
      const request = this.buildLogsRequest(entries);
      await this.sendToOTLP(request);
    } catch (error) {
      // Re-add entries to buffer on failure
      this.buffer = [...entries, ...this.buffer];
      reportInternalError('OTelTransport', 'Failed to send logs', error);
    } finally {
      this.isFlushing = false;
    }
  }

  /**
   * Send logs to OTLP endpoint
   */
  private async sendToOTLP(request: OTLPLogsRequest): Promise<void> {
    if (this.config.send) {
      await this.config.send(safeStringify(request));
      return;
    }

    // Determine endpoint
    let url = this.config.endpoint ?? '';
    if (!url.endsWith('/v1/logs')) {
      url = url.replace(/\/$/, '') + '/v1/logs';
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.config.headers,
    };

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: safeStringify(request),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      throw new Error(`OTLP push failed: ${response.status} ${errorText}`);
    }
  }

  async shutdown(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    // Final flush
    await this.flush();
  }
}
