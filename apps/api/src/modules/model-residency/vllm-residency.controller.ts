import {
  IVllmResidencyService,
  VllmResidencyChangeResponse,
  VllmResidencyLoadRequest,
  VllmResidencyPinRequest,
  VllmResidencyUnloadRequest,
  VllmResidencyViewResponse,
} from '@arcaai/applications';
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, ForbidApiKey, RequiredSvcScopes } from '../../decorators';

const MANAGE_SCOPE = 'svc:admin:model-residency:manage';
const FORBIDDEN = 'Not a platform administrator, or a working tenant is selected (this surface is platform-wide and tenant-less).';
const TARGET_404 = '`MODEL_UNKNOWN` (no SYSTEM catalogue row of that slug) or `POOL_UNKNOWN`';
const TARGET_400 = '`POOL_REQUIRED` — several pools accept the model`s kind; name one';
const TARGET_409 = '`MODEL_NOT_SERVABLE` (with `reason`), `KIND_NOT_ACCEPTED`, `POOL_UNAVAILABLE`';
const OCC_412 = 'Another admin changed `vllm.pools` between the read and the write; retry';

/**
 * TASK-1164 lane A — DECLARATIVE residency for the shared vLLM pools (OD-2), beside the per-agent
 * routes of `ModelResidencyController`. vllm residency is per POD, so these routes never call a
 * replica: load / pin / unload write the pool's `pins` / `evict` in the `vllm.pools` setting, every
 * replica converges on the invalidate, and `GET` reads each replica's Redis heartbeat.
 */
@ApiBearerAuth()
@ApiTags('admin-model-residency')
@ForbidApiKey()
@Controller('admin/model-residency/vllm')
@CanManage('ModelResidencyPolicy')
export class VllmResidencyController {
  constructor(
    @Inject(IVllmResidencyService)
    private readonly service: IVllmResidencyService,
  ) {}

  // AUTH-NOTE: the class-level `@CanManage('ModelResidencyPolicy')` UNDERSTATES the real gate on
  // every route here: SUPER_ADMIN in a tenant-LESS context, enforced imperatively in
  // `VllmResidencyService.assertPlatformAdmin` (the same D-11 rule as `ModelResidencyController`).
  // Row-independent, so it runs FIRST; an unknown model or pool is still a 404 after it.
  @Get()
  @RequiredSvcScopes(MANAGE_SCOPE)
  @ApiOperation({
    summary: 'vLLM residency per pool and per replica',
    description:
      'Every `vllm.pools` pool: its `pins` / `evict` and budget, each replica with a live heartbeat (`vllm:residency:<pool>:<pod>`, ' +
      'TTL 30 s — an expired key is a replica that is gone), and each pinned, evicted or resident model`s status per replica ' +
      '(`loaded` | `loading` | `unloading` | `absent`). `heartbeat: unavailable` means Redis could not be read: replica state is unknown.',
  })
  @ApiResponse({ status: 200, type: VllmResidencyViewResponse })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  async view(): Promise<VllmResidencyViewResponse> {
    return this.service.getView();
  }

  // AUTH-NOTE: platform-admin only, imperatively — see the note on `view`.
  @Post('load')
  @HttpCode(HttpStatus.OK)
  @RequiredSvcScopes(MANAGE_SCOPE)
  @ApiOperation({
    summary: 'Load a model on every replica of a vLLM pool',
    description:
      'Declarative: adds the slug to the pool`s `pins` (and removes it from `evict`) in `vllm.pools`; every replica loads it and keeps it ' +
      'resident. A model larger than the pool`s `vramBudgetGiB` is refused 409 `VRAM_BUDGET_EXCEEDED` before anything is written. ' +
      'The response carries each replica`s status at the moment of the write; poll `GET` for readiness. Audited with `reason`.',
  })
  @ApiResponse({ status: 200, type: VllmResidencyChangeResponse })
  @ApiResponse({ status: 400, description: TARGET_400 })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: TARGET_404 })
  @ApiResponse({ status: 409, description: `\`VRAM_BUDGET_EXCEEDED\` (with \`vramGiB\`, \`vramBudgetGiB\`), ${TARGET_409}` })
  @ApiResponse({ status: 412, description: OCC_412 })
  async load(@Body() request: VllmResidencyLoadRequest): Promise<VllmResidencyChangeResponse> {
    return this.service.load(request);
  }

  // AUTH-NOTE: platform-admin only, imperatively — see the note on `view`.
  @Post('unload')
  @HttpCode(HttpStatus.OK)
  @RequiredSvcScopes(MANAGE_SCOPE)
  @ApiOperation({
    summary: 'Unload a model from every replica of a vLLM pool',
    description:
      'Declarative: adds the slug to the pool`s `evict` (and removes it from `pins`); each replica drains in-flight leases, shuts the engine ' +
      'down and frees its GPU memory, and refuses the SYSTEM row of the slug while it stays listed (a later load lifts it). A pinned model ' +
      'is refused 409 `ENGINE_PINNED` unless `force: true`. Audited with `reason`.',
  })
  @ApiResponse({ status: 200, type: VllmResidencyChangeResponse })
  @ApiResponse({ status: 400, description: TARGET_400 })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: TARGET_404 })
  @ApiResponse({ status: 409, description: `\`ENGINE_PINNED\`, ${TARGET_409}` })
  @ApiResponse({ status: 412, description: OCC_412 })
  async unload(@Body() request: VllmResidencyUnloadRequest): Promise<VllmResidencyChangeResponse> {
    return this.service.unload(request);
  }

  // AUTH-NOTE: platform-admin only, imperatively — see the note on `view`.
  @Put('pins')
  @HttpCode(HttpStatus.OK)
  @RequiredSvcScopes(MANAGE_SCOPE)
  @ApiOperation({
    summary: 'Pin or unpin a model on a vLLM pool',
    description:
      '`pinned: true` is a load (same budget check). `pinned: false` drops the pin only: the engine stays resident until the pool`s LRU ' +
      'evicts it.',
  })
  @ApiResponse({ status: 200, type: VllmResidencyChangeResponse })
  @ApiResponse({ status: 400, description: TARGET_400 })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: TARGET_404 })
  @ApiResponse({ status: 409, description: `\`VRAM_BUDGET_EXCEEDED\`, ${TARGET_409}` })
  @ApiResponse({ status: 412, description: OCC_412 })
  async pin(@Body() request: VllmResidencyPinRequest): Promise<VllmResidencyChangeResponse> {
    return this.service.pin(request);
  }
}
