/**
 * Logging module exports.
 *
 * The gateway writes one contract JSON line per entry to stdout and nothing
 * else (TASK-1180, `docs/operations/observability/log-line-contract.md`).
 */

// Core interfaces and service
export * from './ILoggingService';
export * from './logging.service';
export * from './logging.module';

// Transports
export * from './transports';

// Bind fields (agentSlug) onto every line a call writes (TASK-1180 TS-15)
export { withLogContext, type LogContextFields } from './ambient-context';

// PHI-safe identifier token (parity with Python `hope_obs.phi.redact_id`)
export { redactId } from './redact-id';

// Utilities
export * from './env.utils';

// Re-export the module with both names for compatibility
export { LoggingServiceModule as LoggingServiceModule } from './logging.module';
