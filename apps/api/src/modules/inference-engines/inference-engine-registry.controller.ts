import {
  IInferenceEngineAdminService,
  InferenceEngineResponse,
  RegisterInferenceEngineRequest,
  UpdateInferenceEngineRequest,
} from '@arcaai/applications';
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiPropertyOptional, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { CanRead, ExpectedVersion, ForbidApiKey, RequiredSvcScopes, RequiresIfMatch } from '../../decorators';

/** `?includeRetired=true` on the list. */
export class ListInferenceEnginesQuery {
  @ApiPropertyOptional({ description: 'Include RETIRED engines (the console lists registered rows only, OD-7).', default: false })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  includeRetired?: boolean;
}

/**
 * TASK-1188 C-1 (P2-OD-1) — the SYSTEM inference-engine registry.
 *
 * One SYSTEM row per engine instance or endpoint the platform runs; registering one creates (or
 * links) the SYSTEM self-hosted provider connection it owns, so `AiModel.sourceConnectionId` keeps
 * working. A sibling of the LM Studio serving-control controller under the same path prefix.
 *
 * AUTH-NOTE: the class-level `@CanRead('AiModel')` UNDERSTATES the gate, on writes too. The real
 * control — SUPER_ADMIN only — is imperative in `InferenceEngineRegistryService.assertPlatformAdmin`,
 * the first statement of every routed method, and every other caller (a tenant admin included) gets
 * **404** (TASK-1188 D3): the registry is platform infrastructure a tenant has no row in.
 * Row-independent, so it runs before any lookup. The decorator is `read` (held by every tenant admin)
 * precisely so the caller reaches that 404: `@CanManage` answered a tenant admin 403 at the guard,
 * which the API e2e caught. Never narrow or widen it without reading the service.
 */
@ApiBearerAuth()
@ApiTags('admin-inference-engines')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:ai-model:manage')
@Controller('admin/inference-engines')
@CanRead('AiModel')
export class InferenceEngineRegistryController {
  constructor(
    @Inject(IInferenceEngineAdminService)
    private readonly service: IInferenceEngineAdminService,
  ) {}

  // AUTH-NOTE: super-admin only, imperatively (404 otherwise) — see the class note.
  @Get()
  @ApiOperation({
    summary: 'List the registered inference engines',
    description:
      'Every SYSTEM engine that is not RETIRED (REGISTERED, HEALTHY, DEGRADED), slug order; `includeRetired=true` adds the retired ones. ' +
      'HEALTHY / DEGRADED are written by the scheduled connection health probe with hysteresis.',
  })
  @ApiQuery({ name: 'includeRetired', required: false, type: Boolean })
  @ApiResponse({ status: 200, type: InferenceEngineResponse, isArray: true })
  @ApiResponse({ status: 404, description: 'The caller is not a platform administrator.' })
  async list(@Query() query: ListInferenceEnginesQuery): Promise<InferenceEngineResponse[]> {
    return this.service.list({ includeRetired: query.includeRetired === true });
  }

  // AUTH-NOTE: super-admin only, imperatively (404 otherwise) — see the class note.
  @Get(':id')
  @ApiOperation({ summary: 'Read one inference engine', description: 'The engine row, its status and the id of the SYSTEM connection it owns.' })
  @ApiParam({ name: 'id', description: 'Engine id', type: String })
  @ApiResponse({ status: 200, type: InferenceEngineResponse })
  @ApiResponse({ status: 404, description: '`ENGINE_NOT_FOUND`, or the caller is not a platform administrator.' })
  async get(@Param('id') id: string): Promise<InferenceEngineResponse> {
    return this.service.get(id);
  }

  // AUTH-NOTE: super-admin only, imperatively (404 otherwise) — see the class note.
  @Post()
  @ApiOperation({
    summary: 'Register an inference engine',
    description:
      'Send exactly one of `connection` (CREATE the SYSTEM self-hosted connection the engine owns — `openai-compatible` + `providerType`, through ' +
      'the same create path and validation as `PUT admin/providers/:service/:slug` — in the SAME transaction as the engine) or `connectionId` ' +
      '(LINK an existing SYSTEM self-hosted connection no other engine owns). The engine starts REGISTERED.',
  })
  @ApiResponse({ status: 201, type: InferenceEngineResponse })
  @ApiResponse({
    status: 400,
    description:
      '`ENGINE_CONNECTION_REQUIRED` (neither or both), `ENGINE_CONNECTION_NOT_SELF_HOSTED` (a cloud vendor or tenant row), ' +
      '`ENGINE_CONNECTION_MISMATCH` (the connection serves a task outside `servedTasks`), or a connection-plane refusal (`CONNECTION_*`).',
  })
  @ApiResponse({ status: 404, description: '`ENGINE_CONNECTION_NOT_FOUND`, or the caller is not a platform administrator.' })
  @ApiResponse({ status: 409, description: '`ENGINE_SLUG_TAKEN` or `ENGINE_CONNECTION_TAKEN`.' })
  async register(@Body() request: RegisterInferenceEngineRequest): Promise<InferenceEngineResponse> {
    return this.service.register(request);
  }

  // AUTH-NOTE: super-admin only, imperatively (404 otherwise) — see the class note.
  @Patch(':id')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Update an inference engine under optimistic concurrency',
    description:
      'Edits `name`, `servedTasks`, `acceptedFormats` and `healthProbe`. Slug, type, mode and the owned connection are immutable. ' +
      '`If-Match` is REQUIRED (428 without it) and overrides the body `expectedVersion`; version drift is 412.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"3"`).',
    required: true,
    example: '"3"',
  })
  @ApiParam({ name: 'id', description: 'Engine id', type: String })
  @ApiResponse({ status: 200, type: InferenceEngineResponse })
  @ApiResponse({ status: 400, description: '`ENGINE_NO_CHANGES`, or a field outside the vocabulary.' })
  @ApiResponse({ status: 404, description: '`ENGINE_NOT_FOUND`, or the caller is not a platform administrator.' })
  @ApiResponse({ status: 409, description: '`ENGINE_RETIRED` — a retired engine is not edited.' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async update(
    @Param('id') id: string,
    @Body() request: UpdateInferenceEngineRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<InferenceEngineResponse> {
    return this.service.update(id, request, expectedFromHeader ?? request.expectedVersion);
  }

  // AUTH-NOTE: super-admin only, imperatively (404 otherwise) — see the class note.
  @Post(':id/retire')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Retire an inference engine',
    description:
      'Sets the engine RETIRED and disables the SYSTEM connection it owns, in one transaction. Routing then refuses it ' +
      '(`ENGINE_NOT_REGISTERED`) and consoles stop listing it. Idempotent: retiring a retired engine changes nothing.',
  })
  @ApiParam({ name: 'id', description: 'Engine id', type: String })
  @ApiResponse({ status: 200, type: InferenceEngineResponse })
  @ApiResponse({ status: 404, description: '`ENGINE_NOT_FOUND`, or the caller is not a platform administrator.' })
  async retire(@Param('id') id: string): Promise<InferenceEngineResponse> {
    return this.service.retire(id);
  }
}
