import {
  IPromptManagementService,
  PromptTemplateResponse,
  PromptVersionResponse,
  CreatePromptTemplateRequest,
  UpdatePromptTemplateRequest,
  AssignDepartmentPromptRequest,
  ApprovePromptTemplateRequest,
  TestPromptTemplateRequest,
  PromptTestResultResponse,
  PromptTestAckResponse,
  FinalizePromptTestRequest,
  PromptUsageAnalyticsResponse,
  PromptVersionDiffResponse,
  PromptUsageRecordResponse,
  PaginatedPromptUsageRecordResponse,
  PromptTagSuggestionResponse,
  Paginated,
  DepartmentResponse,
  HttpMethod,
  TemplateUsageService,
  PromptTemplateWhereUsedResponse,
} from '@arcaai/applications';
import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiEndpoint, Authorize, RequiresIfMatch, ExpectedVersion, ForbidApiKey, RequiredSvcScopes } from '../../decorators';
import { PaginatedPromptTemplateResponse, PromptUsageStatsResponse } from './dto';

/**
 * `?tags=a,b` (or a repeated `?tags=a&tags=b`) -> `['a','b']`.
 *
 * An empty selection is `undefined` ("no filter"), never `[]`: a cleared chip
 * in the console must not read as "match a row with no tags".
 */
function parseTagsQuery(raw: string | string[] | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const tags = (Array.isArray(raw) ? raw : [raw])
    .flatMap((value) => String(value).split(','))
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return tags.length > 0 ? tags : undefined;
}

@ApiBearerAuth()
@ApiTags('admin-prompt-templates')
// Prompt-template management is an admin capability; mounting it under the
// audited `/admin` prefix brings it in line with the other admin surfaces and
// the boot-time admin-route permission audit.
//
// The class-level read surface is `manage:PromptTemplate` (not `read`). This
// keeps the admin GET routes that inherit the class decorator (list / getById
// / getVersions / getVersion / getUsageStats / analytics/usage) on the ADMIN
// plane: granting clinicians the `read:PromptTemplate` ability (for the
// end-user PromptTemplateController) must NOT also let them list every tenant
// template, peers' personal prompts, drafts, or usage analytics here. Admins
// already hold `manage` (no regression). Per-method
// `create/update/delete/test/activate` tuples below are unaffected — the
// guard reads metadata with `getAllAndOverride`, so a handler-level
// `@Authorize` wins over this class-level one.
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:prompt-template:manage')
@Controller('admin/prompt-templates')
@Authorize(['manage', 'PromptTemplate'])
export class PromptManagementController {
  constructor(
    @Inject(IPromptManagementService)
    private readonly promptService: IPromptManagementService,
    // TASK-1081 — `:id/where-used`.
    @Inject(TemplateUsageService)
    private readonly templateUsage: TemplateUsageService,
  ) {}

  @ApiEndpoint({
    returnedModel: PromptTemplateResponse,
    method: HttpMethod.POST,
  })
  @Authorize(['create', 'PromptTemplate'])
  @ApiResponse({ status: 400, description: 'Bad request - invalid input' })
  async create(@Body() request: CreatePromptTemplateRequest): Promise<PromptTemplateResponse> {
    return this.promptService.createPromptTemplate(request);
  }

  @ApiEndpoint({
    returnedModel: PromptTemplateResponse,
    multi: true,
  })
  @ApiQuery({ name: 'category', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: ['DRAFT', 'PUBLISHED'], description: 'Filter by publication status' })
  @ApiQuery({ name: 'departmentId', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'includeDisabled', required: false, type: Boolean, description: 'Include disabled templates in results' })
  @ApiQuery({
    name: 'scope',
    required: false,
    enum: ['TENANT_DEFAULT', 'DEPARTMENT_DEFAULT', 'USER_PERSONAL'],
    description: 'Filter by prompt scope',
  })
  @ApiQuery({ name: 'ownerUserId', required: false, type: String, description: 'Filter USER_PERSONAL prompts by owner user id' })
  @ApiQuery({
    name: 'tags',
    required: false,
    type: String,
    description: 'Narrow to templates carrying EVERY tag (`hasEvery`). Comma-separated, or repeat the parameter.',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async list(
    @Query()
    queryParams: {
      category?: string;
      status?: string;
      departmentId?: string;
      search?: string;
      includeDisabled?: string;
      scope?: string;
      ownerUserId?: string;
      tags?: string | string[];
      page?: number;
      limit?: number;
    },
  ): Promise<PaginatedPromptTemplateResponse> {
    // Pagination is pushed down to the repository
    // (`findPaginated` → `db.findMany` + `db.count`) instead of materializing
    // the full tenant result set and slicing it in memory.
    return this.promptService.listPromptTemplatesPaginated({
      category: queryParams.category,
      status: queryParams.status,
      departmentId: queryParams.departmentId,
      search: queryParams.search,
      includeDisabled: queryParams.includeDisabled === 'true',
      scope: queryParams.scope,
      ownerUserId: queryParams.ownerUserId,
      tags: parseTagsQuery(queryParams.tags),
      page: Number(queryParams.page) || 1,
      limit: Number(queryParams.limit) || 50,
    });
  }

  // Tag autocomplete for the console `TagsField` (TASK-1036 R1). Static path, so it is declared
  // BEFORE the `:id` param routes. Inherits the class-level `manage:PromptTemplate` posture and
  // reads ONLY the caller tenant's prompts (SYSTEM rows are never folded into suggestions).
  @Get('tags')
  @ApiOperation({
    summary: 'Distinct prompt tags with usage counts (autocomplete)',
    description:
      "Distinct tags over the caller tenant's non-deleted prompts, ranked by how many prompts " +
      'carry them (descending) then alphabetically. `q` is a case-insensitive substring filter; ' +
      '`limit` defaults to 20 and is capped at 100.',
  })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Case-insensitive substring filter' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Max suggestions (default 20, max 100)' })
  @ApiResponse({ status: 200, description: 'Tag suggestions', type: [PromptTagSuggestionResponse] })
  @ApiResponse({ status: 400, description: 'No tenant context on the request' })
  @ApiResponse({ status: 403, description: 'Caller lacks manage:PromptTemplate' })
  async listTags(@Query() queryParams: { q?: string; limit?: string }): Promise<PromptTagSuggestionResponse[]> {
    const limit = Number(queryParams.limit);
    return this.promptService.listTagSuggestions({
      q: queryParams.q,
      limit: Number.isFinite(limit) && limit > 0 ? limit : undefined,
    });
  }

  // Declared BEFORE the `:id` / `:id/usage` param routes so the static
  // `analytics/usage` path is not shadowed by `:id/usage`.
  @Get('analytics/usage')
  @ApiOperation({ summary: 'Usage analytics grouped by department / doctor / day' })
  @ApiQuery({ name: 'promptTemplateId', required: false, type: String, description: 'Narrow analytics to a single template' })
  @ApiResponse({ status: 200, description: 'Usage analytics aggregates', type: PromptUsageAnalyticsResponse })
  async getUsageAnalytics(@Query() queryParams: { promptTemplateId?: string }): Promise<PromptUsageAnalyticsResponse> {
    return this.promptService.getUsageAnalytics({ promptTemplateId: queryParams.promptTemplateId });
  }

  // Tenant-scoped raw run rows for the tenant-detail "Agent Jobs" surface
  // (complements the aggregated analytics above). Static path, so it is also
  // declared BEFORE the `:id` param routes. Inherits the class-level
  // `manage PromptTemplate` posture (tenant-admin own tenant; super-admin
  // cross-tenant via X-Tenant-Id).
  @Get('usage-records')
  @ApiOperation({ summary: 'Paginated prompt run history (PromptUsageRecord rows), newest first' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: 'Page number (0-based)' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Rows per page (default 20)' })
  @ApiQuery({ name: 'promptTemplateId', required: false, type: String, description: 'Narrow to a single template' })
  @ApiResponse({ status: 200, description: 'Paginated usage record rows', type: PaginatedPromptUsageRecordResponse })
  async listUsageRecords(
    @Query() queryParams: { page?: string; limit?: string; promptTemplateId?: string },
  ): Promise<Paginated<PromptUsageRecordResponse>> {
    return this.promptService.listUsageRecords({
      page: queryParams.page !== undefined ? Number(queryParams.page) || 0 : undefined,
      limit: queryParams.limit !== undefined ? Number(queryParams.limit) || 20 : undefined,
      promptTemplateId: queryParams.promptTemplateId,
    });
  }

  @ApiEndpoint({
    returnedModel: PromptTemplateResponse,
    path: '/:id',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async getById(@Param('id') id: string): Promise<PromptTemplateResponse> {
    const result = await this.promptService.getPromptTemplate(id);
    if (!result) throw new NotFoundException(`Prompt template ${id} not found`);
    return result;
  }

  @ApiEndpoint({
    returnedModel: PromptTemplateResponse,
    method: HttpMethod.PATCH,
    path: ':id',
    by: ['id'],
  })
  @Authorize(['update', 'PromptTemplate'])
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Update prompt template',
    description:
      'Updates one prompt template row. Optimistic concurrency is enforced: ' +
      'the `If-Match` header (RFC 7232) is ' +
      "REQUIRED, and the server runs a Compare-And-Set against the row's " +
      '`_version` column (distinct from `currentVersionNumber`, the PromptVersion ' +
      'history counter). When the header is present, its value overrides the ' +
      'body-field `expectedVersion`. On version drift the response is `412 ' +
      'Precondition Failed`; missing header is `428 Precondition Required`.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the row version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiResponse({ status: 404, description: 'Template not found' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and try again with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async update(
    @Param('id') id: string,
    @Body() request: UpdatePromptTemplateRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<PromptTemplateResponse> {
    // Header takes precedence over body when both are present. On a
    // `@RequiresIfMatch()` route the param decorator fired 428 if the
    // header was missing.
    const effectiveRequest: UpdatePromptTemplateRequest =
      expectedFromHeader !== undefined ? { ...request, expectedVersion: expectedFromHeader } : request;
    return this.promptService.updatePromptTemplate(id, effectiveRequest);
  }

  @ApiEndpoint({
    returnedModel: PromptTemplateResponse,
    method: HttpMethod.DELETE,
    path: '/:id',
    by: ['id'],
  })
  @Authorize(['delete', 'PromptTemplate'])
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiResponse({ status: 404, description: 'Template not found' })
  @ApiResponse({
    status: 409,
    description:
      '`PROMPT_TEMPLATE_IN_USE`: a published or deprecated agent version, or workflow version, pins this template (listed in `agents` / `workflows`).',
  })
  async remove(@Param('id') id: string): Promise<PromptTemplateResponse> {
    return this.promptService.softDeletePromptTemplate(id);
  }

  @ApiEndpoint({
    returnedModel: PromptVersionResponse,
    path: ':id/versions',
    by: ['id'],
    multi: true,
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  async getVersions(@Param('id') id: string): Promise<PromptVersionResponse[]> {
    return this.promptService.getVersions(id);
  }

  @ApiEndpoint({
    returnedModel: PromptVersionResponse,
    path: ':id/versions/:versionNumber',
    by: ['id', 'versionNumber'],
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiParam({ name: 'versionNumber', description: 'Version number', type: Number })
  @ApiResponse({ status: 404, description: 'Version not found' })
  async getVersion(@Param('id') id: string, @Param('versionNumber', ParseIntPipe) versionNumber: number): Promise<PromptVersionResponse> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const svc = this.promptService as any;
    const result = await svc.getVersion(id, versionNumber);
    if (!result) throw new NotFoundException(`Version ${versionNumber} not found for template ${id}`);
    return result;
  }

  // Server-side field-level version diff. Inherits the class-level
  // `manage:PromptTemplate` (admin plane, same as the sibling
  // getVersions/getVersion reads). The static `diff` path segment keeps this
  // clear of `:id/versions/:versionNumber` and `.../activate`.
  @Get(':id/versions/:from/diff/:to')
  @ApiOperation({
    summary: 'Diff two versions of a prompt template (server-side)',
    description:
      'Returns a structured field-level diff (content + variables) plus a ' +
      'combined line diff between the "from" and "to" version numbers. ' +
      'Tenant-scoped: a cross-tenant/unknown template id is 404.',
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiParam({ name: 'from', description: 'Base version number', type: Number })
  @ApiParam({ name: 'to', description: 'Target version number', type: Number })
  @ApiResponse({ status: 200, description: 'Structured version diff', type: PromptVersionDiffResponse })
  @ApiResponse({ status: 404, description: 'Template or version not found' })
  async diffVersions(
    @Param('id') id: string,
    @Param('from', ParseIntPipe) from: number,
    @Param('to', ParseIntPipe) to: number,
  ): Promise<PromptVersionDiffResponse> {
    return this.promptService.diffVersions(id, from, to);
  }

  @Get(':id/usage')
  @ApiOperation({ summary: 'Get usage statistics for a prompt template' })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiResponse({ status: 200, description: 'Usage statistics', type: PromptUsageStatsResponse })
  async getUsageStats(@Param('id') id: string): Promise<PromptUsageStatsResponse> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const svc = this.promptService as any;
    return svc.getUsageStats(id);
  }

  // TASK-1081 — what still depends on this template. A sibling of `:id/usage` rather than a field
  // on it: `:id/usage` is the cheap run statistic the console grid reads once PER ROW, while this is
  // a tenant-wide read of agents and workflows an admin asks for on one template at a time.
  @Get(':id/where-used')
  @ApiOperation({
    summary: 'Where a prompt template is used',
    description:
      'What still depends on the template before an admin deletes or changes it: agent versions that bind it (directly or as ' +
      'a composite fragment), workflow versions whose graph pins it on a node, delegate or policy, and departments whose ' +
      'prompt slots point at it. `count` counts distinct agent / workflow lineages plus departments, so four versions of ' +
      'one agent are one referrer. Read-only; a client that cannot read it should say so and let the admin decide. ' +
      'Cross-tenant ids answer 404, never 403.',
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiResponse({ status: 200, description: 'What references the template', type: PromptTemplateWhereUsedResponse })
  @ApiResponse({ status: 404, description: 'Prompt template not found (or owned by another tenant).' })
  async getWhereUsed(@Param('id') id: string): Promise<PromptTemplateWhereUsedResponse> {
    return this.templateUsage.promptTemplateUsage(id);
  }

  // ─── Prompt quality/score test run (BUG-018: two calls) ────────

  @ApiEndpoint({
    returnedModel: PromptTestAckResponse,
    method: HttpMethod.POST,
    path: ':id/test',
    by: ['id'],
  })
  @Authorize(['update', 'PromptTemplate'])
  @ApiOperation({
    summary: 'Submit a prompt-template test run (returns immediately)',
    description:
      'Renders the prompt through the ONE `{{ path | default() }}` grammar (a missing required declared ' +
      'variable is a 400 before any TEXT call), resolves the model — a catalogue `modelId` (TASK-890 §3.7), an ' +
      "explicit `provider`+`model` pair, or (omitting both) the tenant's ASSIGNED TEXT_GENERATION agent — asserts " +
      'the `monthlyLlmTokens` quota, and submits a STREAMING generation job to TEXT, returning an ack in well ' +
      'under a second. Open the returned `streamUrl` over SSE for tokens, then call `POST :id/test/finalize` with ' +
      'the `taskId` to score, meter and persist. `dryRun: true` skips the quota check and generates NOTHING — it ' +
      'returns the assembled prompt only. This route itself no longer writes, so it carries NO `If-Match` requirement. ' +
      'TASK-1085: `inline: { content, variables }` tests an UNSAVED edit instead of the saved draft — the body is screened by ' +
      'guardrail synchronously before the model is resolved or anything is generated (dry runs included), is never persisted ' +
      'as a version, and the ack carries `inline: true`; pass the same `inline` to `:id/test/finalize`.',
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiResponse({
    status: 400,
    description: 'No TEXT_GENERATION agent is assigned, an invalid/ambiguous provider selector, or an unresolved required variable.',
  })
  @ApiResponse({ status: 404, description: 'Template not found, or `modelId` names an unknown/cross-tenant model.' })
  @ApiResponse({ status: 429, description: 'The tenant`s monthlyLlmTokens quota is exhausted.' })
  @ApiResponse({
    status: 409,
    description: 'An `inline` edit was refused by prompt screening (`reason: PROMPT_SCREENING_REFUSED`, with `findings`). Nothing ran.',
  })
  @ApiResponse({
    status: 503,
    description: 'An `inline` edit could not be screened (`code: PROMPT_SCREENING_UNAVAILABLE`). Fail-closed: nothing ran.',
  })
  async testTemplate(@Param('id') id: string, @Body() request: TestPromptTemplateRequest): Promise<PromptTestAckResponse> {
    return this.promptService.startPromptTemplateTest(id, request);
  }

  @ApiEndpoint({
    returnedModel: PromptTestResultResponse,
    method: HttpMethod.POST,
    path: ':id/test/finalize',
    by: ['id'],
  })
  @Authorize(['update', 'PromptTemplate'])
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Score and persist a finished prompt-template test run',
    description:
      'Fetches the finished generation from TEXT SERVER-SIDE by `taskId` (the generated ' +
      "text is never accepted from the request body), scores it, records the run's LLM usage " +
      '(`trigger: PROMPT_TEST`, best-effort — a metering failure never fails this write), and persists ' +
      '`lastTestScore/lastTestOutput/lastTestAt`. This is the optimistic-concurrency ' +
      'write of the test flow: the `If-Match` header is REQUIRED and folds over any ' +
      'body-supplied `expectedVersion`. Version drift → 412. TASK-1085: with `inline` (the edit the run was started with) ' +
      'the run is scored against the edit and recorded as an inline test, but the row is NOT written — `lastTest*` and ' +
      '`version` are unchanged.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the row version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiResponse({ status: 400, description: 'The generation task has not reached a terminal completed state.' })
  @ApiResponse({ status: 404, description: 'Template or generation task not found' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and try again with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async finalizeTestTemplate(
    @Param('id') id: string,
    @Body() request: FinalizePromptTestRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<PromptTestResultResponse> {
    // Header takes precedence over body when both are present (mirrors
    // `update`); on a `@RequiresIfMatch()` route the param decorator
    // already fired 428 if the header was missing.
    const effectiveRequest: FinalizePromptTestRequest =
      expectedFromHeader !== undefined ? { ...request, expectedVersion: expectedFromHeader } : request;
    return this.promptService.finalizePromptTemplateTest(id, effectiveRequest);
  }

  // ─── prompt governance approval ─────────────────
  //
  // AUTH-NOTE: this route carries NO handler-level permission
  // decorator ON PURPOSE. It inherits the class-level
  // `@Authorize(['manage','PromptTemplate'])` (so the deny-by-default boot audit
  // is satisfied), and the real approval gate is IMPERATIVE in the service — the
  // permission system has no "super admins only" subject to express the SYSTEM
  // branch. Reading only the decorator therefore understates the gate. See
  // `.claude/rules/05-nestjs-api.md` §"Imperative privilege checks".
  //
  // OD-3 split gate (in `PromptManagementService.approveTemplate`):
  // - SYSTEM/library template (tenantId = SYSTEM) → SUPER_ADMIN-only privilege
  //   (403; the shared library is globally visible, so existence is not hidden).
  // - Tenant-owned template → a caller holding `manage:PromptTemplate` for that
  //   tenant (or a super admin) may approve; cross-tenant ids stay 404 via
  //   `assertOwnedByTenant` (404-over-403).
  //
  // AUTH-NOTE (TASK-1131 OD-2): `override` in the body is a third, narrower gate, also imperative
  // (`assertScreeningOverrideAllowed`). Super admin only for EVERY tenant, plus the step-up password the
  // setting reveal route takes, so holding `manage:PromptTemplate` is not enough. Service accounts stay
  // able to approve here, so the machine refusal lives in the service, not in a `@ForbidServiceAccount()`.
  //
  // Flips the template to `status = APPROVED` — the gate `prompt-resolution`
  // requires for clinical flows — pins a `PromptVersion` snapshot, and writes a
  // WORM-style change row via the existing sys-event.
  //
  // Optimistic concurrency (parity with `update`/`testTemplate`): the `If-Match`
  // header is REQUIRED and folds over any body-supplied `expectedVersion`; the
  // `@RequiresIfMatch()` param decorator fires 428 when it is missing, and a
  // version drift surfaces as 412 from the service CAS write.
  @Post(':id/approve')
  @HttpCode(200)
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Approve a prompt template for clinical use',
    description:
      'Sets `status = APPROVED` (required by prompt resolution for clinical ' +
      'flows), pins a PromptVersion snapshot, and records a WORM-style audit ' +
      'change row. OD-3 split gate: SYSTEM/library templates are SUPER_ADMIN-' +
      'only; tenant-owned templates require `manage:PromptTemplate` for that ' +
      'tenant — 403 otherwise. Optimistic ' +
      'concurrency: `If-Match` REQUIRED (folds over body `expectedVersion`); ' +
      'missing header → 428, version drift → 412. Idempotent: approving an ' +
      'already-APPROVED template returns the current row. Audited override: a ' +
      'SUPER_ADMIN may send `override` (a reason of at least 20 characters and ' +
      "the caller's current password) to approve a template refused by the " +
      'medical-scope check alone. The screen still runs, and any other blocking ' +
      'finding, an unavailable screen, the syntax check and the eval gate still ' +
      'refuse. An override sent with a body that passes is ignored.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the row version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiResponse({ status: 200, description: 'Approved (or already-approved) template', type: PromptTemplateResponse })
  @ApiResponse({ status: 400, description: 'Template syntax error, or an `override` whose reason is blank or under 20 characters.' })
  @ApiResponse({ status: 401, description: 'An `override` whose step-up re-authentication is missing or incorrect.' })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — SYSTEM/library approval is SUPER_ADMIN-only; tenant templates require manage:PromptTemplate; `override` is SUPER_ADMIN-only.',
  })
  @ApiResponse({ status: 404, description: 'Template not found (or cross-tenant).' })
  @ApiResponse({
    status: 409,
    description:
      'Refused by prompt screening (`reason: PROMPT_SCREENING_REFUSED`; `code` is the first blocking finding, `findings` lists all, and `windows` / `offScopeWindows` count the medical-scope windows when known), or by the eval gate (`reason: EVAL_GATE_FAILED`).',
  })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  @ApiResponse({ status: 503, description: 'Prompt screening could not answer (`code: PROMPT_SCREENING_UNAVAILABLE`). Never overridable.' })
  async approve(
    @Param('id') id: string,
    @Body() request: ApprovePromptTemplateRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<PromptTemplateResponse> {
    // Header takes precedence over body when both are present (mirrors
    // `update`/`testTemplate`); on this `@RequiresIfMatch()` route the param
    // decorator already fired 428 if the header was missing.
    const effectiveRequest: ApprovePromptTemplateRequest =
      expectedFromHeader !== undefined ? { ...request, expectedVersion: expectedFromHeader } : request;
    return this.promptService.approveTemplate(id, effectiveRequest);
  }

  @ApiEndpoint({
    returnedModel: PromptTemplateResponse,
    method: HttpMethod.POST,
    path: ':id/versions/:versionNumber/activate',
    by: ['id', 'versionNumber'],
  })
  @Authorize(['update', 'PromptTemplate'])
  @ApiParam({ name: 'id', description: 'Prompt template ID', type: String })
  @ApiParam({ name: 'versionNumber', description: 'Version number to activate', type: Number })
  @ApiResponse({ status: 404, description: 'Version not found' })
  async activateVersion(@Param('id') id: string, @Param('versionNumber', ParseIntPipe) versionNumber: number): Promise<PromptTemplateResponse> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const svc = this.promptService as any;
    const version = await svc.getVersion(id, versionNumber);
    if (!version) throw new NotFoundException(`Version ${versionNumber} not found for template ${id}`);

    // `updatePromptTemplate` requires `expectedVersion`. This route is a
    // server-driven rollback (no user-supplied If-Match) so we read the
    // template's current `_version` and pass it. A concurrent edit between
    // this read and the CAS write surfaces as `412 Precondition Failed`,
    // which is the correct behavior — the operator should retry.
    const currentTemplate = await this.promptService.getPromptTemplate(id);
    if (!currentTemplate) throw new NotFoundException(`Prompt template ${id} not found`);

    return this.promptService.updatePromptTemplate(id, {
      content: version.content,
      variables: version.variables,
      changeReason: `Activated version ${versionNumber}`,
      expectedVersion: currentTemplate.version,
    } as UpdatePromptTemplateRequest);
  }

  @Post('assign-department')
  @HttpCode(200)
  // TASK-873 — NARROWED from `manage:Department` to `update:Department`. This
  // route writes exactly three columns of one Department row: it delegates to
  // `DepartmentService.updatePromptConfig` under OCC and touches nothing else,
  // so `manage` was broader than the write it performs. The narrowing is what
  // lets the controller's own machine scope
  // (`svc:admin:prompt-template:manage`) carry the requirement without being
  // taught to ADMINISTER departments — `admin:department:manage` is that scope,
  // and `DepartmentController` accepts only its own. No seeded policy grants a
  // bare `update:Department`, so the human plane widens to nobody: TENANT_ADMIN
  // reaches it through `manage:Department` and SUPER_ADMIN through `manage:all`,
  // exactly as before.
  @Authorize(['update', 'Department'])
  @ApiOperation({ summary: 'Assign prompt templates to a department' })
  @ApiBody({ type: AssignDepartmentPromptRequest })
  @ApiResponse({ status: 200, description: 'Updated department prompt config', type: DepartmentResponse })
  @ApiResponse({ status: 403, description: 'Forbidden - caller lacks the update Department ability' })
  @ApiResponse({ status: 404, description: 'Department not found (or cross-tenant)' })
  async assignDepartment(@Body() request: AssignDepartmentPromptRequest): Promise<DepartmentResponse> {
    return this.promptService.assignToDepartment(request);
  }
}
