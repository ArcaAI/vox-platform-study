import { Body, Controller, ForbiddenException, Get, Inject, Param, Patch, Post, Query, Req, Sse, type MessageEvent } from '@nestjs/common';
import { ParsePlatformIdPipe } from './pipes/parse-platform-id.pipe';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Observable } from 'rxjs';
import {
  INotificationInboxService,
  MarkNotificationReadRequest,
  NotificationInboxItemResponse,
  NotificationInboxPageResponse,
  NotificationInboxQueryRequest,
  NotificationReadAllResponse,
  NotificationUnreadCountResponse,
  ReadAllNotificationsRequest,
  type InboxOwnerRequest,
} from '@arcaai/applications';
import { Authorize, CanRead, CanUpdate, RequiredScopes, RequiredSvcScopes } from '../../decorators';
import type { RequestWithAuth } from '../../types/request-with-auth';
import { StreamScope } from '../auth';

/** The summary-attribution `ClinicalCaller` (the barrel's same-named export is the lifecycle one). */
type ClinicalCaller = InboxOwnerRequest['caller'];

const CLINICIAN_ERRORS =
  '`CLINICIAN_REQUIRED` (a service account named no clinician), `CLINICIAN_NOT_ALLOWED` (a human named someone else, or an API key named ' +
  'someone other than its bound user / is bound to nobody), or a malformed cursor / `since` / `before`.';

/**
 * TASK-1104 — the clinician notification INBOX, mounted at `notifications` (business plane).
 *
 * ─── Authorization shape ───────────────────────────────────────────────────────────────────────
 *
 * Class-level `@Authorize()`; each route adds `@CanRead` / `@CanUpdate('Notification')` plus the API-key
 * scope and the service-account scope. Every user already holds read/update on a Notification
 * conditioned on `targetUserId = user.id` (seed policy), so the ability is the floor and
 * the OWNER is the gate: the service resolves whose inbox a request addresses (`resolveInboxOwner`) and
 * this controller never chooses it. It reports WHICH credential is calling and forwards
 * `clinicianUserId` exactly as the caller sent it. Administrators keep `admin/notifications`.
 */
@ApiBearerAuth()
@ApiTags('notifications')
@Controller('notifications')
@Authorize()
export class NotificationInboxController {
  constructor(
    @Inject(INotificationInboxService)
    private readonly inbox: INotificationInboxService,
  ) {}

  /**
   * WHICH credential is calling — read off the REQUEST, not CLS: the API-key path publishes
   * `{ id, tenantId }` into CLS `user` with no key id, so a key is indistinguishable there from a
   * human. A single-use stream ticket restores a user session, so it arrives here as a JWT.
   */
  private callerOf(req: RequestWithAuth): ClinicalCaller {
    if (req.serviceAccount) return { credentialClass: 'service-account', principalId: req.serviceAccount.id };
    if (req.apiKey) return { credentialClass: 'api-key', principalId: req.apiKey.id, boundUserId: req.apiKey.userId ?? null };
    return { credentialClass: 'jwt', principalId: req.user?.id ?? '' };
  }

  private ownerOf(req: RequestWithAuth, clinicianUserId?: string | null): InboxOwnerRequest {
    return { caller: this.callerOf(req), clinicianUserId: clinicianUserId ?? undefined };
  }

  // AUTH-NOTE: owner-scoped self-service, so the decorators state the floor (`read:Notification`, which
  // every user holds on their own rows) and the service enforces the owner: a human reads only their own
  // inbox, an API key only its bound user's, a service account the clinician it names (404 when that
  // person is not a member of its working tenant).
  @Get()
  @CanRead('Notification')
  @RequiredScopes('notification:inbox:read')
  @RequiredSvcScopes('svc:notification:inbox:read')
  @ApiOperation({
    summary: "List a clinician's notification inbox, newest first",
    description:
      'Keyset-paged: pass the previous `nextCursor` as `cursor`. Filters: `read`, `category`, `consultationId`, `since` (created at or after). ' +
      "A human omits `clinicianUserId` and reads their own inbox; an API key reads its bound user's; a service account MUST name the clinician. " +
      '`title` and `message` are fixed product copy, `data` carries ids only, and `patient.displayName` is present only when the client submitted one.',
  })
  @ApiResponse({ status: 200, type: NotificationInboxPageResponse })
  @ApiResponse({ status: 400, description: CLINICIAN_ERRORS })
  @ApiResponse({ status: 404, description: 'The named clinician is not a member of this tenant (also the answer for another tenant`s user).' })
  list(@Query() query: NotificationInboxQueryRequest, @Req() req: RequestWithAuth): Promise<NotificationInboxPageResponse> {
    return this.inbox.list(this.ownerOf(req, query.clinicianUserId), query);
  }

  // AUTH-NOTE: as `list` — owner-scoped, the service resolves the owner.
  @Get('unread-count')
  @CanRead('Notification')
  @RequiredScopes('notification:inbox:read')
  @RequiredSvcScopes('svc:notification:inbox:read')
  @ApiOperation({ summary: 'Count the unread notifications in a clinician inbox', description: 'The badge number. Same owner rules as the list.' })
  @ApiQuery({ name: 'clinicianUserId', required: false, description: 'REQUIRED for a service account; a human or API key omits it.' })
  @ApiResponse({ status: 200, type: NotificationUnreadCountResponse })
  @ApiResponse({ status: 400, description: CLINICIAN_ERRORS })
  @ApiResponse({ status: 404, description: 'The named clinician is not a member of this tenant.' })
  unreadCount(
    @Query('clinicianUserId', new ParsePlatformIdPipe({ optional: true })) clinicianUserId: string | undefined,
    @Req() req: RequestWithAuth,
  ): Promise<NotificationUnreadCountResponse> {
    return this.inbox.unreadCount(this.ownerOf(req, clinicianUserId));
  }

  // AUTH-NOTE: SERVICE-ACCOUNT-ONLY. This is the tenant-wide fan-out feed (OD-3) an integrator
  // pushes its own notifications from; a human or a key has no use for every clinician's frames.
  // The refusal is IMPERATIVE (403 before any subscription opens) and covers a JWT and an API key
  // alike. `@ForbidApiKey()` is deliberately NOT used: on the business plane it needs a named entry in
  // `BUSINESS_PLANE_KEY_FORBIDDEN`, and the key scope below keeps the route inside the key-surface
  // audit — the key is admitted by the guard and refused here, with the same 403.
  // No `@StreamScope`: a ticket restores a USER, and `POST auth/stream-ticket` stays closed to machines.
  @Get('stream')
  @Sse()
  @CanRead('Notification')
  @RequiredScopes('notification:inbox:read')
  @RequiredSvcScopes('svc:notification:inbox:read')
  @ApiOperation({
    summary: 'Stream every notification event of the working tenant via SSE (service accounts only)',
    description:
      'Server-Sent Events, one frame per change: `{type: "created"|"read"|"read_all"|"expired", userId, id?, read?, category?, consultationId?, unread}` (`read` is set on a "read" frame; "expired" follows a retention sweep). ' +
      'Frames carry ids, the category and the unread count only, never content. Authenticated with the service-account token.',
  })
  @ApiResponse({ status: 403, description: 'Not a service account (a human token or an API key).' })
  streamTenant(@Req() req: RequestWithAuth): Observable<MessageEvent> {
    if (!req.serviceAccount) {
      throw new ForbiddenException('The tenant-wide notification stream is available to service accounts only.');
    }
    return this.inbox.streamForTenant(this.callerOf(req));
  }

  // AUTH-NOTE: the stream owner is the ROUTE PARAM, and the service answers 404 for every user the caller
  // is not (`me` is the bearer's own alias). A ticket's scope `user_notifications:<id>` can only be
  // minted for the caller's own id (`AuthController.assertUserNotificationsScopeIsOwn`).
  @Get('stream/:userId')
  @Sse()
  @StreamScope({ namespace: 'user_notifications', param: 'userId' })
  @CanRead('Notification')
  @RequiredScopes('notification:inbox:read')
  @RequiredSvcScopes('svc:notification:inbox:read')
  @ApiOperation({
    summary: "Stream one user's notification events via SSE",
    description:
      'Server-Sent Events, one frame per change to that user\'s inbox: `{type: "created"|"read"|"read_all"|"expired", userId, id?, read?, category?, consultationId?, unread}` (`read` is set on a "read" frame; "expired" follows a retention sweep). ' +
      'Accepts `Authorization: Bearer <jwt>` (`:userId` is `me` or the caller`s own id), an API key (its bound user), or a single-use ' +
      '`?ticket=<ticket>` from `POST /auth/stream-ticket` with scope `user_notifications:<userId>`. A service account streams `GET notifications/stream` instead.',
  })
  @ApiParam({ name: 'userId', description: '`me`, or the caller`s own user id.' })
  @ApiResponse({ status: 404, description: 'Any user other than the caller (also a cross-tenant id).' })
  streamUser(@Param('userId') userId: string, @Req() req: RequestWithAuth): Observable<MessageEvent> {
    return this.inbox.streamForUser(this.callerOf(req), userId);
  }

  // AUTH-NOTE: owner-scoped self-service (`update:Notification` on the caller's own rows). A static path,
  // declared before `:id` so `PATCH :id` never captures it.
  @Post('read-all')
  @CanUpdate('Notification')
  @RequiredScopes('notification:inbox:write')
  @RequiredSvcScopes('svc:notification:inbox:write')
  @ApiOperation({
    summary: "Mark a clinician's unread notifications read",
    description:
      'Optionally narrowed by `before` (created at or before), `category` and `consultationId`. Returns how many rows flipped; 0 is a valid answer.',
  })
  @ApiResponse({ status: 201, type: NotificationReadAllResponse })
  @ApiResponse({ status: 400, description: CLINICIAN_ERRORS })
  @ApiResponse({ status: 404, description: 'The named clinician is not a member of this tenant.' })
  readAll(@Body() body: ReadAllNotificationsRequest, @Req() req: RequestWithAuth): Promise<NotificationReadAllResponse> {
    return this.inbox.markAllRead(this.ownerOf(req, body.clinicianUserId), body);
  }

  // AUTH-NOTE: NO `If-Match`, deliberately. The read flag is owner-scoped and idempotent (re-marking is
  // a 200 with no event), and the response carries no `version`, so optimistic concurrency adds nothing
  // here. The id is resolved INSIDE the owner's inbox: a colleague's or another tenant's id is a 404.
  @Patch(':id')
  @CanUpdate('Notification')
  @RequiredScopes('notification:inbox:write')
  @RequiredSvcScopes('svc:notification:inbox:write')
  @ApiOperation({
    summary: 'Mark one notification read or unread',
    description: "Idempotent. A notification outside the owner's inbox (a colleague`s, another tenant`s, or unknown) is a 404.",
  })
  @ApiParam({ name: 'id', description: 'Notification id' })
  @ApiResponse({ status: 200, type: NotificationInboxItemResponse })
  @ApiResponse({ status: 400, description: CLINICIAN_ERRORS })
  @ApiResponse({ status: 404, description: "Not in the owner's inbox (also the answer for a foreign id)." })
  markRead(
    @Param('id', new ParsePlatformIdPipe()) id: string,
    @Body() body: MarkNotificationReadRequest,
    @Req() req: RequestWithAuth,
  ): Promise<NotificationInboxItemResponse> {
    return this.inbox.markRead(this.ownerOf(req, body.clinicianUserId), id, body.read);
  }
}
