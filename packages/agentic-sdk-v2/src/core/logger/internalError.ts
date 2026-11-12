/**
 * @arcaai/vox - SDK internal diagnostics (TASK-1180 FE-7).
 *
 * The SDK's own failures (a transport that could not flush, a logger that failed to start) are
 * never allowed to throw into the host, and are never printed in production. A host that wants
 * them installs `setInternalErrorHandler` (or `LoggerConfig.onInternalError`); without one they
 * fall back to `console.warn` OUTSIDE production only.
 */
import { isProductionEnvironment } from './environment';
import { redactText } from './redactor';

export interface InternalErrorInfo {
  /** Component that failed, e.g. `LokiTransport`. */
  scope: string;
  /** Stable description; never carries user data. */
  message: string;
  /** Error name and a scrubbed message, never the raw error object. */
  error?: { name: string; message: string };
}

export type InternalErrorHandler = (info: InternalErrorInfo) => void;

let handler: InternalErrorHandler | undefined;

export function setInternalErrorHandler(next: InternalErrorHandler | undefined): void {
  handler = next;
}

function describeError(error: unknown): InternalErrorInfo['error'] {
  if (error === undefined) return undefined;
  if (error instanceof Error) return { name: error.name, message: redactText(error.message) };
  return { name: typeof error, message: redactText(String(error)) };
}

export function reportInternalError(scope: string, message: string, error?: unknown): void {
  try {
    const info: InternalErrorInfo = { scope, message, error: describeError(error) };
    if (handler) {
      handler(info);
      return;
    }
    if (!isProductionEnvironment()) {
      console.warn(`[${scope}] ${message}`, info.error ?? '');
    }
  } catch {
    // Diagnostics must never throw into the host.
  }
}
