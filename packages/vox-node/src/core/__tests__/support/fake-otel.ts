/**
 * A tiny in-memory OpenTelemetry host for TASK-1071 tests.
 *
 * `@opentelemetry/api` is the only OTel package in this tree (no SDK, no exporter), so this file
 * plays the HOST's part: it registers a recording tracer provider, an AsyncLocalStorage context
 * manager and a W3C `traceparent` propagator on the API's globals — exactly what an application's
 * `NodeSDK` would do — and hands the recorded spans back to the test. `uninstall()` disables all
 * three so no test leaks a provider into the next.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import * as api from '@opentelemetry/api';

export interface RecordedSpan {
  name: string;
  kind: api.SpanKind;
  attributes: Record<string, unknown>;
  status: api.SpanStatus;
  ended: boolean;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  tracerName: string;
  tracerVersion?: string;
  exceptions: unknown[];
}

function hex(bytes: number): string {
  let out = '';
  for (let i = 0; i < bytes; i += 1)
    out += Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0');
  return out;
}

class RecordingSpan implements api.Span {
  constructor(
    readonly record: RecordedSpan,
    private readonly ctx: api.SpanContext,
  ) {}
  spanContext(): api.SpanContext {
    return this.ctx;
  }
  setAttribute(key: string, value: api.SpanAttributeValue): this {
    this.record.attributes[key] = value;
    return this;
  }
  setAttributes(attributes: api.SpanAttributes): this {
    Object.assign(this.record.attributes, attributes);
    return this;
  }
  addEvent(): this {
    return this;
  }
  addLink(): this {
    return this;
  }
  addLinks(): this {
    return this;
  }
  setStatus(status: api.SpanStatus): this {
    this.record.status = status;
    return this;
  }
  updateName(name: string): this {
    this.record.name = name;
    return this;
  }
  end(): void {
    this.record.ended = true;
  }
  isRecording(): boolean {
    return !this.record.ended;
  }
  recordException(exception: api.Exception): void {
    this.record.exceptions.push(exception);
  }
}

class RecordingTracer implements api.Tracer {
  constructor(
    private readonly spans: RecordedSpan[],
    private readonly name: string,
    private readonly version?: string,
  ) {}

  startSpan(name: string, options: api.SpanOptions = {}, context: api.Context = api.context.active()): api.Span {
    const parent = api.trace.getSpanContext(context);
    const spanContext: api.SpanContext = {
      traceId: parent?.traceId ?? hex(16),
      spanId: hex(8),
      traceFlags: api.TraceFlags.SAMPLED,
    };
    const record: RecordedSpan = {
      name,
      kind: options.kind ?? api.SpanKind.INTERNAL,
      attributes: { ...(options.attributes ?? {}) },
      status: { code: api.SpanStatusCode.UNSET },
      ended: false,
      traceId: spanContext.traceId,
      spanId: spanContext.spanId,
      parentSpanId: parent?.spanId,
      tracerName: this.name,
      tracerVersion: this.version,
      exceptions: [],
    };
    this.spans.push(record);
    return new RecordingSpan(record, spanContext);
  }

  startActiveSpan<F extends (span: api.Span) => unknown>(name: string, ...args: unknown[]): ReturnType<F> {
    const fn = args[args.length - 1] as F;
    const span = this.startSpan(name);
    return api.context.with(api.trace.setSpan(api.context.active(), span), () => fn(span)) as ReturnType<F>;
  }
}

class AlsContextManager implements api.ContextManager {
  private readonly als = new AsyncLocalStorage<api.Context>();
  active(): api.Context {
    return this.als.getStore() ?? api.ROOT_CONTEXT;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    context: api.Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.als.run(context, () => fn.apply(thisArg, args));
  }
  bind<T>(_context: api.Context, target: T): T {
    return target;
  }
  enable(): this {
    return this;
  }
  disable(): this {
    this.als.disable();
    return this;
  }
}

/** W3C trace-context, inject-only — all a client needs. */
const traceparentPropagator: api.TextMapPropagator = {
  inject(context, carrier, setter) {
    const sc = api.trace.getSpanContext(context);
    if (!sc || !api.isSpanContextValid(sc)) return;
    setter.set(carrier, 'traceparent', `00-${sc.traceId}-${sc.spanId}-0${sc.traceFlags.toString(16)}`);
  },
  extract(context) {
    return context;
  },
  fields() {
    return ['traceparent'];
  },
};

export interface FakeOtel {
  spans: RecordedSpan[];
  uninstall(): void;
}

/** Register the recording provider + context manager + propagator on the API globals. */
export function installFakeOtel(): FakeOtel {
  const spans: RecordedSpan[] = [];
  const provider: api.TracerProvider = {
    getTracer: (name: string, version?: string) => new RecordingTracer(spans, name, version),
  };
  api.trace.setGlobalTracerProvider(provider);
  api.context.setGlobalContextManager(new AlsContextManager());
  api.propagation.setGlobalPropagator(traceparentPropagator);
  return {
    spans,
    uninstall() {
      api.trace.disable();
      api.context.disable();
      api.propagation.disable();
    },
  };
}

export { api };
