import {
  CreateDocumentTemplateAssignmentRequest,
  DocumentTemplateAssignmentResolutionResponse,
  DocumentTemplateAssignmentResponse,
  IDocumentTemplateAssignmentService,
  ListDocumentTemplateAssignmentsQuery,
  ResolveDocumentTemplateAssignmentQuery,
  UpdateDocumentTemplateAssignmentRequest,
} from '@arcaai/applications';
import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CanManage, ExpectedVersion, ForbidApiKey, RequiredSvcScopes, RequiresIfMatch } from '../../decorators';

const IF_MATCH_HEADER = {
  name: 'If-Match',
  description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"7"`).',
  required: true,
  example: '"7"',
} as const;

/**
 * TASK-1102 (AC-1, AC-13) — WHICH document template a tenant, department or doctor prefers, per
 * visit type: `/admin/document-template-assignments`.
 *
 * The class-level `@CanManage('DocumentTemplateAssignment')` is the route gate. Two things it cannot say are
 * enforced in the service (read it before changing a gate):
 *  - a department-limited admin may write only rows of departments they administer —
 *    `IDepartmentAdminGuard.assertMayManageDepartment`, 403 `DEPARTMENT_ADMIN_SCOPE`, run AFTER the
 *    row lookup;
 *  - cross-tenant ids, doctors and departments answer 404, never 403.
 */
@ApiBearerAuth()
@ApiTags('admin-document-templates')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:document-template:manage')
@Controller('admin/document-template-assignments')
@CanManage('DocumentTemplateAssignment')
export class AdminDocumentTemplateAssignmentController {
  constructor(
    @Inject(IDocumentTemplateAssignmentService)
    private readonly assignmentService: IDocumentTemplateAssignmentService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List the caller tenant’s document-template assignments',
    description:
      'Every live assignment of the tenant, optionally narrowed by `scope`, `scopeId`, `departmentId` and `visitTypeKey` ' +
      '(an empty `visitTypeKey` selects the "any visit type" rows).',
  })
  @ApiResponse({ status: 200, type: DocumentTemplateAssignmentResponse, isArray: true })
  @ApiResponse({ status: 400, description: 'No tenant context, or an invalid filter value.' })
  async list(@Query() query: ListDocumentTemplateAssignmentsQuery): Promise<DocumentTemplateAssignmentResponse[]> {
    return this.assignmentService.list(query);
  }

  // Declared BEFORE `:id` so the literal path is never captured by the param route.
  @Get('resolve')
  @ApiOperation({
    summary: 'Dry-run the template resolution for a doctor, department and visit type',
    description:
      'Runs the tier chain (doctor, department, tenant, default, built-in) for a synthetic consultation with no explicit ' +
      'choice and no governing workflow, and returns the winner with its provenance. Nothing is written.',
  })
  @ApiResponse({ status: 200, type: DocumentTemplateAssignmentResolutionResponse })
  @ApiResponse({ status: 400, description: 'Unknown visit-type key.' })
  @ApiResponse({ status: 404, description: 'The doctor or department does not belong to the caller tenant.' })
  async resolve(@Query() query: ResolveDocumentTemplateAssignmentQuery): Promise<DocumentTemplateAssignmentResolutionResponse> {
    return this.assignmentService.resolve(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one document-template assignment' })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: DocumentTemplateAssignmentResponse })
  @ApiResponse({ status: 404, description: 'Not found (also returned for another tenant’s assignment).' })
  async fetchById(@Param('id') id: string): Promise<DocumentTemplateAssignmentResponse> {
    return this.assignmentService.getById(id);
  }

  @Post()
  @ApiOperation({
    summary: 'Create a document-template assignment',
    description:
      'One live row per (scope, scopeId, departmentId, visitTypeKey). TENANT carries neither `scopeId` nor `departmentId`; ' +
      'DEPARTMENT carries the department id as `scopeId`; DOCTOR carries the user id and may bind one of that doctor’s own ' +
      'departments via `departmentId` (omitted = the doctor’s general row). The slug must name a servable template of the tenant.',
  })
  @ApiResponse({ status: 201, type: DocumentTemplateAssignmentResponse })
  @ApiResponse({
    status: 400,
    description:
      'Bad key shape, unknown visit type, `DOCUMENT_TEMPLATE_NOT_SERVABLE`, or `DEPARTMENT_NOT_ASSIGNED` (the doctor is not in that department).',
  })
  @ApiResponse({ status: 403, description: '`DEPARTMENT_ADMIN_SCOPE`: the caller administers only other departments.' })
  @ApiResponse({ status: 404, description: 'The doctor or department does not belong to the caller tenant.' })
  @ApiResponse({ status: 409, description: 'A live assignment already exists for this key.' })
  async create(@Body() request: CreateDocumentTemplateAssignmentRequest): Promise<DocumentTemplateAssignmentResponse> {
    return this.assignmentService.create(request);
  }

  @Patch(':id')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Re-point one assignment at another template',
    description:
      'Only `documentTemplateSlug` is editable; the key fields are the row’s identity (delete and create to change them). ' +
      'The `If-Match` header is REQUIRED: drift is `412`, a missing header is `428`.',
  })
  @ApiHeader(IF_MATCH_HEADER)
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: DocumentTemplateAssignmentResponse })
  @ApiResponse({ status: 400, description: '`DOCUMENT_TEMPLATE_NOT_SERVABLE`: the slug is not a servable template of the tenant.' })
  @ApiResponse({ status: 403, description: '`DEPARTMENT_ADMIN_SCOPE`: the caller administers only other departments.' })
  @ApiResponse({ status: 404, description: 'Not found (also returned for another tenant’s assignment).' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict: re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async update(
    @Param('id') id: string,
    @Body() request: UpdateDocumentTemplateAssignmentRequest,
    @ExpectedVersion() expectedVersion: number | undefined,
  ): Promise<DocumentTemplateAssignmentResponse> {
    return this.assignmentService.update(id, request, expectedVersion);
  }

  @Delete(':id')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Remove one assignment: the tier falls through to the next step of the chain',
    description: 'Soft-deletes the row. The `If-Match` header is REQUIRED.',
  })
  @ApiHeader(IF_MATCH_HEADER)
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: DocumentTemplateAssignmentResponse })
  @ApiResponse({ status: 403, description: '`DEPARTMENT_ADMIN_SCOPE`: the caller administers only other departments.' })
  @ApiResponse({ status: 404, description: 'Not found (also returned for another tenant’s assignment).' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict: re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async remove(@Param('id') id: string, @ExpectedVersion() expectedVersion: number | undefined): Promise<DocumentTemplateAssignmentResponse> {
    return this.assignmentService.remove(id, expectedVersion);
  }
}
