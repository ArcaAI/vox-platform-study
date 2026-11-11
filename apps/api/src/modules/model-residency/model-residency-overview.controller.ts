import {
  IModelResidencyCapacityService,
  IModelResidencyServicesOverviewService,
  ModelResidencyCapacityQuery,
  ModelResidencyCapacityResponse,
  ModelResidencyServicesResponse,
} from '@arcaai/applications';
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, ForbidApiKey, RequiredSvcScopes } from '../../decorators';

const FORBIDDEN = 'Not a platform administrator, or a working tenant is selected (this surface is platform-wide and tenant-less).';

/**
 * TASK-1178 — the read models of the Model Residency workspace: GPU / host capacity (C-1) and the
 * built-in inference services (C-2). A sibling of `ModelResidencyController` on the same
 * `admin/model-residency` prefix with the same class-level gate: `@ForbidApiKey()` keeps the business
 * plane out and a service account needs `svc:admin:model-residency:manage`.
 */
@ApiBearerAuth()
@ApiTags('admin-model-residency')
@ForbidApiKey()
@Controller('admin/model-residency')
@CanManage('ModelResidencyPolicy')
export class ModelResidencyOverviewController {
  constructor(
    @Inject(IModelResidencyCapacityService)
    private readonly capacityService: IModelResidencyCapacityService,
    @Inject(IModelResidencyServicesOverviewService)
    private readonly servicesOverview: IModelResidencyServicesOverviewService,
  ) {}

  // AUTH-NOTE: the class-level `@CanManage('ModelResidencyPolicy')` UNDERSTATES the real gate, exactly as on
  // `ModelResidencyController`: SUPER_ADMIN in a tenant-LESS context, enforced imperatively in each service's
  // `assertPlatformAdmin` (row-independent, so it runs first; a 403 privilege boundary). Never widen or "fix"
  // this decorator without reading the services first.
  @Get('capacity')
  @RequiredSvcScopes('svc:admin:model-residency:manage')
  @ApiOperation({
    summary: 'Read GPU and host capacity per node',
    description:
      'Read-only. Per node: CPU cores and host memory (node-exporter) and each GPU card (DCGM, `max by (gpu)`) with used / total memory, ' +
      'utilisation, temperature and the headroom line — the used level above which the card is over headroom, from the vLLM fleet rule ' +
      '(headroom + 24 h peak of other workloads), so `headroomMiB` is negative over the line. Series cover `window` (1h at 60 s, 6h at 300 s, ' +
      '24h at 900 s). A source Prometheus has no series for is `unavailable` with a reason, never an error. Platform administrators only.',
  })
  @ApiResponse({ status: 200, type: ModelResidencyCapacityResponse })
  @ApiResponse({ status: 400, description: 'An unknown `window`.' })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  async capacity(@Query() query: ModelResidencyCapacityQuery): Promise<ModelResidencyCapacityResponse> {
    return this.capacityService.getCapacity(query.window ?? '1h');
  }

  @Get('services')
  @RequiredSvcScopes('svc:admin:model-residency:manage')
  @ApiOperation({
    summary: 'Read the built-in inference services',
    description:
      'Read-only. One row per built-in inference service — model servers first (vLLM pools, LM Studio, Ollama, text-to-speech), then ' +
      'stt, stt-worker, nlp, guardrail, text and harness — with health, replicas ready / desired, resources (cards, reserved VRAM, CPU), ' +
      'models, load now and scaling mode. `scaling.recommendation` is the vLLM autoscale recommendation for a pool with a saved policy; ' +
      'nothing scales on its own (`enforced` is always false). Platform administrators only.',
  })
  @ApiResponse({ status: 200, type: ModelResidencyServicesResponse })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  async services(): Promise<ModelResidencyServicesResponse> {
    return this.servicesOverview.getOverview();
  }
}
