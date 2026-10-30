import { IWorkflowAssignmentService, UpsertWorkflowAssignmentRequest, WorkflowAssignmentResponse } from '@arcaai/applications';
import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, ExpectedVersion, ForbidApiKey, RequiredSvcScopes, RequiresIfMatch } from '../../decorators';

/**
 * WorkflowAssignmentController — WHICH workflow definition governs a tenant or
 * department for a palette , mounted at
 * `/admin/workflow-assignments` (global prefix -> `/api/v1/admin/...`).
 *
 * Authorization deliberately reuses `WorkflowDefinition`'s subject and service
 * scope: assigning a definition is a definition-GOVERNANCE act, not a new
 * resource class — a caller who may manage the tenant's definitions is exactly
 * the caller who may decide which department runs which one.
 *
 * Tenancy is service-enforced: the tenant-scope Prisma extension injects
 * `tenantId` from CLS, and the service asserts ownership on id-scoped
 * operations (cross-tenant id -> 404, never 403 — rule 04).
 */
@ApiBearerAuth()
@ApiTags('admin-workflow-assignments')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:workflow-definition:manage')
@Controller('admin/workflow-assignments')
@CanManage('WorkflowAssignment')
export class WorkflowAssignmentController {
  constructor(
    @Inject(IWorkflowAssignmentService)
    private readonly workflowAssignmentService: IWorkflowAssignmentService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List the caller tenant’s workflow assignments for one palette' })
  @ApiQuery({ name: 'paletteKey', required: true, type: String })
  @ApiResponse({ status: 200, type: [WorkflowAssignmentResponse] })
  async fetchAll(@Query('paletteKey') paletteKey: string): Promise<WorkflowAssignmentResponse[]> {
    return this.workflowAssignmentService.listForPalette(paletteKey);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one workflow assignment' })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: WorkflowAssignmentResponse })
  @ApiResponse({ status: 404, description: 'Not found (also returned for another tenant’s assignment).' })
  async fetchById(@Param('id') id: string): Promise<WorkflowAssignmentResponse> {
    return this.workflowAssignmentService.getById(id);
  }

  @Post()
  @ApiOperation({
    summary: 'Add a workflow to one (scope, scopeId, palette, selector) set',
    description:
      'TASK-1102 — a key holds a SET of workflows with exactly one default. The first row of a key becomes ' +
      'its default; a later slug joins the set as a non-default (switch it with `PATCH :id/default`). ' +
      'Re-posting a slug already in the set is a no-op. Re-pointing the default row goes through `PATCH` ' +
      'so the optimistic-concurrency contract applies.',
  })
  @ApiResponse({ status: 201, type: WorkflowAssignmentResponse })
  @ApiResponse({ status: 400, description: 'Unknown palette, unsupported scope, or a slug with no PUBLISHED definition on that palette.' })
  @ApiResponse({ status: 403, description: 'DEPARTMENT_ADMIN_SCOPE — a department administrator acting on another department.' })
  @ApiResponse({ status: 404, description: 'The referenced department does not belong to the caller tenant.' })
  async create(@Body() request: UpsertWorkflowAssignmentRequest): Promise<WorkflowAssignmentResponse> {
    return this.workflowAssignmentService.upsert(request);
  }

  @Patch()
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Re-point the default row of one key',
    description:
      'Optimistic concurrency is enforced: the `If-Match` header (RFC 7232) is REQUIRED and the ' +
      'server runs a Compare-And-Set against the row’s `_version`. When the header is present it ' +
      'overrides the body-field `expectedVersion`. Version drift is `412`; a missing header is `428`.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiResponse({ status: 200, type: WorkflowAssignmentResponse })
  @ApiResponse({ status: 409, description: 'WORKFLOW_ASSIGNMENT_DUPLICATE — the slug is already another row of this set.' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async update(
    @Body() request: UpsertWorkflowAssignmentRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<WorkflowAssignmentResponse> {
    // Header wins over the body field when both are present. On a
    // `@RequiresIfMatch()` route the param decorator already fired 428 when the
    // header was missing, so the body fallback only fires off-route.
    return this.workflowAssignmentService.upsert(request, expectedFromHeader ?? request.expectedVersion);
  }

  @Patch(':id/default')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Make one assignment the default of its workflow set',
    description:
      'TASK-1102 — a (scope, scopeId, palette, selector) key may hold several workflows; exactly one is the ' +
      'default the cascade serves when the consultation names none. This swaps the default to the target row ' +
      'in one transaction (the previous default is demoted first). The target row is version-checked: the ' +
      '`If-Match` header is REQUIRED (428 when missing) and drift is 412. Already the default = no-op. A ' +
      'department administrator may only act on the departments they administer (403 after the row lookup).',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version of the TARGET row the client read (e.g. `"3"`).',
    required: true,
    example: '"3"',
  })
  @ApiParam({ name: 'id', type: String, description: 'The assignment row to make the default.' })
  @ApiQuery({ name: 'reason', required: false, type: String, description: 'Recorded verbatim on the WORM change row.' })
  @ApiResponse({ status: 200, type: WorkflowAssignmentResponse })
  @ApiResponse({ status: 403, description: 'DEPARTMENT_ADMIN_SCOPE — a department administrator acting on another department.' })
  @ApiResponse({ status: 404, description: 'Not found (also returned for another tenant’s assignment).' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  // AUTH-NOTE: department-scope rows are additionally checked by IDepartmentAdminGuard in the service, after the row lookup.
  async setDefault(
    @Param('id') id: string,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Query('reason') reason?: string,
  ): Promise<WorkflowAssignmentResponse> {
    return this.workflowAssignmentService.setDefault(id, expectedFromHeader, reason ?? null);
  }

  @Delete(':id')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Remove one assignment from its workflow set',
    description:
      'Soft-deletes the assignment row and appends a WORM change record with a null `afterSlug`. The DEFAULT ' +
      'row of a set that still has other rows is refused with 409 `WORKFLOW_DEFAULT_IN_USE` — make another ' +
      'row the default first. Removing the last row of a key reverts the tier to inheriting.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: WorkflowAssignmentResponse })
  @ApiResponse({ status: 404, description: 'Not found (also returned for another tenant’s assignment).' })
  @ApiResponse({ status: 409, description: 'WORKFLOW_DEFAULT_IN_USE — the default row of a set with other rows.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async remove(
    @Param('id') id: string,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Query('reason') reason?: string,
  ): Promise<WorkflowAssignmentResponse> {
    return this.workflowAssignmentService.remove(id, expectedFromHeader, reason ?? null);
  }
}
