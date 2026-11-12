/**
 * @arcaai/vox - Logger Types
 *
 * Type definitions for the SDK logging system with support for:
 * - Highlight.io (error tracking and monitoring)
 * - Grafana Stack (Loki, Tempo, Mimir)
 * - OpenTelemetry with correlation ID tracing
 */

// =============================================================================
// Log Levels
// =============================================================================

/**
 * Supported log levels (aligned with OpenTelemetry severity)
 */
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

/**
 * Log level numeric values for comparison (OpenTelemetry aligned)
 */
export const LOG_LEVEL_VALUES: Record<LogLevel, number> = {
  trace: 1,
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
  fatal: 21,
} as const;

// =============================================================================
// Trace Context (OpenTelemetry)
// =============================================================================

/**
 * OpenTelemetry trace context for distributed tracing
 */
export interface TraceContext {
  /** OpenTelemetry trace ID (128-bit, 32 hex chars) */
  traceId?: string;
  /** OpenTelemetry span ID (64-bit, 16 hex chars) */
  spanId?: string;
  /** Parent span ID for nested operations */
  parentSpanId?: string;
  /** Trace flags (sampling, etc.) */
  traceFlags?: number;
}

/**
 * Correlation context for request tracing across services
 */
export interface CorrelationContext extends TraceContext {
  /** SDK-generated correlation ID for cross-service tracing */
  correlationId?: string;
  /** HTTP request ID from the API gateway */
  requestId?: string;
  /** Session ID for user session tracking */
  sessionId?: string;
}

// =============================================================================
// Log Metadata
// =============================================================================

/**
 * User context for logging
 */
export interface UserContext {
  /** User ID */
  userId?: string;
  /** Tenant ID for multi-tenant applications */
  tenantId?: string;
  /** Doctor ID (specific to ARCAAI) */
  doctorId?: string;
  /** Patient ID (specific to ARCAAI) */
  patientId?: string;
}

/**
 * Operation context for structured logging
 */
export interface OperationContext {
  /** Operation name (e.g., 'createConsultation', 'startAudio') */
  operation?: string;
  /** Component name (e.g., 'AgenticClient', 'PluginManager') */
  component?: string;
  /** Module name */
  module?: string;
  /** Duration of operation in milliseconds */
  durationMs?: number;
  /** Whether operation succeeded */
  success?: boolean;
}

/**
 * Error context for error logging
 */
export interface ErrorContext {
  /** Error code */
  code?: string;
  /** Error name/type */
  name?: string;
  /** Stack trace */
  stack?: string;
  /** Original error (for wrapped errors) */
  cause?: unknown;
  /** HTTP status code (for API errors) */
  httpStatus?: number;
  /** Endpoint that failed */
  endpoint?: string;
}

/**
 * Structured log metadata
 */
export interface LogMeta extends Partial<CorrelationContext>, Partial<UserContext>, Partial<OperationContext> {
  /** Error context */
  error?: ErrorContext | Error;
  /** HTTP request metadata */
  http?: HttpMeta;
  /** SDK-specific metadata */
  sdk?: SDKMeta;
  /** Custom key-value attributes */
  attributes?: Record<string, unknown>;
  /** Tags for filtering/grouping */
  tags?: string[];
}

/**
 * HTTP request/response metadata
 */
export interface HttpMeta {
  /** HTTP method */
  method?: string;
  /** Request URL/path */
  url?: string;
  /** Response status code */
  statusCode?: number;
  /** Response time in milliseconds */
  responseTimeMs?: number;
  /** Request size in bytes */
  requestSize?: number;
  /** Response size in bytes */
  responseSize?: number;
  /** User agent string */
  userAgent?: string;
}

/**
 * SDK-specific metadata
 */
export interface SDKMeta {
  /** SDK version */
  version?: string;
  /** Active consultation ID */
  consultationId?: string;
  /** Active plugin states */
  plugins?: Record<string, boolean>;
  /** Audio capture state */
  audioCapturing?: boolean;
  /** Model being used */
  modelId?: string;
}

// =============================================================================
// Log Entry
// =============================================================================

/**
 * Complete log entry structure
 * Compatible with OpenTelemetry log data model
 */
export interface LogEntry {
  /** Unix timestamp in milliseconds */
  timestamp: number;
  /** ISO 8601 timestamp string */
  timestampIso: string;
  /** Log level */
  level: LogLevel;
  /** OpenTelemetry severity number */
  severityNumber: number;
  /** Log message */
  message: string;
  /** Logger context (usually component/class name) */
  context?: string;
  /** Trace context for distributed tracing */
  trace?: TraceContext;
  /** Correlation context */
  correlation?: CorrelationContext;
  /** User context */
  user?: UserContext;
  /** Operation context */
  operation?: OperationContext;
  /** Error details */
  error?: ErrorContext;
  /** HTTP metadata */
  http?: HttpMeta;
  /** SDK metadata */
  sdk?: SDKMeta;
  /** Additional attributes */
  attributes?: Record<string, unknown>;
  /** Tags */
  tags?: string[];
  /** Service/app information */
  resource?: ResourceInfo;
}

/**
 * Resource information (OpenTelemetry resource)
 */
export interface ResourceInfo {
  /** Service name */
  serviceName: string;
  /** Service version */
  serviceVersion?: string;
  /** SDK name */
  sdkName: string;
  /** SDK version */
  sdkVersion: string;
  /** Environment (development, staging, production) */
  environment?: string;
  /** Browser/platform info */
  platform?: string;
  /** Device type */
  deviceType?: 'web' | 'mobile' | 'desktop';
}

// =============================================================================
// Logger Configuration
// =============================================================================

/**
 * Console transport configuration
 */
export interface ConsoleTransportConfig {
  /** Enable console output */
  enabled: boolean;
  /** Minimum log level */
  level?: LogLevel;
  /** Enable colorized output */
  colorize?: boolean;
  /** Pretty print JSON */
  prettyPrint?: boolean;
  /** Include timestamp */
  includeTimestamp?: boolean;
}

/**
 * Highlight.io transport configuration
 *
 * @deprecated TASK-1071 (OD-4) — use the OTLP transport against the gateway ingest.
 */
export interface HighlightTransportConfig {
  /** Enable Highlight.io */
  enabled: boolean;
  /** Highlight.io project ID */
  projectId: string;
  /** Service name (displayed in Highlight) */
  serviceName?: string;
  /** Environment name */
  environment?: string;
  /** Enable network recording */
  networkRecording?: boolean;
  /** Record request/response headers and bodies. Defaults to false for HIPAA compliance. */
  recordHeadersAndBody?: boolean;
  /** Privacy settings */
  privacySettings?: {
    /** Mask inputs */
    maskInputs?: boolean;
    /** Mask text content */
    maskTextContent?: boolean;
  };
}

/**
 * Microsoft Clarity transport configuration
 *
 * Clarity is a session-replay/heatmap product and Microsoft does not offer a
 * HIPAA BAA for it. The transport is fail-closed and refuses to activate in
 * production — see `ClarityTransport` for the full activation contract.
 *
 * @deprecated TASK-1071 (OD-4) — no in-SDK replacement; RUM is the host's choice.
 */
export interface ClarityTransportConfig {
  /**
   * Microsoft Clarity project ID. **This is the on/off switch**: supply one and
   * Clarity is enabled, omit it (or leave it empty) and the transport is never
   * constructed. Lets a developer wire it straight to an env var —
   * `projectId: process.env.CLARITY_PROJECT_ID` — where an unset variable
   * simply means "off".
   */
  projectId?: string;
  /**
   * Optional explicit override. Leave undefined to let `projectId` decide.
   * Set to `false` to force the transport off while keeping the ID configured
   * (a kill switch); `true` is redundant but accepted, and still requires a
   * `projectId` because Clarity cannot initialise without one.
   */
  enabled?: boolean;
  /** Minimum log level. Defaults to `error` — Clarity is not a log sink. */
  level?: LogLevel;
  /** Service name (sent as the `vox.service` tag) */
  serviceName?: string;
  /** Environment name (sent as the `vox.environment` tag) */
  environment?: string;
  /**
   * Send the user id to Clarity's Identify API. Defaults to false — even a
   * non-PHI user id is a personal identifier handed to a third party.
   */
  identifyUsers?: boolean;
  /**
   * Start with cookie consent denied and wait for the host app to grant it
   * via `setConsent(true)`. Defaults to false (Clarity's own default).
   */
  requireConsent?: boolean;
  /**
   * Ask Clarity to prioritise recording sessions in which an error occurred.
   * Defaults to false.
   */
  upgradeOnError?: boolean;
}

/**
 * Grafana/Loki transport configuration
 *
 * @deprecated TASK-1071 (OD-4) — use the OTLP transport against the gateway ingest.
 */
export interface LokiTransportConfig {
  /** Enable Loki transport */
  enabled: boolean;
  /** Loki server URL */
  url: string;
  /** Basic auth (username:password) */
  basicAuth?: string;
  /** Custom headers */
  headers?: Record<string, string>;
  /** Labels to add to all logs */
  labels?: Record<string, string>;
  /** Batch interval in milliseconds */
  batchIntervalMs?: number;
  /** Maximum batch size */
  maxBatchSize?: number;
}

/**
 * OpenTelemetry transport configuration
 */
export interface OTelTransportConfig {
  /** Enable OpenTelemetry */
  enabled: boolean;
  /** OTLP endpoint URL. Not needed in gateway mode (`send` given). */
  endpoint?: string;
  /**
   * GATEWAY MODE (TASK-1071): ship each OTLP JSON payload through this function instead of a
   * `fetch` to `endpoint`. The provider binds it to `AgenticClient.sendTelemetry('logs', body)`,
   * so the payload travels with the client's own credentials to the first-party ingest — which is
   * why this mode, unlike an arbitrary endpoint, may run in production. Must reject on failure.
   */
  send?: (body: string) => Promise<void>;
  /**
   * Head-sampling ratio (0–1) for NON-error entries; `error` and `fatal` always ship.
   * Defaults to `samplingRatio`, else 1. (The provider defaults it to 0.1.)
   */
  sampleRatio?: number;
  /** Protocol type */
  protocol?: 'http/json' | 'http/protobuf' | 'grpc';
  /** Custom headers (e.g., for authentication) */
  headers?: Record<string, string>;
  /** Resource attributes */
  resourceAttributes?: Record<string, string>;
  /** Enable trace context propagation */
  propagateTraceContext?: boolean;
  /** @deprecated TASK-1071 — use `sampleRatio` (which never drops errors). */
  samplingRatio?: number;
}

/**
 * Custom transport interface
 */
export interface ILogTransport {
  /** Transport name */
  name: string;
  /** Initialize transport */
  initialize(): Promise<void>;
  /** Log entry */
  log(entry: LogEntry): void;
  /** Flush pending logs */
  flush(): Promise<void>;
  /** Shutdown transport */
  shutdown(): Promise<void>;
}

/**
 * Logger configuration
 */
export interface LoggerConfig {
  /** Global log level */
  level: LogLevel;
  /** Enable debug mode (more verbose) */
  debug?: boolean;
  /** Service/app name */
  serviceName?: string;
  /** Service version */
  serviceVersion?: string;
  /** Environment */
  environment?: string;
  /** Console transport */
  console?: ConsoleTransportConfig;
  /** Highlight.io transport */
  highlight?: HighlightTransportConfig;
  /** Microsoft Clarity transport */
  clarity?: ClarityTransportConfig;
  /** Grafana Loki transport */
  loki?: LokiTransportConfig;
  /** OpenTelemetry transport */
  otel?: OTelTransportConfig;
  /** Custom transports */
  customTransports?: ILogTransport[];
  /** Default context */
  defaultContext?: string;
  /** Sensitive fields to redact */
  redactFields?: string[];

  /**
   * Receives the SDK's own diagnostics (a transport that failed to flush or start). Without one
   * they go to `console.warn` outside production and nowhere in production (TASK-1180 FE-7).
   */
  onInternalError?: (info: { scope: string; message: string; error?: { name: string; message: string } }) => void;
  /** Maximum message length */
  maxMessageLength?: number;
  /** Enable auto correlation ID generation */
  autoCorrelationId?: boolean;
}

// =============================================================================
// Logger Interface
// =============================================================================

/**
 * The minimal logger a HOST may inject (TASK-1071 OD-6) — what pino, `console` and most app
 * loggers already are. `toSDKLogger` lifts it to {@link ISDKLogger}.
 */
export interface HostLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/**
 * SDK Logger interface
 */
export interface ISDKLogger {
  /** Log fatal message */
  fatal(message: string, meta?: LogMeta): void;
  /** Log error message */
  error(message: string, meta?: LogMeta | Error): void;
  /** Log warning message */
  warn(message: string, meta?: LogMeta): void;
  /** Log info message */
  info(message: string, meta?: LogMeta): void;
  /** Log debug message */
  debug(message: string, meta?: LogMeta): void;
  /** Log trace message */
  trace(message: string, meta?: LogMeta): void;

  /** Create child logger with context */
  child(context: string): ISDKLogger;
  /** Create logger with default metadata */
  withMeta(meta: LogMeta): ISDKLogger;
  /** Create logger with correlation context */
  withCorrelation(correlation: CorrelationContext): ISDKLogger;
  /** Create logger with user context */
  withUser(user: UserContext): ISDKLogger;

  /** Set global correlation ID */
  setCorrelationId(correlationId: string): void;
  /** Get current correlation ID */
  getCorrelationId(): string | undefined;
  /** Generate new correlation ID */
  generateCorrelationId(): string;

  /** Start a timed operation */
  startOperation(name: string, meta?: LogMeta): OperationTimer;
  /** Log HTTP request */
  http(message: string, meta: HttpMeta & LogMeta): void;

  /** Flush pending logs */
  flush(): Promise<void>;
  /** Get current log level */
  getLevel(): LogLevel;
  /** Set log level */
  setLevel(level: LogLevel): void;
}

/**
 * Operation timer for measuring operation duration
 */
export interface OperationTimer {
  /** Operation name */
  name: string;
  /** Start time */
  startTime: number;
  /** End the operation and log result */
  end(success?: boolean, meta?: LogMeta): void;
  /** End with error */
  error(error: Error | string, meta?: LogMeta): void;
}

// =============================================================================
// Utility Types
// =============================================================================

/**
 * Log handler function type
 */
export type LogHandler = (entry: LogEntry) => void;

/**
 * Log filter function type
 */
export type LogFilter = (entry: LogEntry) => boolean;

/**
 * Log transformer function type
 */
export type LogTransformer = (entry: LogEntry) => LogEntry;
