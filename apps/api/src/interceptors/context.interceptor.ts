import { BadRequestException, Injectable, NestInterceptor, ExecutionContext, CallHandler, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Observable } from 'rxjs';
import { tap, finalize } from 'rxjs/operators';
import { trace } from '@opentelemetry/api';
import { redactId } from '@arcaai/applications';
import { attachFailureLogContext, routeOf } from '../filters/failure-log';
import { resolveActiveTenant } from './resolve-active-tenant';

/**
 * Probe and scrape routes get no access line (TASK-1180 N-1 / TS-13): the
 * kubelet and Prometheus hit them every few seconds per pod, and a line per
 * hit answers no operator question — their metrics already count them.
 * Matched on the route TEMPLATE, every spelling the gateway serves.
 */
const PROBE_ROUTE = /^(\/api\/v\d+)?\/(health(\/(live|ready|startup))?|metrics)\/?$/;

export function isProbeRoute(route: string): boolean {
  return PROBE_ROUTE.test(route);
}

/**
 * Internal routes other services POLL (TASK-1180 OD-14, owner 2026-11-13): a
 * completed poll writes no access line, the same rule py-obs applies to the
 * gateway's own polls of the Python services. A failed poll is still written
 * once, by the terminal filter. Route templates, as `routeOf` returns them.
 */
const CONTROL_PLANE_POLL_ROUTES: ReadonlySet<string> = new Set([
  '/api/v1/internal/effective-config',
  '/api/v1/internal/harness/consultations/:id/live-handoff',
]);

export function isControlPlanePollRoute(route: string): boolean {
  return CONTROL_PLANE_POLL_ROUTES.has(route);
}

@Injectable()
export class ContextInterceptor implements NestInterceptor {
  private readonly logger = new Logger(ContextInterceptor.name);

  constructor(private readonly clsService: ClsService) {}

  private tryClsSet(key: string, value: unknown): boolean {
    try {
      this.clsService.set(key, value);
      return true;
    } catch {
      return false;
    }
  }

  private tryClsGet(key: string): unknown {
    try {
      return this.clsService.get(key);
    } catch {
      return undefined;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const httpContext = context.switchToHttp();
    const request = httpContext.getRequest();

    const activeSpan = trace.getActiveSpan();
    const spanContext = activeSpan?.spanContext();
    const traceId = spanContext?.traceId;
    const spanId = spanContext?.spanId;

    if (traceId) {
      this.tryClsSet('traceId', traceId);
      this.tryClsSet('spanId', spanId);
    }

    // The request id is set ONCE, by the CLS middleware (`request-id.ts`),
    // which also aliases it onto `request.requestId`. Read it; never mint one.
    let requestId: string | undefined = request.requestId;
    if (!requestId) {
      try {
        requestId = this.clsService.getId() || undefined;
      } catch {
        requestId = undefined;
      }
      if (requestId) request.requestId = requestId;
    }

    // Store the request IP (normalize IPv6 mapped IPv4)
    const clientIp = request.ip?.startsWith('::ffff:') ? request.ip.split(':').pop() : request.ip;
    this.tryClsSet('requestIp', clientIp);

    // The `x-tenant-id` header MUST NOT override the JWT-derived CLS
    // `tenantId` (`JwtStrategy.validate` is the single source of truth).
    // A divergent header is rejected as 400 Bad Request so the caller
    // cannot pretend they're in a different tenant.
    const tenantIdHeader = request.headers['x-tenant-id'];
    if (tenantIdHeader) {
      const clsUser = this.tryClsGet('user') as { id?: string; tenantId?: string | null; roles?: string[] | null } | undefined;
      const jwtTenantId = clsUser?.tenantId ?? undefined;
      if (jwtTenantId && tenantIdHeader !== jwtTenantId) {
        // One line per failure (TASK-1180 TS-7): the terminal filter writes it, with this context.
        throw attachFailureLogContext(new BadRequestException('x-tenant-id header does not match the authenticated tenant'), {
          reason: 'tenant_header_mismatch',
          tenantIdHeader,
          jwtTenantId,
        });
      }

      // A super-admin authenticates with an EMPTY tenant, so the
      // divergence guard above never fires for them. The
      // console's "manage as tenant" selection arrives as `x-tenant-id`; for a
      // super-admin with no tenant binding we elevate the CLS `tenantId` to it
      // so downstream CLS-scoped services (Departments, Prompts, Storage, …)
      // operate inside the chosen tenant. Gated to super-admins only and
      // audited — anyone else falls through with their tenant unchanged.
      const decision = resolveActiveTenant(clsUser, tenantIdHeader);
      if (decision.type === 'invalid') {
        throw new BadRequestException('Invalid x-tenant-id format');
      }
      if (decision.type === 'elevate') {
        this.tryClsSet('tenantId', decision.tenantId);
        this.logger.log({
          message: 'super-admin elevated active tenant from x-tenant-id header',
          superAdminId: clsUser?.id,
          elevatedTenantId: decision.tenantId,
        });
      }
    }

    // Capture start time for performance logging
    const start = Date.now();

    // TASK-1001 S-8 — `next.handle()` is NOT always a single-emission
    // Observable. For an ordinary JSON route it emits exactly one value then
    // completes, but for an `@Sse()` route (e.g. the live-summary stream) it
    // emits ONE value per frame — every section patch, presummary event and
    // heartbeat — over the entire life of a long-lived connection. `tap`'s
    // `next` callback runs once PER EMITTED VALUE, so logging "Request
    // completed" there fired once per SSE frame instead of once per
    // connection: a single 152s stream produced dozens of log lines with a
    // growing `durationMs` (observed: 2ms, 10804ms, 15003ms, … 166737ms for
    // ONE connection), which multiplied 4 real connections into an apparent
    // 58 in Loki's request-count aggregations.
    //
    // `finalize()` instead runs EXACTLY ONCE when the observable terminates,
    // for any reason — natural completion (the ordinary-response case, and
    // the SSE case once its own `closed: true` frame ends the stream), an
    // error, or the subscription simply being torn down (an SSE client
    // disconnecting before the stream's own terminal event ever arrives).
    // That makes it the correct place for a once-per-request completion log
    // regardless of response shape. The `hasErrored` guard stops it from
    // double-logging a request that failed: that outcome gets its own
    // "Request failed" line from the terminal exception filter, and
    // `finalize` always runs after the `tap.error` callback below that sets
    // the flag, since it fires on every termination path, error included.
    let hasErrored = false;

    const logRequestCompleted = () => {
      if (hasErrored) return;
      // The route TEMPLATE — never `request.url`, which carries the query
      // string and raw ids (TS-8).
      const route = routeOf(request);
      if (isProbeRoute(route) || isControlPlanePollRoute(route)) return;
      const durationMs = Date.now() - start;
      this.logger.log({
        message: 'Request completed',
        requestId,
        traceId,
        spanId,
        method: request.method,
        route,
        durationMs,
        // Hashed (OD-6): keeps abuse correlation, drops the identifier.
        ...(clientIp ? { clientIp: redactId(clientIp) } : {}),
        tenantId: this.tryClsGet('tenantId'),
        statusCode: httpContext.getResponse()?.statusCode,
      });
    };

    return next.handle().pipe(
      tap({
        // A failed request gets exactly ONE failure line, and it is written by
        // the terminal exception filter (`filters/failure-log.ts`), which knows
        // the final status and code. Logging here too is what used to emit a
        // second "Request failed" line — at `error` for every 404.
        error: () => {
          hasErrored = true;
        },
      }),
      finalize(logRequestCompleted),
    );
  }
}
