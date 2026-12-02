import { ExecutionContext, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { SKIP_AUTH_KEY, type UserSession } from '@arcaai/applications';
import { ClsService } from 'nestjs-cls';
import { STREAM_SCOPE_METADATA, type StreamScopeConfig } from '../modules/auth/decorators/stream-scope.decorator';
import { StreamTicketService, redeemStreamTicket } from '../modules/auth/stream-ticket.service';
import type { RequestWithAuth } from '../types/request-with-auth';
import { attachFailureLogContext } from '../filters/failure-log';

/**
 * Request-scoped marker holding the stream ticket already consumed + validated
 * on an earlier guard pass for THIS request.
 *
 * `UnifiedAuthGuard` is applied BOTH as the global `APP_GUARD` and via
 * `@Authorize()`'s `@UseGuards(UnifiedAuthGuard)`, so its `canActivate`
 * — and therefore this guard's `canActivate` — runs twice per request. Stream
 * tickets are single-use (`StreamTicketService.consumeTicket` does GET+DEL), so
 * without this marker the first pass consumes the ticket and the second pass
 * 401s on the now-deleted key. The marker is scoped to the request object, so
 * cross-request ticket reuse still fails as intended.
 */
const CONSUMED_STREAM_TICKET = Symbol('consumedStreamTicket');

type RequestWithConsumedTicket = RequestWithAuth & { [CONSUMED_STREAM_TICKET]?: string };

/**
 * JwtAuthGuard
 *
 * Two authentication paths:
 *   1. `Authorization: Bearer <jwt>` — handled by the underlying passport-jwt
 *      strategy via `super.canActivate(context)`.
 *   2. `?ticket=<ticket>` query parameter — handled here. The ticket is
 *      atomically consumed from Redis, its scope is validated against the
 *      route's `@StreamScope` declaration, and `req.user` is populated from
 *      the ticket payload.
 *
 * The ticket path exists so SSE clients (e.g. the Vox SDK) can authenticate
 * without putting the long-lived JWT in the URL — a HIPAA-sensitive pattern
 * because the JWT would leak into proxy logs, browser history, etc. Tickets
 * are single-use and TTL=30s.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    private readonly streamTicketService: StreamTicketService,
    private readonly clsService: ClsService,
  ) {
    super();
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(SKIP_AUTH_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) {
      return true;
    }

    // The typed RequestWithAuth avoids an inline anonymous structural type.
    // The ticket path writes to `request.user`; using the typed interface
    // keeps the assignment type-checked against the canonical `UserSession`
    // shape.
    const request = context.switchToHttp().getRequest<RequestWithAuth>();

    const ticket = this.extractTicket(request?.query?.ticket);
    if (ticket) {
      return this.handleTicketAuth(context, request, ticket);
    }

    return super.canActivate(context) as boolean | Promise<boolean>;
  }

  /**
   * Extracts the ticket value from the query string. Express may parse
   * repeated `?ticket=…&ticket=…` into an array; we take the first value.
   */
  private extractTicket(raw: unknown): string | null {
    if (typeof raw === 'string' && raw.length > 0) return raw;
    if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === 'string' && raw[0].length > 0) {
      return raw[0];
    }
    return null;
  }

  private async handleTicketAuth(context: ExecutionContext, request: RequestWithConsumedTicket, ticket: string): Promise<boolean> {
    // Reuse a ticket already consumed earlier in THIS request: `UnifiedAuthGuard`
    // runs twice per request (global APP_GUARD + @Authorize()'s @UseGuards), and
    // the single-use ticket would be rejected on the second pass. The first pass
    // populated `request.user` + CLS, so a repeat pass for the same ticket
    // short-circuits without re-consuming.
    if (request[CONSUMED_STREAM_TICKET] === ticket) {
      return true;
    }

    // TASK-1184 W8 F8 (OD-W7-46) — a ticket-store outage (before or during the consume) is a
    // retryable 503, not a 401: the client re-mints and retries instead of giving up. With the store
    // up an unknown ticket stays the generic 401 (no enumeration oracle).
    const redemption = await redeemStreamTicket(this.streamTicketService, ticket);
    if (redemption.status === 'store_unavailable') {
      // Guards run BEFORE interceptors, so `ExceptionInterceptor`'s 503 → `Retry-After` never sees
      // this rejection; the header is written here and the envelope filter keeps it.
      this.setRetryAfter(context, redemption.retryAfterSeconds);
      throw attachFailureLogContext(
        new ServiceUnavailableException({
          statusCode: 503,
          message: 'Stream ticket store is unavailable; retry shortly.',
          retryAfterSeconds: redemption.retryAfterSeconds,
        }),
        { reason: 'stream_ticket_store_unavailable' },
      );
    }
    // TASK-1180 TS-7: each rejection attaches its reason to the 401; the
    // terminal filter writes the one failure line. No log-and-throw here.
    if (redemption.status === 'invalid') {
      throw attachFailureLogContext(new UnauthorizedException('Invalid or expired stream ticket'), { reason: 'stream_ticket_invalid' });
    }
    const stored = redemption.ticket;

    const scopeConfig = this.reflector.getAllAndOverride<StreamScopeConfig | undefined>(STREAM_SCOPE_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!scopeConfig) {
      throw attachFailureLogContext(new UnauthorizedException('Ticket authentication not allowed on this route'), {
        reason: 'stream_scope_undeclared',
      });
    }

    const resourceId = scopeConfig.workingTenant ? stored.tenantId : request?.params?.[scopeConfig.param];
    if (!resourceId) {
      throw attachFailureLogContext(new UnauthorizedException('Stream-scope route is missing the required path param'), {
        reason: 'stream_scope_param_missing',
        param: scopeConfig.param,
      });
    }

    const expectedScope = `${scopeConfig.namespace}:${resourceId}`;
    if (stored.scope !== expectedScope) {
      throw attachFailureLogContext(new UnauthorizedException('Stream ticket scope does not match this route'), {
        reason: 'stream_scope_mismatch',
        expected: expectedScope,
        actual: stored.scope,
      });
    }

    // When the ticket was minted under an active impersonation, restore the
    // `impersonatedBy` claim on `req.user`. This is the only signal
    // `ImpersonationAuditInterceptor` consults to decide whether to emit an
    // impersonation audit event for streaming requests.
    //
    // The cast is deliberate — the ticket-auth path only restores the three
    // claims downstream consumers
    // (`ImpersonationAuditInterceptor`, CLS lookups) actually read.
    // Building a full `UserSession` here would require re-fetching email /
    // roles / permissions just to satisfy the type, which is wasted work
    // for a session that's already pre-authenticated upstream by the
    // ticket issuer.
    const restoredUser: Partial<UserSession> & { id: string } = {
      id: stored.userId,
      tenantId: stored.tenantId,
      ...(stored.impersonatedBy ? { impersonatedBy: stored.impersonatedBy } : {}),
    };
    request.user = restoredUser as UserSession;

    // Mark the ticket consumed for this request so the second guard pass (see
    // CONSUMED_STREAM_TICKET) reuses this result instead of re-consuming.
    request[CONSUMED_STREAM_TICKET] = ticket;

    // Make the restored user visible to CLS-aware interceptors
    // (ImpersonationAuditInterceptor, BaseService.tenantId, etc.). Wrapped in
    // try/catch because some bootstrap paths (e.g. /metrics) have no CLS
    // context — we never want auth to crash the request on that.
    try {
      this.clsService.set('user', restoredUser);
      if (stored.tenantId) {
        this.clsService.set('tenantId', stored.tenantId);
      }
      // TASK-1038 OD-35 — a run ticket carries the run reader its mint proved; run reads are bound
      // to the run's starter, which the restored human above is not for an API-key ticket.
      if (stored.runReader) {
        this.clsService.set('runReader', stored.runReader);
      }
    } catch {
      // best-effort; the JWT path remains the primary CLS populator.
    }

    return true;
  }

  /** `Retry-After` on the HTTP response, unless an upstream layer already chose one. */
  private setRetryAfter(context: ExecutionContext, seconds: number): void {
    const http = context.switchToHttp();
    // A unit double may carry no response; there is then no header to write.
    const response = (typeof http.getResponse === 'function' ? http.getResponse() : undefined) as
      { setHeader?: (name: string, value: string) => void; getHeader?: (name: string) => unknown } | undefined;
    if (typeof response?.setHeader !== 'function') return;
    if (response.getHeader?.('Retry-After') !== undefined) return;
    response.setHeader('Retry-After', String(seconds));
  }
}
