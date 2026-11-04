import {
  BadRequestException,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Param,
  Query,
  Sse,
  UseGuards,
  type MessageEvent,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import type { Observable } from 'rxjs';
import {
  CONSULTATION_LIVE_TICKET_NAMESPACE,
  ConsultationLiveAccessService,
  ConsultationLiveListResponse,
  ConsultationLiveService,
  CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE,
  ConsultationLiveTranscriptService,
  type IActiveUserContext,
} from '@arcaai/applications';
import { TenantOwnedResource } from '../../common';
import { CanRead, ForbidApiKey, ForbidServiceAccount } from '../../decorators';
import { resolveActiveTenant } from '../../interceptors/resolve-active-tenant';
import { StreamScope } from '../auth';

export function parseLiveSince(raw: unknown): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new BadRequestException({ code: 'SINCE_INVALID', message: '`since` must be a non-negative integer event sequence number.' });
  }
  return Number(raw);
}

export function parseLiveAfterSeq(raw: unknown): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new BadRequestException({ code: 'AFTER_SEQ_INVALID', message: '`afterSeq` must be a non-negative integer segment number.' });
  }
  return Number(raw);
}

interface LiveStreamRequest {
  headers: Record<string, string | undefined>;
  query: Record<string, unknown>;
  params: Record<string, string>;
}

/**
 * The monitor's gate, for a guard. It has to be a guard: Nest commits an SSE response's headers a
 * tick after subscribing, so an async check inside the handler could only ever answer 200 and an
 * error frame. Guards run before `ContextInterceptor`, which is what elevates a super admin's
 * selected tenant, so the same decision is taken here for the check. The handler reads the elevated
 * tenant from CLS afterwards.
 */
function assertCanMonitorStream(
  access: ConsultationLiveAccessService,
  cls: ClsService<IActiveUserContext>,
  request: LiveStreamRequest,
): Promise<string> {
  const user = cls.get('user');
  const decision = resolveActiveTenant(user, request.headers['x-tenant-id']);
  return access.assertCanMonitor({
    user,
    serviceAccount: (cls as unknown as { get(key: string): unknown }).get('serviceAccount'),
    tenantId: cls.get('tenantId') || (decision.type === 'elevate' ? decision.tenantId : undefined),
  });
}

/** Refuses the tenant stream before it opens. */
@Injectable()
export class ConsultationLiveStreamGuard implements CanActivate {
  constructor(
    private readonly access: ConsultationLiveAccessService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<LiveStreamRequest>();
    parseLiveSince(request.query.since);
    await assertCanMonitorStream(this.access, this.cls, request);
    return true;
  }
}

/**
 * Refuses a session's transcript stream before it opens. `TenantOwnedResourceSseGuard` runs first but
 * cannot see a super admin's selected tenant yet, so it lets that caller through to be held to it here.
 */
@Injectable()
export class ConsultationLiveTranscriptStreamGuard implements CanActivate {
  constructor(
    private readonly access: ConsultationLiveAccessService,
    private readonly cls: ClsService<IActiveUserContext>,
    private readonly transcript: ConsultationLiveTranscriptService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<LiveStreamRequest>();
    parseLiveAfterSeq(request.query.afterSeq);
    const tenantId = await assertCanMonitorStream(this.access, this.cls, request);
    await this.transcript.assertInTenant(request.params.id, tenantId);
    return true;
  }
}

/**
 * The live monitor: the working tenant's active sessions and their change stream. Read-only, one
 * tenant at a time. Registered before `AdminConsultationController`, whose `GET :id` would otherwise
 * capture `live`. Closed to both machine credentials (OD-4 names people only), which is why no
 * `svc:` scope is declared here while the rest of the admin plane has one.
 */
@ApiBearerAuth()
@ApiTags('admin-consultations')
@ForbidApiKey()
@ForbidServiceAccount()
@Controller('admin/consultations')
@CanRead('Consultation')
export class AdminConsultationLiveController {
  constructor(
    private readonly live: ConsultationLiveService,
    private readonly liveTranscript: ConsultationLiveTranscriptService,
  ) {}

  // AUTH-NOTE: the class decorator UNDERSTATES this gate. A doctor and a department admin hold
  // read:Consultation, but OD-4 limits the monitor to a SUPER_ADMIN or a TENANT_ADMIN of the working
  // tenant: ConsultationLiveAccessService, 403 `CONSULTATION_LIVE_FORBIDDEN`.
  // Row-independent, so it runs first. Isolation comes from the caller's working tenant; no tenant
  // is named in the request, and a super admin with none is refused rather than served every tenant.
  @Get('live')
  @ApiOperation({
    summary: 'List the working tenant`s active consultation sessions',
    description:
      'Every session in OPEN, RECORDING, PAUSED or STOPPED, newest activity first, with doctor and department names, encounter count, `stateSince`, `lastSegmentAt` and `governingRunStatus`. ' +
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
      '`{type: "governing_run", consultationId, governingRunStatus, at, seq}` says the consultation`s governing workflow run reached a terminal status. ' +
      'Pass `since` to replay what you missed from the last 1000 frames. When those cannot cover the gap you get one `{type: "resync", seq, at}` frame instead: re-read `GET admin/consultations/live`. The same frame says the sequence restarted, and `seq` may then be lower: move to it. ' +
      'It also ends a stream that lost its channel, so open a new one. `{type: "heartbeat", seq, at}` arrives every 15 seconds with the stream`s head: a head above your last `seq` at two heartbeats running means frames were lost, so reopen with `since`. ' +
      'Without `since` the stream starts live. Accepts `Authorization: Bearer <jwt>` or a single-use `?ticket=<ticket>` from `POST /auth/stream-ticket` with scope `consultation_live:<working tenant id>`.',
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

  // AUTH-NOTE: as `listActive`, enforced before the stream opens by ConsultationLiveTranscriptStreamGuard,
  // which also answers 404 for a consultation outside the working tenant. The decorator's `super-admin`
  // scope only lets a super admin reach that check: its selected tenant is not in CLS yet at that point.
  // A ticket is bound to the consultation, and its mint checks the tenant and this gate
  // (`AuthController.assertConsultationLiveTranscriptScope`).
  @Get(':id/transcript/live')
  @Sse()
  @UseGuards(ConsultationLiveTranscriptStreamGuard)
  @TenantOwnedResource({ modelName: 'Consultation', paramName: 'id', scope: 'super-admin' })
  @StreamScope({ namespace: CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE, param: 'id' })
  @ApiOperation({
    summary: 'Stream a consultation`s finalized transcript segments via SSE',
    description:
      'Server-Sent Events, one JSON frame per finalized segment, in the shape of `GET admin/consultations/:id/transcript` plus `type: "segment"`: `{type, id, idx, encounterSeq, offsetMs, durationMs, speaker, text, crossMicDuplicate?}`. Partials are never sent. ' +
      'Replays what is stored after `afterSeq`, in `idx` order, then follows with no gap and no duplicate. `idx` can skip a number. Reconnect with the last `idx` you received. ' +
      'Stays open through a pause and while a stop finalizes, then ends with `{type: "closed", reason, status, lastSeq, at}`: `reason` is `stopped`, `terminal` or `not_recording`. Close the connection on that frame. ' +
      '`{type: "heartbeat", ts}` arrives every 15 seconds, and `{type: "error", consultationId, message}` ends a stream that could not be set up. ' +
      'Each stream opened writes one audit row naming the reader, the consultation and `afterSeq`, never text; a reconnect is a new row. ' +
      'Accepts `Authorization: Bearer <jwt>` or a single-use `?ticket=<ticket>` from `POST /auth/stream-ticket` with scope `consultation_live_transcript:<id>`.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiQuery({ name: 'afterSeq', required: false, type: Number, description: 'Replay segments with a greater `idx`. Absent: from the start.' })
  @ApiResponse({
    status: 400,
    description:
      '`AFTER_SEQ_INVALID`: `afterSeq` is not a non-negative integer. `CONSULTATION_LIVE_TENANT_REQUIRED`: a super administrator has no working tenant selected.',
  })
  @ApiResponse({ status: 401, description: 'A ticket that is unknown, spent, or scoped to anything but this consultation`s stream.' })
  @ApiResponse({
    status: 403,
    description: '`CONSULTATION_LIVE_FORBIDDEN`: not a super administrator or a tenant administrator of this tenant, or a machine credential.',
  })
  @ApiResponse({ status: 404, description: 'Consultation not found, also the answer for another tenant`s id. Resolved before the stream opens.' })
  streamTranscript(@Param('id') id: string, @Query('afterSeq') afterSeq?: string): Observable<MessageEvent> {
    return this.liveTranscript.openStream(id, parseLiveAfterSeq(afterSeq));
  }
}
