import { Body, Controller, Headers, HttpCode, HttpStatus, Inject, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { IAiInferenceAttemptService, RecordInferenceAttemptsRequest, RecordInferenceAttemptsResponse, TENANTLESS_PREFIX } from '@arcaai/applications';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { Public } from '../../decorators';
import { InternalTenantLockGuard } from '../../guards/internal-tenant-lock.guard';
import { InternalServiceTokenGuard } from './internal-service-token.guard';

/**
 * `POST /internal/inference-attempts?service=<svc>` — the inference services' batched attempt rows
 * (TASK-1150 C-6). Service-to-service only: `X-Service-Token` (the guard's `?service=` selector picks
 * the secret) and the MANDATORY `X-Tenant-Id`, which names the rows' tenant; a body never does.
 *
 * Excluded from the published API document because it is an internal service contract, not a client
 * surface. It is still mounted and still guarded.
 */
@ApiExcludeController()
@ApiTags('internal-inference-attempts')
@Public()
@UseGuards(InternalServiceTokenGuard, InternalTenantLockGuard)
@Controller('internal/inference-attempts')
export class InferenceAttemptInternalController {
  constructor(
    @Inject(IAiInferenceAttemptService) private readonly attempts: IAiInferenceAttemptService,
    private readonly cls: ClsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async record(
    @Body() body: RecordInferenceAttemptsRequest,
    @Headers('x-tenant-id') tenantIdHeader: string | undefined,
  ): Promise<RecordInferenceAttemptsResponse> {
    const tenantId = tenantIdHeader?.trim();
    if (!tenantId || tenantId.startsWith(TENANTLESS_PREFIX)) {
      throw new ArgumentInvalidException('A tenant `X-Tenant-Id` is required: an inference attempt always belongs to a tenant.');
    }
    // A service-token call has no CLS tenant, and the tenant-scope extension refuses the write without one.
    return this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      return this.attempts.recordBatch(tenantId, body.items);
    });
  }
}
