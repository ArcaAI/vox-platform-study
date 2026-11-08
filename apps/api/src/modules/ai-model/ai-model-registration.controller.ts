import {
  AiModelService,
  LocalModelPreviewQuery,
  LocalModelPreviewResponse,
  ModelPathRegistrationService,
  ModelResponse,
  RegisterFromPathRequest,
  RegisterFromProviderRequest,
  RegisterFromProviderResponse,
} from '@arcaai/applications';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Authorize, ForbidApiKey, RequiredSvcScopes } from '../../decorators';

/**
 * Model registration from a path already in the models bucket (TASK-1023 R4c):
 * `GET admin/ai-models/local/preview` and `POST admin/ai-models/register-from-path`.
 *
 * Registered BEFORE `AiModelAdminController` (static paths win over its `:id` family).
 *
 * AUTH-NOTE: `manage:all` understates the gate — the service requires a platform
 * admin (SUPER_ADMIN) with NO working tenant (`assertPlatformRegistryAdmin`).
 */
@ApiBearerAuth()
@ApiTags('admin-ai-models')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:ai-model:manage')
@Controller('admin/ai-models')
@Authorize(['manage', 'all'])
export class AiModelRegistrationController {
  constructor(
    private readonly pathRegistration: ModelPathRegistrationService,
    // TASK-1166 — register-from-provider writes registry rows through the registry service itself.
    private readonly aiModelService: AiModelService,
  ) {}

  /**
   * Inspect a folder or file in the models bucket and show what registering it would record.
   */
  @Get('local/preview')
  @ApiOperation({
    summary: 'Preview a model already in the models bucket',
    description:
      'Reads the objects under a path in the models bucket and returns what registering it would record: the bucket prefix, the ' +
      'path every serving pod loads, the primary file for a single-file loader, the layout (Hugging Face cache snapshot, published ' +
      'folder or plain files), every file with its size, the snapshot commit when there is one, and the registry fields derived from ' +
      'the files and `config.json` (slug, name, task, serving library, format, serving workload, architecture, compute type). The path ' +
      'may be given as the mount path, bucket-qualified, as an `s3://` URI or bare; a file path previews its folder. Nothing is written.',
  })
  @ApiResponse({ status: 200, type: LocalModelPreviewResponse })
  @ApiResponse({
    status: 400,
    description:
      "`PATH_INVALID` — the path is empty, the bucket root, contains a '.' or '..' segment, names another bucket, or is an ambiguous Hugging Face cache repo.",
  })
  @ApiResponse({ status: 403, description: 'Platform administrators only, with no working tenant selected.' })
  @ApiResponse({ status: 404, description: '`PATH_EMPTY` — nothing is stored under that path.' })
  async previewLocal(@Query() query: LocalModelPreviewQuery): Promise<LocalModelPreviewResponse> {
    return this.pathRegistration.previewLocal(query.path);
  }

  /**
   * Register a model whose weights are already in the models bucket.
   */
  @Post('register-from-path')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Register a model from a path in the models bucket',
    description:
      'Creates a platform model row (source `LOCAL`, self-hosted) for weights already stored in the models bucket — nothing is ' +
      'downloaded. Everything is derived as for the preview; any optional field in the body overrides what was derived. A model ' +
      'served by vLLM gets an estimated GPU memory size (weights × 1.25 + 1 GiB, marked as derived) so it can be served at once.',
  })
  @ApiResponse({ status: 201, type: ModelResponse })
  @ApiResponse({
    status: 400,
    description:
      '`PATH_INVALID` as for the preview; `SERVED_BY_REQUIRED` / `LIBRARY_REQUIRED` / `FORMAT_REQUIRED` — the files do not say it, ' +
      'choose it; `PRIMARY_OBJECT_REQUIRED` — a single-file loader and not exactly one candidate file, choose the file as the path; ' +
      '`INVALID_REGISTRATION` — the resulting row is invalid.',
  })
  @ApiResponse({ status: 403, description: 'Platform administrators only, with no working tenant selected.' })
  @ApiResponse({ status: 404, description: '`PATH_EMPTY` — nothing is stored under that path.' })
  @ApiResponse({ status: 409, description: '`SLUG_TAKEN` — a model with that slug is already registered.' })
  async registerFromPath(@Body() request: RegisterFromPathRequest): Promise<ModelResponse> {
    return this.pathRegistration.registerFromPath(request);
  }

  @Post('register-from-provider')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Register models served by a platform self-hosted provider',
    description:
      'TASK-1166 AC-B2. Creates one platform model per entry on a platform (SYSTEM) `openai-compatible` provider ' +
      'connection, all in one transaction: `provider` and `sourceConnectionId` name the connection, `wireModelId` is the ' +
      'entry id, `deploymentKind` follows the provider type (self-hosted → local, raw PHI), and no weights are tracked ' +
      '(`availability: NOT_APPLICABLE`). The ids come from `GET admin/providers/:service/:slug/discover` or are typed by ' +
      'hand when the provider has no `/v1/models`. Defaults: name = the id, slug = `<connection slug>-<id>`, task = the ' +
      'service’s main task. `contextLength` is required for the Ollama and LM Studio types. `limitedToPlans` limits a ' +
      'model to plans (empty = every tenant); TRIAL is refused. Every check runs before anything is written; a conflict ' +
      'answers `409 MODEL_ALREADY_REGISTERED` listing EVERY id in `conflicts` (`already-registered` with its `modelId`, ' +
      'or `slug-taken` with a `suggestedSlug`). `POST discovery/register` stays `410 Gone`.',
  })
  @ApiResponse({ status: 201, type: RegisterFromProviderResponse })
  @ApiResponse({
    status: 400,
    description:
      '`PROVIDER_NOT_REGISTRABLE` — not a platform `openai-compatible` connection (engine and cloud models: `POST admin/ai-models`) · ' +
      '`MODEL_CONTEXT_LENGTH_REQUIRED` (Ollama / LM Studio; lists `wireModelIds`) · `MODEL_PLAN_NOT_OFFERED` (TRIAL) · ' +
      '`MODEL_TASK_TYPE_MISMATCH` · `MODEL_ENTRY_DUPLICATED` · a body that fails validation.',
  })
  @ApiResponse({ status: 403, description: 'Platform administrators only, with no working tenant selected.' })
  @ApiResponse({ status: 404, description: '`PROVIDER_CONNECTION_NOT_FOUND` — no platform connection with that id.' })
  @ApiResponse({
    status: 409,
    description: '`MODEL_ALREADY_REGISTERED` — `conflicts` lists each id that is already registered or whose slug is taken.',
  })
  async registerFromProvider(@Body() request: RegisterFromProviderRequest): Promise<RegisterFromProviderResponse> {
    return this.aiModelService.registerFromProvider(request);
  }
}
