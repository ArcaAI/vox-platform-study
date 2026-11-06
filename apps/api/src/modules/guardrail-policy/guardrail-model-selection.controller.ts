import {
  ApplyGuardModelSelectionRequest,
  GuardModelSelectionResponse,
  GuardModelTestResponse,
  IGuardrailModelSelectionService,
  RestoreGuardModelSelectionRequest,
  TestGuardModelSelectionRequest,
} from '@arcaai/applications';
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, CanRead, CanUpdate, ForbidApiKey, NoOptimisticConcurrency, RequiredSvcScopes } from '../../decorators';

const SCOPE = 'svc:admin:guardrail:manage';
const FORBIDDEN = 'Not a platform administrator, or a customer working tenant is selected (guard model selection is platform-wide and tenant-less).';
const BAD_SELECTION =
  '`ROUTING_MODEL_TASK_MISMATCH` naming the task, `GUARD_SELECTION_TASK_REPEATED`, `GUARD_SELECTION_THRESHOLD_REQUIRED`, `GUARD_SELECTION_THRESHOLD_NOT_APPLICABLE`, `GUARD_SELECTION_THRESHOLD_SHARED`, or an invalid body.';

/**
 * TASK-1161 — which model answers each guard task, on the SYSTEM routing rows.
 *
 * AUTH-NOTE: the `AiModel` decorators UNDERSTATE the real gate on every route. It is `assertGuardrailPlatformAdmin` in
 * `GuardrailModelSelectionService`: SUPER_ADMIN in a tenant-less (or SYSTEM) context, because selection is platform-only
 * (OD-6) while tenant admins hold `manage:AiModel` for their own BYO rows. The gate is ROW-INDEPENDENT, so it runs FIRST:
 * 403 for every non-platform-admin. No route takes a tenant id. Never widen a decorator here without reading the service.
 */
@ApiBearerAuth()
@ApiTags('admin-guardrail-availability')
@ForbidApiKey()
@Controller('admin/guardrail/model-selection')
@CanManage('AiModel')
export class GuardrailModelSelectionController {
  constructor(@Inject(IGuardrailModelSelectionService) private readonly service: IGuardrailModelSelectionService) {}

  // AUTH-NOTE: platform-admin only, imperatively, row-independent — see the class note.
  @Get()
  @CanRead('AiModel')
  @RequiredSvcScopes(SCOPE)
  @ApiOperation({
    summary: 'List every guard task by kind, with its model and candidates',
    description:
      'Per kind (`nlp`, `llm`) the derived mode, and per task the model that runs, its threshold and residency, the state of its checks, how many tenant rows exist (counted, never changed), and the models that can serve it.',
  })
  @ApiResponse({ status: 200, type: GuardModelSelectionResponse })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  async list(): Promise<GuardModelSelectionResponse> {
    return this.service.list();
  }

  // AUTH-NOTE: platform-admin only, imperatively — see the class note. `read`: it saves nothing, though a confirmed load changes what is resident.
  @Post('test')
  @HttpCode(HttpStatus.OK)
  @NoOptimisticConcurrency('read-only evaluation: a test writes no configuration row')
  @CanRead('AiModel')
  @RequiredSvcScopes(SCOPE)
  @ApiOperation({
    summary: 'Compare a draft selection with what runs',
    description:
      'Runs the samples and optionally the built-in set through the current and the draft model of each task, side by side. Saves nothing. A draft model that is not resident stops the test unless `confirmLoad`; a confirmed load goes through residency`s capacity check, evicts nothing, and is unloaded after 60 idle seconds.',
  })
  @ApiResponse({ status: 200, type: GuardModelTestResponse })
  @ApiResponse({ status: 400, description: `${BAD_SELECTION} \`GUARD_TEST_NOTHING_TO_RUN\`.` })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'Unknown or non-platform model.' })
  @ApiResponse({
    status: 409,
    description:
      '`MODEL_NOT_RESIDENT` — `{ modelSlug, sizeBytes, capacityLeftBytes, models: [...] }`; or a refused load: `OVER_BUDGET`, `INSUFFICIENT_MEMORY`, `EXCEEDS_DEVICE`, `NO_SIZE`, `LOAD_IN_PROGRESS`.',
  })
  async test(@Body() request: TestGuardModelSelectionRequest): Promise<GuardModelTestResponse> {
    return this.service.test(request);
  }

  // AUTH-NOTE: platform-admin only, imperatively — see the class note.
  @Put()
  @NoOptimisticConcurrency('the selection spans several rows with no shared version; `draftHash` is what says this draft was tested')
  @CanUpdate('AiModel')
  @RequiredSvcScopes(SCOPE)
  @ApiOperation({
    summary: 'Apply a selection',
    description:
      'Commits every changed task through the routing lifecycle, whole or not at all, writes each threshold to the model row before its election, audits who, old and new model, kind and reason, and invalidates guardrail.',
  })
  @ApiResponse({ status: 200, type: GuardModelSelectionResponse })
  @ApiResponse({
    status: 400,
    description: `${BAD_SELECTION} \`GUARD_SELECTION_THRESHOLD_BELOW_FLOOR\`: the row\`s flag floor would cancel the threshold.`,
  })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 404, description: 'Unknown or non-platform model.' })
  @ApiResponse({ status: 409, description: '`GUARD_SELECTION_UNTESTED`: send the `draftHash` of this draft`s test, or `confirmUntested`.' })
  async apply(@Body() request: ApplyGuardModelSelectionRequest): Promise<GuardModelSelectionResponse> {
    return this.service.apply(request);
  }

  // AUTH-NOTE: platform-admin only, imperatively — see the class note.
  @Post('restore')
  @HttpCode(HttpStatus.OK)
  @NoOptimisticConcurrency('restore: "put the previous selection back whatever stands now"')
  @CanUpdate('AiModel')
  @RequiredSvcScopes(SCOPE)
  @ApiOperation({
    summary: 'Restore the previous selection in one action',
    description: 'Reverses the latest apply, models and thresholds, and audits it.',
  })
  @ApiResponse({ status: 200, type: GuardModelSelectionResponse })
  @ApiResponse({ status: 403, description: FORBIDDEN })
  @ApiResponse({ status: 409, description: '`GUARD_SELECTION_NOTHING_TO_RESTORE`.' })
  async restore(@Body() request: RestoreGuardModelSelectionRequest): Promise<GuardModelSelectionResponse> {
    return this.service.restore(request);
  }
}
