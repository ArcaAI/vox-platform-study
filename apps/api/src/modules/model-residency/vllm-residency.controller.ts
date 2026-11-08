import {
  IVllmPlacementService,
  IVllmPoolsService,
  IVllmResidencyService,
  VllmPlacementApplyResponse,
  VllmPlacementUpdateRequest,
  VllmPlacementViewResponse,
  VllmPoolChangeResponse,
  VllmPoolUpsertRequest,
  VllmResidencyChangeResponse,
  VllmResidencyLoadRequest,
  VllmResidencyPinRequest,
  VllmResidencyUnloadRequest,
  VllmResidencyViewResponse,
} from '@arcaai/applications';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, ForbidApiKey, RequiredSvcScopes } from '../../decorators';

const MANAGE_SCOPE = 'svc:admin:model-residency:manage';
const FORBIDDEN = 'Not a platform administrator, or a working tenant is selected (this surface is platform-wide and tenant-less).';
const TARGET_404 = '`MODEL_UNKNOWN` (no SYSTEM catalogue row of that slug) or `POOL_UNKNOWN`';
const TARGET_400 = '`POOL_REQUIRED` — several pools accept the model`s kind; name one';
const TARGET_409 = '`MODEL_NOT_SERVABLE` (with `reason`), `KIND_NOT_ACCEPTED`, `POOL_UNAVAILABLE`';
const OCC_412 = 'Another admin changed `vllm.pools` between the read and the write; retry';
const CAPACITY_409 =
  '`GPU_CAPACITY_EXCEEDED` (with `cards[]`: the card, its total, the pools` GiB, other workloads` 24 h peak, the headroom, the overrun) or ' +
  '`GPU_INVENTORY_UNAVAILABLE` (with `gpus[]`; pass `force: true` to apply anyway, audited)';

/**
 * TASK-1164 lane A — DECLARATIVE residency for the shared vLLM pools (OD-2), beside the per-agent
 * routes of `ModelResidencyController`. vllm residency is per POD, so these routes never call a
 * replica: load / pin / unload write the pool's `pins` / `evict` in the `vllm.pools` setting, every
 * replica converges on the invalidate, and `GET` reads each replica's Redis heartbeat.
 *
 * TASK-1165 — `GET` also returns the per-card inventory (DCGM joined with heartbeat v2) and desired vs
 * built engine shapes; `pools/:pool` edits one pool per field with a capacity check against its cards;
 * `placement` reads and applies the GPU placement, which is committed to the deployment repo (one
 * commit + an auto-merged MR) and never applied to the cluster directly.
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
    @Inject(IVllmPoolsService)
    private readonly pools: IVllmPoolsService,
    @Inject(IVllmPlacementService)
    private readonly placementService: IVllmPlacementService,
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

  // AUTH-NOTE: platform-admin only, imperatively in `VllmPoolsService.assertPlatformAdmin` — see the note on `view`.
  @Put('pools/:pool')
  @HttpCode(HttpStatus.OK)
  @RequiredSvcScopes(MANAGE_SCOPE)
  @ApiOperation({
    summary: 'Create or update one vLLM pool',
    description:
      'Sets the pool`s `acceptedKinds`, `vramBudgetGiB` and `maxResidentEngines` in `vllm.pools` (its pins, evict list and inflight factor ' +
      'are kept). When the change puts more GiB on a card the pool is placed on, the card is checked: pools` budgets + other workloads` ' +
      '24 h peak + `vllm.capacity.headroomGiB` must fit its total. A budget below a pinned model`s `vramGiB` is refused. Audited.',
  })
  @ApiResponse({ status: 200, type: VllmPoolChangeResponse })
  @ApiResponse({ status: 400, description: '`POOL_NAME_INVALID`, or the `vllm.pools` validator refused the map' })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 409, description: `${CAPACITY_409}, or \`VRAM_BUDGET_EXCEEDED\` (a pinned model no longer fits)` })
  @ApiResponse({ status: 412, description: OCC_412 })
  async putPool(@Param('pool') pool: string, @Body() request: VllmPoolUpsertRequest): Promise<VllmPoolChangeResponse> {
    return this.pools.putPool(pool, request);
  }

  // AUTH-NOTE: platform-admin only, imperatively — see the note on `putPool`.
  @Delete('pools/:pool')
  @HttpCode(HttpStatus.OK)
  @RequiredSvcScopes(MANAGE_SCOPE)
  @ApiOperation({
    summary: 'Delete a vLLM pool',
    description: 'Removes the pool from `vllm.pools`. Refused while the pool is placed on a GPU or pins a model. Audited.',
  })
  @ApiResponse({ status: 200, type: VllmPoolChangeResponse })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: '`POOL_UNKNOWN`' })
  @ApiResponse({ status: 409, description: '`POOL_IN_USE` (with `placed`, `pins`)' })
  @ApiResponse({ status: 412, description: OCC_412 })
  async deletePool(@Param('pool') pool: string): Promise<VllmPoolChangeResponse> {
    return this.pools.deletePool(pool);
  }

  // AUTH-NOTE: platform-admin only, imperatively in `VllmPlacementService.assertPlatformAdmin` — see the note on `view`.
  @Get('placement')
  @RequiredSvcScopes(MANAGE_SCOPE)
  @ApiOperation({
    summary: 'vLLM GPU placement and the last placement request',
    description:
      'The desired placement (`vllm.placement`), the pools that have a Service in the deployment repo, the deployment repo connection ' +
      '(SYSTEM deployment/gitlab: token configured, enabled, base URL, project, env; never the token), and the last request with its ' +
      'status (requested → committed → merged → synced → running, or failed), ' +
      'refreshed on read from the merge request and the instance heartbeats.',
  })
  @ApiResponse({ status: 200, type: VllmPlacementViewResponse })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  async placement(): Promise<VllmPlacementViewResponse> {
    return this.placementService.getView();
  }

  // AUTH-NOTE: platform-admin only, imperatively — see the note on `placement`.
  @Put('placement')
  @HttpCode(HttpStatus.OK)
  @RequiredSvcScopes(MANAGE_SCOPE)
  @ApiOperation({
    summary: 'Apply a vLLM GPU placement through the deployment repo',
    description:
      'Validates the placement (C-4 rules; pools declared in `vllm.pools` and with a Service in the repo base), checks every card it uses, ' +
      'then writes `vllm.placement` and commits the rendered overlay to the deployment repo on `vllm-placement/<requestId>` with a merge ' +
      'request to `main` that merges when its pipeline succeeds; Argo syncs it. Nothing is applied to the cluster directly. Audited.',
  })
  @ApiResponse({ status: 200, type: VllmPlacementApplyResponse })
  @ApiResponse({ status: 400, description: '`PLACEMENT_INVALID` (with `problems[]`) or `POOL_UNKNOWN`' })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 409, description: `${CAPACITY_409}, \`POOL_SERVICE_MISSING\`, or \`PLACEMENT_IN_PROGRESS\` (the last MR is still open)` })
  @ApiResponse({ status: 412, description: 'Another admin changed `vllm.placement` between the read and the write; retry' })
  @ApiResponse({ status: 502, description: '`PLACEMENT_GIT_FAILED` — GitLab refused or could not be reached (the request is recorded `failed`)' })
  @ApiResponse({
    status: 503,
    description:
      '`PLACEMENT_CREDENTIAL_MISSING` — the SYSTEM deployment/gitlab provider connection is missing, disabled or has no token; set it under AI providers → Deployment repository (GitLab)',
  })
  async applyPlacement(@Body() request: VllmPlacementUpdateRequest): Promise<VllmPlacementApplyResponse> {
    return this.placementService.apply(request);
  }
}
