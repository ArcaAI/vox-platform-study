import { Body, Controller, Delete, Get, Inject, Param, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  IDocumentTemplateAssignmentSelfService,
  MyDocumentTemplateAssignmentQuery,
  MyDocumentTemplateAssignmentResponse,
  PutMyDocumentTemplateAssignmentRequest,
  type SelfServiceCaller,
} from '@arcaai/applications';
import { Authorize, ExpectedVersion, RequiredScopes, RequiredSvcScopes } from '../../decorators';
import type { RequestWithAuth } from '../../types/request-with-auth';

const VISIT_TYPE_PARAM = {
  name: 'visitTypeKey',
  description: "`new-visit`, `revisit` (aliases accepted), or `any` for the binding that applies to every visit type (`''`).",
  example: 'new-visit',
};

const MACHINE_POSTURE =
  'A person manages their own bindings. A service account MUST name `clinicianUserId` (a clinician of its working tenant). ' +
  'An API key acts for its bound user, and may name another clinician only when that user is a tenant or super administrator.';

/**
 * TASK-1102 (AC-13, OD-3 row 1) — a clinician's OWN document-template bindings: which catalog
 * template they prefer per visit type, generally or per department. These are the DOCTOR tier of
 * the resolution chain (doctor + department → doctor general → department → … → built-in).
 *
 * AUTH-NOTE: owner-scoped self-service writes declared with `read:DocumentTemplate`, the
 * `prompt-templates/preferred` shape. `read` is the ability every clinician holds; requiring
 * `create`/`update` would lock them out of their own bindings, since that is an admin grant. The
 * real gate is imperative in `DocumentTemplateAssignmentSelfService.resolveScope`: WHOSE binding
 * depends on the credential class (a machine must name `clinicianUserId` → 400; an API key may not
 * exceed its bound human → 403 unless that human is SUPER_ADMIN/TENANT_ADMIN in this tenant, read
 * from the tenant-scoped role assignments; a clinician outside the tenant → 404; only a clinical
 * role may hold a binding → 403). Existence is resolved before privilege.
 *
 * If-Match is conditional, so `@RequiresIfMatch()` is deliberately NOT used: a PUT that creates
 * needs no precondition (or `"0"`), while a PUT or DELETE of an existing row answers 428 without
 * one and 412 when stale — decided in the service, which is the only layer that knows whether the
 * row exists.
 */
@ApiBearerAuth()
@ApiTags('user')
@Controller('users/me/document-template-assignments')
@Authorize(['read', 'DocumentTemplate'])
@RequiredScopes('document-template:preference:read')
@RequiredSvcScopes('svc:document-template:preference:read')
export class DocumentTemplatePreferenceController {
  constructor(
    @Inject(IDocumentTemplateAssignmentSelfService)
    private readonly service: IDocumentTemplateAssignmentSelfService,
  ) {}

  /** WHICH credential is calling — the request carries all three principals; CLS does not (see `DnaWritingStyleIngestController.callerOf`). */
  private callerOf(req: RequestWithAuth): SelfServiceCaller {
    if (req.serviceAccount?.id) return { credentialClass: 'service-account', principalId: req.serviceAccount.id };
    if (req.apiKey) return { credentialClass: 'api-key', principalId: req.apiKey.id, boundUserId: req.apiKey.userId ?? null };
    return { credentialClass: 'jwt', principalId: req.user?.id ?? '' };
  }

  @Get()
  @ApiOperation({
    summary: "List the clinician's own document-template bindings",
    description: `Every DOCTOR-tier binding of the clinician — the general ones (\`departmentId: null\`) and the per-department ones. Narrow to one department with \`departmentId\`.\n\n${MACHINE_POSTURE}`,
  })
  @ApiResponse({ status: 200, type: MyDocumentTemplateAssignmentResponse, isArray: true })
  @ApiResponse({ status: 400, description: '`CLINICIAN_REQUIRED`, `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`, or `DEPARTMENT_NOT_ASSIGNED`.' })
  @ApiResponse({
    status: 403,
    description: '`CLINICIAN_NOT_ALLOWED` — an API key naming a clinician other than its bound user. Also a scope violation.',
  })
  @ApiResponse({ status: 404, description: 'The named clinician is not a member of this tenant.' })
  async list(@Query() query: MyDocumentTemplateAssignmentQuery, @Req() req: RequestWithAuth): Promise<MyDocumentTemplateAssignmentResponse[]> {
    return this.service.list(this.callerOf(req), query);
  }

  @Get(':visitTypeKey')
  @ApiOperation({
    summary: "Get one of the clinician's document-template bindings",
    description: `The binding for one visit type, general or (with \`departmentId\`) for one department. Its \`version\` is the If-Match value for PUT and DELETE.\n\n${MACHINE_POSTURE}`,
  })
  @ApiParam(VISIT_TYPE_PARAM)
  @ApiResponse({ status: 200, type: MyDocumentTemplateAssignmentResponse })
  @ApiResponse({
    status: 400,
    description: '`VISIT_TYPE_INVALID`, `CLINICIAN_REQUIRED`, `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`, or `DEPARTMENT_NOT_ASSIGNED`.',
  })
  @ApiResponse({ status: 403, description: '`CLINICIAN_NOT_ALLOWED` — an API key naming a clinician other than its bound user.' })
  @ApiResponse({ status: 404, description: 'No such binding, or the named clinician is not a member of this tenant.' })
  async get(
    @Param('visitTypeKey') visitTypeKey: string,
    @Query() query: MyDocumentTemplateAssignmentQuery,
    @Req() req: RequestWithAuth,
  ): Promise<MyDocumentTemplateAssignmentResponse> {
    return this.service.get(this.callerOf(req), visitTypeKey, query);
  }

  @Put(':visitTypeKey')
  @RequiredScopes('document-template:preference:write')
  @RequiredSvcScopes('svc:document-template:preference:write')
  @ApiOperation({
    summary: 'Set the clinician`s document-template binding for a visit type',
    description:
      'Creates or replaces the binding. The template must be a published, pinned template of this tenant. Replacing an existing binding requires `If-Match` with its version; creating one needs none (or `"0"`).\n\n' +
      MACHINE_POSTURE,
  })
  @ApiParam(VISIT_TYPE_PARAM)
  @ApiHeader({ name: 'If-Match', required: false, description: 'Strong validator `"<version>"`; required when the binding already exists.' })
  @ApiResponse({ status: 200, type: MyDocumentTemplateAssignmentResponse })
  @ApiResponse({
    status: 400,
    description:
      '`DOCUMENT_TEMPLATE_NOT_SERVABLE`, `DEPARTMENT_NOT_ASSIGNED`, `VISIT_TYPE_INVALID`, `CLINICIAN_REQUIRED`, or `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`.',
  })
  @ApiResponse({
    status: 403,
    description: '`CLINICIAN_NOT_ALLOWED` (API key naming another user) or `CLINICIAN_ROLE_REQUIRED` (the user holds no clinical role).',
  })
  @ApiResponse({ status: 404, description: 'The named clinician is not a member of this tenant.' })
  @ApiResponse({ status: 412, description: 'The binding changed since the version sent in If-Match.' })
  @ApiResponse({ status: 428, description: 'The binding exists and no If-Match was sent.' })
  async put(
    @Param('visitTypeKey') visitTypeKey: string,
    @Query() query: MyDocumentTemplateAssignmentQuery,
    @Body() dto: PutMyDocumentTemplateAssignmentRequest,
    @Req() req: RequestWithAuth,
    @ExpectedVersion() expectedVersion: number | undefined,
  ): Promise<MyDocumentTemplateAssignmentResponse> {
    return this.service.put(this.callerOf(req), visitTypeKey, query, dto, expectedVersion);
  }

  @Delete(':visitTypeKey')
  @RequiredScopes('document-template:preference:write')
  @RequiredSvcScopes('svc:document-template:preference:write')
  @ApiOperation({
    summary: 'Remove the clinician`s document-template binding for a visit type',
    description: `Soft-deletes the binding; resolution then falls through to the next tier. Requires \`If-Match\` with its version.\n\n${MACHINE_POSTURE}`,
  })
  @ApiParam(VISIT_TYPE_PARAM)
  @ApiHeader({ name: 'If-Match', required: true, description: 'Strong validator `"<version>"`.' })
  @ApiResponse({ status: 200, type: MyDocumentTemplateAssignmentResponse })
  @ApiResponse({
    status: 400,
    description: '`VISIT_TYPE_INVALID`, `DEPARTMENT_NOT_ASSIGNED`, `CLINICIAN_REQUIRED`, or `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`.',
  })
  @ApiResponse({ status: 403, description: '`CLINICIAN_NOT_ALLOWED` or `CLINICIAN_ROLE_REQUIRED`.' })
  @ApiResponse({ status: 404, description: 'No such binding, or the named clinician is not a member of this tenant.' })
  @ApiResponse({ status: 412, description: 'The binding changed since the version sent in If-Match.' })
  @ApiResponse({ status: 428, description: 'No If-Match was sent.' })
  async remove(
    @Param('visitTypeKey') visitTypeKey: string,
    @Query() query: MyDocumentTemplateAssignmentQuery,
    @Req() req: RequestWithAuth,
    @ExpectedVersion() expectedVersion: number | undefined,
  ): Promise<MyDocumentTemplateAssignmentResponse> {
    return this.service.remove(this.callerOf(req), visitTypeKey, query, expectedVersion);
  }
}
