/**
 * Correlation the logger can find on its own: the active OpenTelemetry span
 * and the per-request CLS context.
 *
 * Every read is best-effort. Outside a request there is no CLS context, with
 * tracing off there is no span, and neither may ever turn a log call into a
 * throw — absent means the key is simply omitted from the line.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { isSpanContextValid, trace } from '@opentelemetry/api';
import { ClsServiceManager } from 'nestjs-cls';

export interface AmbientContext {
  traceId?: string;
  spanId?: string;
  requestId?: string;
  tenantId?: string;
  userId?: string;
  credentialClass?: string;
  agentSlug?: string;
}

/**
 * Fields bound for the duration of one call, without touching the request's
 * CLS store (TASK-1180 TS-15). An agent invocation binds `agentSlug` here, so
 * every line written while it runs names the agent, and the binding ends with
 * the call: a request that invokes two agents does not leak the first slug
 * onto the second's lines, and nothing the invocation writes to CLS is lost.
 */
export interface LogContextFields {
  agentSlug?: string;
}

const logContext = new AsyncLocalStorage<LogContextFields>();

/** Run `fn` with `fields` bound onto every log line it (and what it awaits) writes. */
export function withLogContext<T>(fields: LogContextFields, fn: () => T): T {
  return logContext.run({ ...logContext.getStore(), ...fields }, fn);
}

/** CLS keys the gateway sets per request (the CLS id itself is the request id). */
const CLS_KEYS = ['tenantId', 'userId', 'credentialClass'] as const;

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function readAmbientContext(): AmbientContext {
  const ambient: AmbientContext = {};

  try {
    const spanContext = trace.getActiveSpan()?.spanContext();
    // A no-op or non-recording tracer yields an all-zero context; emitting
    // that would link the line to a trace that does not exist.
    if (spanContext && isSpanContextValid(spanContext)) {
      ambient.traceId = spanContext.traceId;
      ambient.spanId = spanContext.spanId;
    }
  } catch {
    // swallow-ok: no active span or tracing unavailable; the trace keys stay absent (the logger cannot log about itself)
  }

  try {
    const cls = ClsServiceManager.getClsService();
    if (cls.isActive()) {
      ambient.requestId = nonEmptyString(cls.getId());
      for (const key of CLS_KEYS) {
        const value = nonEmptyString(cls.get(key));
        if (value) ambient[key] = value;
      }
    }
  } catch {
    // swallow-ok: outside a request CLS throws; the context keys stay absent (the logger cannot log about itself)
  }

  const bound = logContext.getStore();
  if (bound?.agentSlug) ambient.agentSlug = bound.agentSlug;

  return ambient;
}
