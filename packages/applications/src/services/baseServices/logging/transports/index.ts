/**
 * Logging transports. The console (stdout) transport is the only one
 * (TASK-1180 CP-1): shipping and the backend live in the node agent and the
 * OTel Collector, never in app code.
 */
export * from './types';
export { BaseTransport } from './base.transport';
export { ConsoleTransport, createConsoleTransport } from './console.transport';
export { renderLine, formatError, MAX_LINE_BYTES } from './render';
