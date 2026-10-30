import {
  CreateDnaHouseStyleRequest,
  DnaHouseStyleContentResponse,
  DnaHouseStyleResponse,
  DnaHouseStyleService,
  UpdateDnaHouseStyleRequest,
} from '@arcaai/applications';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';

import { CanManage, ExpectedVersion, ForbidApiKey, RequiredSvcScopes, RequiresIfMatch } from '../../decorators';

const IF_MATCH_HEADER = {
  name: 'If-Match',
  description: 'RFC 7232 strong validator carrying the row version the client read (e.g. `"3"`).',
  required: true,
  example: '"3"',
} as const;

/**
 * TASK-1102 (AC-8, AC-13) — department and tenant ("hospital") house styles: the writing-style
 * profiles an ADMIN authors, which the tier chain falls back to after the doctor's own profiles.
 *
 * Gate: `manage:DnaWritingStyleReport` (the same subject and service scope as the rest of the DNA
 * admin plane) + `@ForbidApiKey()`. Tenancy is service-enforced (another tenant's id is 404), and
 * a DEPARTMENT row is narrowed further by `IDepartmentAdminGuard` AFTER that lookup.
 *
 * Reads return METADATA only. The style text and rules leave the server only on `GET :id` with an
 * explicit `?include=content`, which is a manage-gated, audited read.
 */
@ApiBearerAuth()
@ApiTags('admin-dna-writing-styles')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:dna-writing-style:manage')
@Controller('admin/dna-writing-styles/house-styles')
@CanManage('DnaWritingStyleReport')
export class DnaHouseStyleController {
  constructor(@Inject(DnaHouseStyleService) private readonly houseStyles: DnaHouseStyleService) {}

  @Get()
  @ApiOperation({
    summary: "List the caller tenant's house styles",
    description: 'Every live department and tenant house style, active or not. Metadata only — never the style text or the rules.',
  })
  @ApiResponse({ status: 200, type: [DnaHouseStyleResponse] })
  @ApiResponse({ status: 400, description: 'No tenant context.' })
  async list(): Promise<DnaHouseStyleResponse[]> {
    return this.houseStyles.list();
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get one house style',
    description:
      'Metadata only by default. `?include=content` returns the decrypted style text and rules for the authoring screen; ' +
      'that read is audited and, for a department style, limited to admins of that department.',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiQuery({ name: 'include', required: false, enum: ['content'], description: 'Pass `content` to include the decrypted style text and rules.' })
  @ApiResponse({ status: 200, type: DnaHouseStyleContentResponse, description: 'Without `include=content` the two content fields are absent.' })
  // AUTH-NOTE: a DEPARTMENT row's content read is narrowed by IDepartmentAdminGuard (403 DEPARTMENT_ADMIN_SCOPE) after the row lookup.
  @ApiResponse({ status: 403, description: 'A department admin reading content of a department they do not administer.' })
  @ApiResponse({ status: 404, description: "Not found (also returned for another tenant's house style)." })
  async getById(@Param('id') id: string, @Query('include') include?: string): Promise<DnaHouseStyleResponse | DnaHouseStyleContentResponse> {
    return this.houseStyles.getById(id, { includeContent: include === 'content' });
  }

  @Post()
  @ApiOperation({
    summary: 'Author a department or tenant house style',
    description:
      'Creates the profile INACTIVE; `POST :id/activate` makes it the one active profile of its owner. ' +
      'The style text and rules are encrypted at rest and never echoed back.',
  })
  @ApiResponse({ status: 201, type: DnaHouseStyleResponse })
  @ApiResponse({
    status: 400,
    description: 'DOCTOR scope, a DEPARTMENT scope without departmentId (or a TENANT scope with one), or malformed rules.',
  })
  // AUTH-NOTE: DEPARTMENT scope is narrowed by IDepartmentAdminGuard (403) after the department lookup (404 for another tenant's).
  @ApiResponse({ status: 403, description: 'A department admin authoring for a department they do not administer.' })
  @ApiResponse({ status: 404, description: 'The department does not belong to the caller tenant.' })
  async create(@Body() request: CreateDnaHouseStyleRequest): Promise<DnaHouseStyleResponse> {
    return this.houseStyles.create(request);
  }

  @Patch(':id')
  @RequiresIfMatch()
  @ApiOperation({
    summary: "Edit a house style's name or content",
    description:
      'Optimistic concurrency: `If-Match` is REQUIRED and overrides the body `expectedVersion`. Version drift is `412`; a missing header `428`. ' +
      '`null` clears a payload. Owner and scope cannot change.',
  })
  @ApiHeader(IF_MATCH_HEADER)
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: DnaHouseStyleResponse })
  @ApiResponse({ status: 400, description: 'Malformed rules.' })
  // AUTH-NOTE: DEPARTMENT rows are narrowed by IDepartmentAdminGuard (403) after the row lookup.
  @ApiResponse({ status: 403, description: 'A department admin editing a department they do not administer.' })
  @ApiResponse({ status: 404, description: "Not found (also returned for another tenant's house style)." })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async update(
    @Param('id') id: string,
    @Body() request: UpdateDnaHouseStyleRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<DnaHouseStyleResponse> {
    return this.houseStyles.update(id, request, expectedFromHeader ?? request.expectedVersion);
  }

  @Delete(':id')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Remove a house style (soft delete)',
    description: 'An active style stops resolving at once; its owner then falls through to the next tier.',
  })
  @ApiHeader(IF_MATCH_HEADER)
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: DnaHouseStyleResponse })
  // AUTH-NOTE: DEPARTMENT rows are narrowed by IDepartmentAdminGuard (403) after the row lookup.
  @ApiResponse({ status: 403, description: 'A department admin removing a department style they do not administer.' })
  @ApiResponse({ status: 404, description: "Not found (also returned for another tenant's house style)." })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async remove(@Param('id') id: string, @ExpectedVersion() expectedFromHeader: number | undefined): Promise<DnaHouseStyleResponse> {
    return this.houseStyles.remove(id, expectedFromHeader);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequiresIfMatch()
  @ApiOperation({
    summary: "Make a house style its owner's active profile",
    description: "Deactivates the owner's previously active style and activates this one in one transaction. Idempotent when already active.",
  })
  @ApiHeader(IF_MATCH_HEADER)
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: DnaHouseStyleResponse })
  // AUTH-NOTE: DEPARTMENT rows are narrowed by IDepartmentAdminGuard (403) after the row lookup.
  @ApiResponse({ status: 403, description: 'A department admin activating a department style they do not administer.' })
  @ApiResponse({ status: 404, description: "Not found (also returned for another tenant's house style)." })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async activate(@Param('id') id: string, @ExpectedVersion() expectedFromHeader: number | undefined): Promise<DnaHouseStyleResponse> {
    return this.houseStyles.activate(id, expectedFromHeader);
  }
}
