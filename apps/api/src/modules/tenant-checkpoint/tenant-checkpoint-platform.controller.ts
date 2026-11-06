import { Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Inject, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import {
  AdoptArchiveRequest,
  BulkRunResponse,
  BulkRunStartedResponse,
  CheckpointBulkService,
  CheckpointRecoveryService,
  IActiveUserContext,
  InitCheckpointUploadResponse,
  InitRecoveryUploadRequest,
  isSuperAdmin,
  ITenantCheckpointService,
  RecoverableArchiveResponse,
  RecoveredTenantResponse,
  RecoverTenantRequest,
  StartBulkRunRequest,
  TenantCheckpointDtoMapper,
  TenantCheckpointResponse,
} from '@arcaai/applications';
import { CanManage, ForbidApiKey, ForbidServiceAccount } from '../../decorators';

const RECENT_RUNS = 20;

/**
 * TASK-1162: checkpoint work across tenants, for a platform admin in a human session. These routes
 * name no tenant in the path, so `TenantCheckpointController`'s tenant pin does not apply; the
 * imperative check below is the boundary (a 403 privilege failure, as for clinical restores). A
 * tenant admin holds `manage:Tenant` for their own tenant, so the decorator alone is not enough.
 */
@ApiBearerAuth()
@ApiTags('tenant-checkpoints')
@ForbidApiKey()
@ForbidServiceAccount()
@Controller('admin/tenant-checkpoints')
export class TenantCheckpointPlatformController {
  constructor(
    private readonly bulk: CheckpointBulkService,
    private readonly recovery: CheckpointRecoveryService,
    @Inject(ITenantCheckpointService) private readonly checkpoints: ITenantCheckpointService,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  private assertPlatformAdmin(): string {
    const user = this.cls.get('user');
    if (!isSuperAdmin(user)) {
      throw new ForbiddenException({ code: 'PLATFORM_ADMIN_REQUIRED', message: 'This requires a platform administrator.' });
    }
    return user.id;
  }

  @Post('runs')
  @HttpCode(HttpStatus.ACCEPTED)
  @CanManage('Tenant')
  @ApiOperation({
    summary: 'Checkpoint every tenant',
    description: 'Queues one checkpoint per tenant, except SYSTEM. A busy tenant is skipped and recorded. Exports run one at a time.',
  })
  @ApiResponse({ status: 202, type: BulkRunStartedResponse })
  @ApiResponse({ status: 403, description: 'Not a platform administrator.' })
  @ApiResponse({ status: 409, description: 'TENANT_CHECKPOINT_BULK_BUSY: a run is already in progress.' })
  startRun(@Body() request: StartBulkRunRequest): Promise<BulkRunStartedResponse> {
    const actorId = this.assertPlatformAdmin();
    return this.bulk.start({ trigger: 'MANUAL', actorId, includesMedia: request.includesMedia });
  }

  @Get('runs')
  @CanManage('Tenant')
  @ApiOperation({ summary: 'List recent all-tenants runs', description: 'The most recent runs, newest first, each with its per-tenant outcome.' })
  @ApiResponse({ status: 200, type: [BulkRunResponse] })
  @ApiResponse({ status: 403, description: 'Not a platform administrator.' })
  listRuns(): Promise<BulkRunResponse[]> {
    this.assertPlatformAdmin();
    return this.bulk.listRuns(RECENT_RUNS);
  }

  @Get('runs/:runId')
  @CanManage('Tenant')
  @ApiOperation({ summary: 'Get one all-tenants run', description: 'The run status and the outcome for each tenant.' })
  @ApiParam({ name: 'runId', description: 'Run id', type: String })
  @ApiResponse({ status: 200, type: BulkRunResponse })
  @ApiResponse({ status: 403, description: 'Not a platform administrator.' })
  @ApiResponse({ status: 404, description: 'Run not found.' })
  getRun(@Param('runId') runId: string): Promise<BulkRunResponse> {
    this.assertPlatformAdmin();
    return this.bulk.getRun(runId);
  }

  @Get('archives')
  @CanManage('Tenant')
  @ApiOperation({
    summary: 'List archives that still need attention',
    description:
      'What a wipe left in the checkpoint bucket: archives with no record, being verified, refused, or verified while their tenant is missing. Tenant details come from the unverified archive header and prove nothing until the archive is verified.',
  })
  @ApiResponse({ status: 200, type: [RecoverableArchiveResponse] })
  @ApiResponse({ status: 403, description: 'Not a platform administrator.' })
  listArchives(): Promise<RecoverableArchiveResponse[]> {
    this.assertPlatformAdmin();
    return this.recovery.listArchives();
  }

  @Post('archives/adopt')
  @HttpCode(HttpStatus.ACCEPTED)
  @CanManage('Tenant')
  @ApiOperation({
    summary: 'Adopt an archive',
    description:
      'Gives an archive a checkpoint record and verifies it like an upload. Adopting twice makes no duplicate, and a refused archive is never deleted.',
  })
  @ApiResponse({ status: 202, type: TenantCheckpointResponse })
  @ApiResponse({ status: 400, description: 'Not a checkpoint archive key, or the SYSTEM tenant.' })
  @ApiResponse({ status: 403, description: 'Not a platform administrator.' })
  @ApiResponse({ status: 404, description: 'Archive not found.' })
  async adopt(@Body() request: AdoptArchiveRequest): Promise<TenantCheckpointResponse> {
    this.assertPlatformAdmin();
    return TenantCheckpointDtoMapper.toResponse(await this.recovery.adopt(request.objectKey));
  }

  @Post('recovery-uploads')
  @CanManage('Tenant')
  @ApiOperation({
    summary: 'Start uploading an archive for a missing tenant',
    description:
      "As the tenant upload, for a tenant that no longer exists. Complete it with the tenant's upload routes. Verification refuses another tenant's archive.",
  })
  @ApiResponse({ status: 201, type: InitCheckpointUploadResponse })
  @ApiResponse({ status: 403, description: 'Not a platform administrator, or the SYSTEM tenant.' })
  @ApiResponse({ status: 413, description: 'CHECKPOINT_TOO_LARGE: over the upload size limit.' })
  initRecoveryUpload(@Body() request: InitRecoveryUploadRequest): Promise<InitCheckpointUploadResponse> {
    this.assertPlatformAdmin();
    return this.checkpoints.initRecoveryUpload(request.tenantId, { filename: request.filename, sizeBytes: request.sizeBytes });
  }

  @Post(':checkpointId/recover-tenant')
  @CanManage('Tenant')
  @ApiOperation({
    summary: 'Recover a missing tenant',
    description:
      'Re-creates a tenant with its original id and key from a verified checkpoint, ready for a restore. Requires your password and the tenant key. Run a restore of every category next: its buckets and content come from there.',
  })
  @ApiParam({ name: 'checkpointId', description: 'A READY checkpoint of the missing tenant', type: String })
  @ApiResponse({ status: 201, type: RecoveredTenantResponse })
  @ApiResponse({ status: 400, description: 'The typed key does not match.' })
  @ApiResponse({ status: 401, description: 'Wrong password.' })
  @ApiResponse({ status: 403, description: 'Not a platform administrator.' })
  @ApiResponse({ status: 404, description: 'Checkpoint not found.' })
  @ApiResponse({ status: 409, description: 'CHECKPOINT_NOT_READY, or TENANT_ALREADY_EXISTS: the id or key is in use.' })
  @ApiResponse({ status: 428, description: 'Break-glass confirmation required.' })
  recoverTenant(@Param('checkpointId') checkpointId: string, @Body() request: RecoverTenantRequest): Promise<RecoveredTenantResponse> {
    this.assertPlatformAdmin();
    return this.recovery.recoverTenant(checkpointId, request);
  }
}
