import {
  BadRequestException,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Query,
  Sse,
  UseGuards,
  type MessageEvent,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import type { Observable } from 'rxjs';
import {
  CONSULTATION_LIVE_TICKET_NAMESPACE,
  ConsultationLiveAccessService,
  ConsultationLiveListResponse,
  ConsultationLiveService,
  type IActiveUserContext,
} from '@arcaai/applications';
import { CanRead, ForbidApiKey, RequiredSvcScopes } from '../../decorators';
import { resolveActiveTenant } from '../../interceptors/resolve-active-tenant';
import { StreamScope } from '../auth';

export function parseLiveSince(raw: unknown): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new BadRequestException({ code: 'SINCE_INVALID', message: '`since` must be a non-negative integer event sequence number.' });
  }
  return Number(raw);
}

/**
 * Refuses the stream before it opens. It has to be a guard: Nest commits an SSE response's headers a
 * tick after subscribing, so an async check inside the handler could only ever answer 200 and an
 * error frame. Guards run before `ContextInterceptor`, which is what elevates a super admin's
 * selected tenant, so the same decision is taken here for the check. The handler reads the elevated
 * tenant from CLS afterwards.
 */
@Injectable()
export class ConsultationLiveStreamGuard implements CanActivate {
  constructor(
    private readonly access: ConsultationLiveAccessService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; query: Record<string, unknown> }>();
    parseLiveSince(request.query.since);
    const user = this.cls.get('user');
    const decision = resolveActiveTenant(user, request.headers['x-tenant-id']);
    await this.access.assertCanMonitor({
      user,
      serviceAccount: (this.cls as unknown as { get(key: string): unknown }).get('serviceAccount'),
      tenantId: this.cls.get('tenantId') || (decision.type === 'elevate' ? decision.tenantId : undefined),
    });
    return true;
  }
}

/**
 * The live monitor: the working tenant's active sessions and their change stream. Read-only, one
 * tenant at a time. Registered before `AdminConsultationController`, whose `GET :id` would otherwise
 * capture `live`.
 */
@ApiBearerAuth()
@ApiTags('admin-consultations')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:consultation-admin:manage')
@Controller('admin/consultations')
@CanRead('Consultation')
export class AdminConsultationLiveController {
  constructor(private readonly live: ConsultationLiveService) {}

  // AUTH-NOTE: the class decorator UNDERSTATES this gate. A doctor and a department admin hold
  // read:Consultation, but OD-4 limits the monitor to a SUPER_ADMIN or a TENANT_ADMIN of the working
  // tenant (or a service account): ConsultationLiveAccessService, 403 `CONSULTATION_LIVE_FORBIDDEN`.
  // Row-independent, so it runs first. Isolation comes from the caller's working tenant; no tenant
  // is named in the request, and a super admin with none is refused rather than served every tenant.
  @Get('live')
  @ApiOperation({
    summary: 'List the working tenant`s active consultation sessions',
    description:
      'Every session in OPEN, RECORDING, PAUSED or STOPPED, newest activity first, with doctor and department names, encounter count, `stateSince` and `lastSegmentAt`. ' +
      'Not paginated: the view groups the whole set. At most 500 sessions; `truncated` says when the cap cut the list. ' +
      '`seq` is the stream head at read time: open `GET admin/consultations/live/events?since=<seq>` to follow on without a gap. ' +
      '`silentAfterMs` is the tenant`s silence threshold. Audited once, with counts only.',
  })
  @ApiResponse({ status: 200, type: ConsultationLiveListResponse })
  @ApiResponse({ status: 400, description: '`CONSULTATION_LIVE_TENANT_REQUIRED`: a super administrator has no working tenant selected.' })
  @ApiResponse({ status: 403, description: '`CONSULTATION_LIVE_FORBIDDEN`: not a super administrator or a tenant administrator of this tenant.' })
  listActive(): Promise<ConsultationLiveListResponse> {
    return this.live.listActive();
  }

  // AUTH-NOTE: as `listActive`, enforced before the stream opens by ConsultationLiveStreamGuard. There
  // is no id in this route, so `TenantOwnedResourceSseGuard` has nothing to check and leaves it alone.
  // A ticket is bound to the tenant it was minted for (`AuthController.assertConsultationLiveScope`,
  // re-checked by `JwtAuthGuard`), and the request then runs as that tenant.
  @Get('live/events')
  @Sse()
  @UseGuards(ConsultationLiveStreamGuard)
  @StreamScope({ namespace: CONSULTATION_LIVE_TICKET_NAMESPACE, workingTenant: true })
  @ApiOperation({
    summary: 'Stream the working tenant`s consultation changes via SSE',
    description:
      'Server-Sent Events, one JSON frame per change: `{type, consultationId, status, processing, processingReason, closedReason, encounterSeq, version, at, seq}`. ' +
      'State and ids only, never a name or clinical text. `seq` is this stream`s own, rising by 1 per frame. ' +
      '`type` is a lifecycle event, or `activity`: finalized transcript segments were stored (at most once per consultation per 5 seconds); take only `at` from it. ' +
      'Pass `since` to replay what you missed from the last 1000 frames. When those cannot cover the gap you get one `{type: "resync", seq, at}` frame instead: re-read `GET admin/consultations/live`. ' +
      'Without `since` the stream starts live. Accepts `Authorization: Bearer <jwt>`, a service-account token, or a single-use `?ticket=<ticket>` from `POST /auth/stream-ticket` with scope `consultation_live:<working tenant id>`.',
  })
  @ApiQuery({
    name: 'since',
    required: false,
    type: Number,
    description: 'Replay frames with a greater `seq`. Use the list`s `seq`, or the last one received.',
  })
  @ApiResponse({
    status: 400,
    description:
      '`since` is not a non-negative integer, or `CONSULTATION_LIVE_TENANT_REQUIRED`: a super administrator has no working tenant selected.',
  })
  @ApiResponse({ status: 401, description: 'A ticket that is unknown, spent, or scoped to anything but this tenant`s stream.' })
  @ApiResponse({ status: 403, description: '`CONSULTATION_LIVE_FORBIDDEN`: not a super administrator or a tenant administrator of this tenant.' })
  streamEvents(@Query('since') since?: string): Observable<MessageEvent> {
    return this.live.subscribe(parseLiveSince(since));
  }
}
