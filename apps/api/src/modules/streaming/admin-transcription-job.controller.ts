import {
  GetTranscriptionJobDetailQuery,
  ListTranscriptionJobsQuery,
  TranscriptionJobDetailResponse,
  TranscriptionJobDetailService,
  TranscriptionJobService,
} from '@arcaai/applications';
import { Controller, Get, Optional, Param, Query, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, CanRead, ForbidApiKey, RequiredSvcScopes } from '../../decorators';

/**
 * Admin transcription-job surface (tenant-wide scope).
 *
 * Separate-controller (Pattern A) admin counterpart to
 * {@link TranscriptionJobController}. Where the end-user controller scopes
 * list/stats/status to the caller (`createdBy = self`), this surface reports
 * EVERY job in the caller's tenant.
 *
 * Access:
 *   - Class-level `@CanManage('Tenant')` documents the admin plane and keeps
 *     the F6 boot audit satisfied (no empty `@Authorize()` on /admin routes),
 *     exactly like `TenantBucketController`.
 *   - Each read carries a handler-level `@CanRead('TranscriptionJob')`
 *     which OVERRIDES the class gate (the guard uses `getAllAndOverride`).
 *     A class-only `manage Tenant` had locked tenant admins out (the seed gives
 *     them read/update Tenant, not manage); the policy seed grants them
 *     `TranscriptionJob` for exactly these reads.
 *
 * TASK-1006: the subject is the resource these routes read. It was
 * `AsrPipeline`, the retired pipeline stack's subject, which outlived the
 * tables it named.
 *
 * Tenant isolation:
 *   - The `tenantScopeFilter` Prisma extension injects `tenantId` into every
 *     read, so these tenant-wide queries can never cross a tenant boundary.
 */
@ApiBearerAuth()
@ApiTags('admin-transcription-jobs')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:transcription-job:read')
@Controller('admin/audio/transcription-jobs')
@CanManage('Tenant')
export class AdminTranscriptionJobController {
  constructor(
    private readonly jobService: TranscriptionJobService,
    // TASK-1114 OD-10 — the detail read. Trailing and @Optional() so a positional fixture keeps
    // constructing; absent ⇒ the detail route answers a named 503.
    @Optional() private readonly detailService?: TranscriptionJobDetailService,
  ) {}

  /**
   * TASK-999 (D-5(a)) — the list now carries BOTH kinds: batch jobs and the
   * realtime sessions that became `jobType = STREAMING` rows.
   *
   * `page`/`limit`/`jobType` moved onto a validated DTO because the global pipe
   * runs `whitelist + forbidNonWhitelisted`: an undeclared query field must 400
   * rather than be silently dropped, which is what three loose `@Query('name')`
   * params did. `page` and `limit` keep their names and defaults, so the
   * console's existing call is byte-identical.
   */
  @Get()
  @CanRead('TranscriptionJob')
  @ApiOperation({
    summary: 'List ALL transcription jobs in the tenant (paginated)',
    description:
      'Tenant-wide list of transcription jobs. Since TASK-999 this includes realtime sessions (`jobType = STREAMING`) alongside batch jobs; pass `jobType` to restrict to one kind, omit it for both.',
  })
  async list(@Query() query: ListTranscriptionJobsQuery) {
    return this.jobService.list(query.page ?? 1, query.limit ?? 20, query.jobType);
  }

  @Get('stats')
  @CanRead('TranscriptionJob')
  @ApiOperation({ summary: 'Get tenant-wide transcription job status counts' })
  async getStats() {
    return this.jobService.getStatusCounts();
  }

  @Get('status/:status')
  @CanRead('TranscriptionJob')
  @ApiOperation({ summary: 'Get tenant-wide transcription jobs by status' })
  @ApiParam({ name: 'status', description: 'Job status filter' })
  async getByStatus(@Param('status') status: string) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return this.jobService.getByStatus(status as any);
  }

  /**
   * TASK-1114 OD-10 / AC-14 — one job's ASR detail: timing, audio, detected language, `servedBy`
   * and the transcript segments with their words. The transcript is PHI: masked by default (text
   * null, words omitted); `reveal=true` unmasks and is audited. The audience is narrower than
   * `read:TranscriptionJob`: SUPER_ADMIN, or TENANT_ADMIN of this tenant — the service checks it
   * BEFORE reading the row, the same gate as the composed-prompt reads.
   */
  @Get(':id/detail')
  @CanRead('TranscriptionJob')
  @ApiOperation({
    summary: 'One transcription job’s ASR detail (segments, words, language, servedBy) — masked unless revealed',
    description:
      'Segment text is null and words are omitted unless `reveal=true`; every reveal is written to the audit log. `payload` says whether the ' +
      'encrypted result metadata the segments come from is present. SUPER_ADMIN or TENANT_ADMIN of the working tenant only.',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: TranscriptionJobDetailResponse })
  @ApiResponse({ status: 403, description: '`TRANSCRIPTION_DETAIL_FORBIDDEN` — the caller is neither SUPER_ADMIN nor TENANT_ADMIN of this tenant.' })
  @ApiResponse({ status: 404, description: 'Another tenant’s job or an unknown one — one answer.' })
  async getDetail(@Param('id') id: string, @Query() query: GetTranscriptionJobDetailQuery): Promise<TranscriptionJobDetailResponse> {
    if (!this.detailService) {
      throw new ServiceUnavailableException({ code: 'TRANSCRIPTION_DETAIL_UNAVAILABLE', message: 'The transcription detail read is not wired.' });
    }
    return this.detailService.getDetail(id, query?.reveal === true);
  }
}
