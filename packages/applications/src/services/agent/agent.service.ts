import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { createHash } from 'node:crypto';
import {
  AgentAssignmentRepository,
  AgentEntity,
  AgentFactory,
  AgentModelFallbackEntity,
  AgentModelFallbackFactory,
  AgentModelFallbackRepository,
  AgentRepository,
  AgentTask,
  AiModelAvailability,
  foldAgentLineage,
  AiModelEntity,
  AiModelRepository,
  CoreDatabaseService,
  McpServerRepository,
  ModelTaskType,
  PipelinePolicyScope,
  PromptTemplateEntity,
  PromptTemplateRepository,
  PromptVersionRepository,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  WorkflowDefinitionRepository,
  WorkflowDefinitionStatus,
} from '@arcaai/domains';
import type { JsonValue } from '@arcaai/domains';
import { ArgumentInvalidException, OptimisticConcurrencyException } from '@arcaai/exceptions';
import { authorableJsonSchemaProblems, jsonSchemaValueProblems } from '@arcaai/json-schema-subset';
import { STT_DIARIZATION_DEFAULT_EMBEDDING_MODEL_SETTING_KEY, type AgentCompiledConfig, type AgentCompiledPromptFragment } from '@arcaai/types';
import { TenantSettingsService } from '../settings-registry/tenant-settings.service';
import {
  buildPromptScope,
  AGENT_INSTRUCTION_SCHEMAS,
  AGENT_IO_DEFAULTS,
  AGENT_PARAMETER_SCHEMAS,
  AGENT_TASK_MODEL_TASK_TYPE,
  AGENT_TASK_SERVICE,
  PROMPT_COMPOSITION_JOIN,
  PROMPT_FRAGMENT_CONDITION_ROOT_SEVERITY,
  PROMPT_VARIABLE_UNDECLARED_SEVERITY,
  PromptCompositionEmptyError,
  PromptTemplateSyntaxError,
  PromptVariableUnresolvedError,
  agentConfigProblems,
  agentTagProblems,
  boundTemplateRefs,
  buildPortableBundle,
  canonicalJson,
  composeMessages,
  platformRules,
  readTextAgentMessage,
  conditionRootProblems,
  isCompositeInstruction,
  mapBoundTemplateRefs,
  portableBundleProblems,
  readPromptFragments,
  unguardedConditionPaths,
  renderTemplate,
  resolvedPromptVariableDeclarations,
  staticProjection,
  unresolvedPromptVariables,
  templateReferenceProblems,
  templateSyntaxProblems,
  withPlatformContextVariables,
  type AgentConfigView,
  type BoundTemplateRef,
  type DeclaredNamespaces,
  type AgentModelView,
  type AgentProviderCapabilities,
  stripRetiredAgentGuardrailOptOut,
  PROMPT_VERSION_POLICY_KEY,
  declaredPromptVersionPolicy,
  effectivePromptVersionPolicy,
} from '@arcaai/workflow-contract';
import { BaseService, DEFAULT_PAGE, DEFAULT_PAGE_SIZE, withFormattedPaginatedProps } from '../../common';
import { isPlatformHiddenAgentSlug } from './platform-hidden-agents';
// TASK-991 OD-3 / TASK-1036 W2 — which agent parameters the PLATFORM owns, derived from the
// contract's `platformManagedPaths` so the schema, this guard and the console cannot disagree.
import { carryForwardPlatformManagedParameters, platformManagedParameterChanges } from './platform-managed-parameters';
import { agentRequiredVariables } from './agent-required-variables';
import { isSuperAdmin } from '../../common/tenant-guards';
import { PolicyEngine } from '../../authorization/policy.engine';
import { IActiveUserContext } from '../../interfaces';
// TASK-889 — the membership-bounded cross-tenant step, declared beside `AgentPromotionService`'s
// ELEVATED one so the two are read together and neither is mistaken for the other.
import { runInTenantContext } from '../agentPromotion/tenant-context';
import { IDocumentTemplateService } from '../document-template/IDocumentTemplateService';
import type { IDocumentTemplateService as IDocumentTemplateServicePort } from '../document-template/IDocumentTemplateService';
import { IAgentAssignmentService } from '../agent-assignment/IAgentAssignmentService';
import type { IAgentAssignmentService as IAgentAssignmentServicePort } from '../agent-assignment/IAgentAssignmentService';
import { IProviderConnectionService } from '../ai-provider-connection/IProviderConnectionService';
import type { IProviderConnectionService as IProviderConnectionServicePort } from '../ai-provider-connection/IProviderConnectionService';
// TASK-890 L1 §3.7 — the provider CLASS table lives with the connection vocabulary it is derived
// from. This service is one of three consumers (the tenant catalogue and the BYO declaration are
// the others); the private `ENGINE_SERVED_PROVIDERS` that used to sit at the top of THIS file is
// gone, because two copies of "which providers serve their own weights" is two answers. It is not
// imported here either: `providerClassOf` is the only thing that should ever ASK that question,
// and a second reader of the raw set would be the first step back to a second answer.
import { MODEL_TASK_TYPE_SERVICE, providerClassOf, type ProviderClass, type ProviderService } from '../ai-provider-connection/constants';
import { IConsultationContextSchemaService } from '../consultation-context-schema/IConsultationContextSchemaService';
import { soleContextKindSchema, unwrapSingleKindContextPayload } from '../consultation-context-schema/context-schema-definition';
import type { OpenBindings, UserIdentityBinding } from '../consultation-context-schema/context-schema-definition';
import type {
  ContextSchemaReferenceResolution,
  IConsultationContextSchemaService as IConsultationContextSchemaServicePort,
} from '../consultation-context-schema/IConsultationContextSchemaService';
import { IInferenceReadinessService } from '../ai-readiness/IInferenceReadinessService';
import type { IInferenceReadinessService as IInferenceReadinessServicePort } from '../ai-readiness/IInferenceReadinessService';
import { modelReadinessFrom } from '../ai-readiness/inference-readiness.types';
import type { InferenceReadinessSnapshot, ModelReadiness } from '../ai-readiness/inference-readiness.types';
// TASK-947 (OD-8) — the TYPED variable declarations a prompt template carries. The composite
// form binds several templates behind ONE agent-level `variables` map, so publish has to notice
// when two of them mean different things by the same name; that check needs the declarations,
// and this is the one parser for them.
import { parsePromptVariableDeclarations, type PromptVariableDeclarationDto } from '../prompt-management/dto/prompt-variable-declaration.dto';
import { AgentDraftTestService } from './agent-draft-test.service';
import { AgentResolverService } from './agent-resolver.service';
import { redactConditionDetail } from './agent-condition-detail';
import { textWireProvider } from './text-generation-spec';
import type { CompiledModelRef } from './agent-wire-model';
import { AgentDtoMapper } from './agent.dto.mapper';
import { pinsAgentVersion, referencesAgentSlug } from './agent-usage.service';
import { codeForConfigProblem, hasBlocking, type AgentFinding, type AgentValidationReport } from './agent-findings';
import { agentReasoningProblems } from './agent-reasoning';
import { ActionConfirmationService } from '../settings-registry/action-confirmation.service';
import {
  agentBundlePayloadProblems,
  buildAgentBundlePayload,
  instructionForImport,
  readPromptTemplateRefs,
  toolServerIds,
  EVAL_GATE_KEY,
  PROMPT_TEMPLATE_ID_KEY,
  PROMPT_VERSION_NUMBER_KEY,
  type AgentBundlePayload,
  type AgentBundleTemplateResolution,
} from './agent-bundle';
import {
  AgentBundleResponse,
  AgentEffectiveContextSchemaResponse,
  AgentLineageAssignmentResponse,
  AgentResponse,
  AgentSummaryResponse,
  AgentSyncResponse,
  AgentTagSuggestionResponse,
  AgentTestAckResponse,
  AgentTestResultResponse,
  CloneAgentRequest,
  CreateAgentRequest,
  FinalizeAgentTestRequest,
  ImportAgentRequest,
  ListAgentLineagesQuery,
  NewAgentVersionRequest,
  PaginatedAgentLineageResponse,
  PublishAgentRequest,
  SyncAgentRequest,
  TestAgentRequest,
  UpdateAgentRequest,
  AgentArchiveBlockers,
  AgentArchiveResponse,
} from './dto';
import { agentInputBlock } from './agent-input-block';
import { IAgentService } from './IAgentService';
import { IGovernedPromptRegistry, isBlockingPromptFinding } from '../governed-prompt/IGovernedPromptRegistry';
import type { GovernedPieceFinding, IGovernedPromptRegistry as IGovernedPromptRegistryPort } from '../governed-prompt/IGovernedPromptRegistry';
import { piecesFromResolvedPrompt } from '../governed-prompt/governed-pieces';
import {
  IVersionCascadeQueue,
  cascadeEventTag,
  currentVersionCascadeActor,
  isVersionCascadeBaseMoved,
  versionCascadeBaseMoved,
  versionCascadeKeyOf,
  withVersionCascadeProvenance,
  type VersionCascadeMoveOutcome,
  type VersionCascadeProvenance,
  type VersionCascadeWriteOptions as AgentCascadeOptions,
} from '../version-cascade/IVersionCascadeQueue';

const AGENT_FILTER_MODEL = 'Agent';

/** TASK-1036 R1 — the tag autocomplete's page size, the prompt-template route's numbers. */
const TAG_SUGGESTION_DEFAULT_LIMIT = 20;
const TAG_SUGGESTION_MAX_LIMIT = 100;

/** TASK-965 — what a lineage nothing assigns reports; the console renders it as the "Unassigned" warning. */
const NO_ASSIGNMENT: AgentLineageAssignmentResponse = { tenantDefault: false, departmentCount: 0, selectorCount: 0, workflowCount: 0 };

const PUBLISHED_OR_DEPRECATED: ReadonlySet<WorkflowDefinitionStatus> = new Set([
  WorkflowDefinitionStatus.PUBLISHED,
  WorkflowDefinitionStatus.DEPRECATED,
]);

type ResolvedPrompt = AgentCompiledConfig['resolvedPrompt'];

/**
 * TASK-1047 FC-3 — what publish stamps on `compiledConfig.governance`: the guardrail policy version
 * the instruction pieces were screened PASS under, and their digests (pointer-rendered, FC-2).
 * Rides as an intersection like `requiredVariables`: `@arcaai/types` does not name it yet.
 */
export interface AgentCompiledGovernance {
  policyVersion: string;
  pieceDigests: string[];
}

/**
 * TASK-1036 OD-10 — a template version's variable DECLARATIONS, frozen beside its content in
 * `compiledConfig.resolvedPrompt` (and each composite fragment) so every lane can render an absent
 * OPTIONAL variable as `""` (`resolvedPromptVariableDeclarations` → `buildPromptScope`). Omitted
 * when the version declares none, so an artifact with nothing to say keeps its pre-1036 bytes.
 * Spread in, because `@arcaai/types`' `AgentCompiledConfig` (SDK lockstep, TASK-1039) does not
 * name the optional field yet.
 */
function frozenDeclarations(declarations: readonly PromptVariableDeclarationDto[] | undefined): { variables?: PromptVariableDeclarationDto[] } {
  return Array.isArray(declarations) && declarations.length > 0 ? { variables: declarations.map((declaration) => ({ ...declaration })) } : {};
}

/** Does this graph run the agent `slug` in one of its `core.agent` nodes? */
function graphRunsAgent(graph: unknown, slug: string): boolean {
  const nodes = (graph as { nodes?: unknown } | null | undefined)?.nodes;
  if (!Array.isArray(nodes)) return false;
  return nodes.some((node) => {
    const candidate = node as { type?: unknown; config?: { agentRef?: { slug?: unknown } } } | null;
    return candidate?.type === 'core.agent' && candidate.config?.agentRef?.slug === slug;
  });
}

/**
 * TASK-947 (OD-8) — what ONE resolved template fragment declares, carried from `resolvePrompt`
 * (which already read the row) to `promptTemplateFindings` (which needs it for the conflict
 * check). `key` is `null` for the single-template form, where a conflict is not expressible.
 */
interface FragmentTemplateVariables {
  key: string | null;
  path: string;
  declarations: PromptVariableDeclarationDto[];
}

/**
 * TASK-890 §3.4 — the frozen context-schema snapshot a published agent carries.
 *
 * The shape lives on `AgentCompiledConfig` (`packages/types/src/agent.ts`) since the wave-2b
 * close; this alias is the local NAME the service reads it under, so the freeze site and the two
 * consumers (`testScope`, `assertContextConforms`) name one type rather than restating it.
 *
 * TASK-950 D-3 — `userIdentity` rides along as an INTERSECTION rather than being restated on
 * `AgentCompiledConfig`, the same way `CompiledModelRef` carries `wireModelId`
 * (`agent-wire-model.ts`): the compiled artifact is JSON, `@arcaai/types` declares the members a
 * reader may RELY on, and every consumer of this key reads it structurally off the compiled
 * config exactly as `boundContextPayloadSchema` reads its sibling. Absent means "the pinned
 * schema declares no identity field" — the key is OMITTED, never stamped `null`, so an artifact
 * published before this ticket is byte-identical.
 */
export type AgentCompiledContextSchema = NonNullable<AgentCompiledConfig['contextSchema']> & {
  userIdentity?: UserIdentityBinding;
  /**
   * TASK-951 D-1 — every open-time mapping the pinned version declares, frozen for exactly
   * the reason `userIdentity` is: the planes that act on a client's stated department, visit
   * type, external reference or materialisable payload must not re-read a schema row to learn
   * WHERE those facts live. It rides as an intersection for the same reason its sibling does.
   *
   * OMITTED — never `{}` — when the pinned version declares none.
   */
  openBindings?: OpenBindings;
};

/**
 * What the caller of `publishFindings` needs to know about ONE agent a `core.agent` node
 * references (`PublishAgentView` in `@arcaai/workflow-contract`). Restated structurally rather
 * than imported so this service does not depend on the publish-gate module's own shape.
 */
export interface AgentPublishView {
  declaredVariables: string[];
  contextPayloadSchema: Record<string, unknown> | null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * Whether a connection row actually CARRIES key material (§3.7, the "resolves but never
 * delivers" split). An ENABLED but KEYLESS row is an incomplete setup, not a working credential:
 * publishing onto it sends the author to a 503 at run time with no clue why.
 */
function hasKeyMaterial(ciphertext: Uint8Array | null | undefined): boolean {
  return ciphertext !== null && ciphertext !== undefined && ciphertext.length > 0;
}

/**
 * The Agent authoring lifecycle (TASK-863). Rows are versions; a PUBLISHED/DEPRECATED row is
 * immutable here (`assertMutable`), by the DTO whitelist, and by the DB trigger. Every check
 * that decides publishability lives in `collectFindings` so `validate()` and `publish()` can
 * never disagree about what blocks.
 */
/**
 * TASK-1182 P-8 — a binding with its number stamped. A binding that declared no mode and had no
 * number is a NEW binding: it is written as `latest-approved` (OD-1), because once it carries a
 * number an absent mode would read as `pinned` (OD-6).
 */
function withStampedPin(binding: Record<string, unknown>, version: number): Record<string, unknown> {
  const isNew = binding.promptVersionNumber === undefined && declaredPromptVersionPolicy(binding) === null;
  return { ...binding, promptVersionNumber: version, ...(isNew ? { [PROMPT_VERSION_POLICY_KEY]: 'latest-approved' } : {}) };
}

@Injectable()
export class AgentService extends BaseService implements IAgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly agentRepository: AgentRepository,
    private readonly fallbackRepository: AgentModelFallbackRepository,
    private readonly aiModelRepository: AiModelRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    // Optional() + trailing so positional unit fixtures keep their arity; production DI always
    // supplies them. Absent ⇒ the corresponding check reports an ERROR finding (fail closed),
    // never a silent pass.
    @Optional() @Inject(IAgentAssignmentService) private readonly assignments?: IAgentAssignmentServicePort,
    @Optional() @Inject(IProviderConnectionService) private readonly providerConnections?: IProviderConnectionServicePort,
    @Optional() private readonly promptTemplateRepository?: PromptTemplateRepository,
    @Optional() private readonly promptVersionRepository?: PromptVersionRepository,
    // TASK-884. `PolicyEngine` is what makes "the caller holds manage:Agent in that OTHER
    // tenant" answerable from a service — a route decorator expresses `action + subject` and
    // cannot express "…and also over there" (the `AgentPromotionService` precedent).
    // `McpServerRepository` re-checks tool bindings when a copy crosses a tenant boundary.
    @Optional() private readonly policyEngine?: PolicyEngine,
    @Optional() private readonly mcpServerRepository?: McpServerRepository,
    // TASK-890 L8. TRAILING and @Optional() for the same reason as the block above: positional
    // unit fixtures keep their arity. Each absence has a DECLARED consequence, never a silent
    // pass — an unresolvable context pin is an ERROR finding, absent readiness reports
    // `unknown` (which never blocks), and a draft test without its transport is a 400 that
    // names the misconfiguration.
    @Optional() @Inject(IConsultationContextSchemaService) private readonly contextSchemas?: IConsultationContextSchemaServicePort,
    @Optional() @Inject(IInferenceReadinessService) private readonly readiness?: IInferenceReadinessServicePort,
    @Optional() private readonly draftTest?: AgentDraftTestService,
    // TASK-965 (OD-965-3) — the lineage list's "Serves" column reads the tenant's assignment
    // ROWS directly rather than through `IAgentAssignmentService.list`, which would emit a second
    // `ResourceViewed` for every grid load. TRAILING and @Optional() for the same reason as every
    // dependency above; absent ⇒ the summary reports no assignment, which the console renders as
    // the same "Unassigned" warning an unassigned slug gets.
    @Optional() private readonly assignmentRepository?: AgentAssignmentRepository,
    // OD-6 — the published workflows a schema-less agent inherits its context schema from.
    // TRAILING and @Optional() for the same reason as every dependency above; absent ⇒ no
    // inheritance, so a schema-less agent is checked against no `context.*` vocabulary.
    @Optional() private readonly workflowDefinitionRepository?: WorkflowDefinitionRepository,
    // TASK-1047 D2 — authoring-time screening of the instruction pieces (OD-4: blocking, no
    // override, guardrail down blocks too). TRAILING and @Optional() for the same reason as every
    // dependency above; `AgentServiceModule` always wires it, and only a hand-built fixture omits it.
    @Optional() @Inject(IGovernedPromptRegistry) private readonly governedPrompts?: IGovernedPromptRegistryPort,
    // TASK-1048 — the platform default speaker-embedding model (tenant -> SYSTEM `GlobalSetting`),
    // read only by the advisory ASR prerequisite findings. TRAILING and @Optional(); absent (or a
    // read that throws) skips that one check with a warn — validate/publish never breaks on it.
    @Optional() private readonly tenantSettings?: TenantSettingsService,
    // TASK-1057 — the platform policy deciding whether this action demands a reason. TRAILING and
    // @Optional() like every dependency above; the module always wires it, and only a hand-built
    // fixture omits it (absent ⇒ no policy, no stamp).
    @Optional() private readonly confirmations?: ActionConfirmationService,
    // TASK-1114 OD-9 — resolves a DRAFT row in memory for a non-text draft test. TRAILING and
    // @Optional() like every dependency above; absent ⇒ that test is a named 503.
    @Optional() private readonly draftResolver?: AgentResolverService,
    // TASK-1157 — the same answer the runtime gets for a named template. TRAILING and @Optional()
    // like every dependency above; absent ⇒ the check is skipped, and only a hand-built fixture omits it.
    @Optional() @Inject(IDocumentTemplateService) private readonly documentTemplates?: IDocumentTemplateServicePort,
    // TASK-1182 Phase C (P-21) — an activation starts the version cascade of the workflows that
    // follow this agent. TRAILING and @Optional(); absent ⇒ nothing moves (hand-built fixtures).
    @Optional() @Inject(IVersionCascadeQueue) private readonly versionCascade?: IVersionCascadeQueue,
  ) {
    super(eventEmitter, clsService, ResourceType.Agent);
  }

  // ============================================================
  // Reads
  // ============================================================

  /**
   * The caller tenant's OWN agents.
   *
   * TASK-890 L13 (OD-M) — there is no `includeTemplates`. It used to append the SYSTEM library to
   * a tenant's list, which is the shared-read posture §1.5 retires: an agent is CONTENT, so a
   * tenant sees the copies it was PROVISIONED with, each carrying `sourceTenantId = SYSTEM` for
   * the console's "from platform" badge. Nothing reads the SYSTEM library on a tenant-facing path.
   */
  async list(task?: AgentTask): Promise<AgentResponse[]> {
    const tenantId = this.requireTenant();
    const rows = await this.agentRepository.findAllForTenant(tenantId, task);
    this.broadcastSysEvent(SysEventType.ResourceViewed, { data: { task: task ?? null, count: rows.length } });
    return this.respondMany(rows);
  }

  /**
   * TASK-965 (OD-965-3) — the caller tenant's agents ONE ROW PER SLUG, paginated BY SLUG.
   *
   * `list()` above is one row per VERSION. That is the right shape for a Versions tab and the
   * wrong shape for a register: an agent with four versions rendered as four near-identical grid
   * rows, every count counted versions, and client-side grouping is wrong the moment a lineage
   * straddles a page boundary (which `list()` cannot even hit — it is unpaginated). This is the
   * register shape, and `count` counts LINEAGES.
   *
   * The assignment summary is joined here because "what serves this task" lives in
   * `AgentAssignment`, never on an agent row — and it is per SLUG, so it is reported on the
   * lineage rather than on a version (AG-15: a DRAFT v4 was badged as the tenant default).
   */
  async listLineages(query: ListAgentLineagesQuery): Promise<PaginatedAgentLineageResponse> {
    const tenantId = this.requireTenant();
    if (query.archived === true) return this.listArchivedLineages(tenantId, query);
    const props = withFormattedPaginatedProps(query, AGENT_FILTER_MODEL);
    const { data, count } = await this.agentRepository.findLineagesForTenant(tenantId, {
      page: props.page,
      limit: props.limit,
      task: query.task,
      filters: props.filters,
      search: props.search,
      searchFields: props.searchFields,
    });

    const [assignments, workflowCounts] = await Promise.all([
      this.assignmentSummaries(tenantId),
      this.workflowCounts(
        tenantId,
        data.map((lineage) => lineage.slug),
      ),
    ]);
    const slugs = await this.modelSlugMap(data.map((lineage) => lineage.task));

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { action: 'listLineages', task: query.task ?? null, count: data.length },
    });

    return new PaginatedAgentLineageResponse({
      count,
      limit: props.limit ?? DEFAULT_PAGE_SIZE,
      page: props.page ?? DEFAULT_PAGE,
      data: data.map((lineage) =>
        AgentDtoMapper.toLineageResponse(
          lineage,
          { ...(assignments.get(lineage.slug) ?? NO_ASSIGNMENT), workflowCount: workflowCounts.get(lineage.slug) ?? 0 },
          slugs,
        ),
      ),
    });
  }

  /** TASK-1157 AC-13 — distinct PUBLISHED workflows naming each slug, from ONE read for the whole page. */
  private async workflowCounts(tenantId: string, slugs: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (!this.workflowDefinitionRepository || slugs.length === 0) return counts;
    const rows = await this.workflowDefinitionRepository.findAll({
      filters: { tenantId, status: WorkflowDefinitionStatus.PUBLISHED, isActive: true, resourceStatus: ResourceStatusType.ENABLED },
    } as never);
    for (const slug of slugs) {
      const workflows = new Set(
        rows.filter((row) => row.tenantId === tenantId && referencesAgentSlug(row.compiledConfig, slug)).map((row) => row.slug),
      );
      if (workflows.size > 0) counts.set(slug, workflows.size);
    }
    return counts;
  }

  /**
   * TASK-1036 R1 — tag autocomplete for the agent editor, mirroring the prompt-template route.
   *
   * The caller tenant's OWN agents only (`findAllForTenant`; SYSTEM rows are never suggested), each
   * tag normalised to lower case (Q16) and counted per LINEAGE — an agent with four versions is one
   * agent carrying the tag, not four. Ranked by count (desc) then alphabetically; `q` is a
   * case-insensitive substring; `limit` 20 by default, capped at 100.
   */
  async listTagSuggestions(query: { q?: string; limit?: number }): Promise<AgentTagSuggestionResponse[]> {
    const tenantId = this.requireTenant();
    const limit = query.limit && query.limit > 0 ? Math.min(Math.floor(query.limit), TAG_SUGGESTION_MAX_LIMIT) : TAG_SUGGESTION_DEFAULT_LIMIT;
    const needle = query.q?.trim().toLowerCase();
    const rows = await this.agentRepository.findAllForTenant(tenantId);
    const slugsByTag = new Map<string, Set<string>>();
    for (const row of rows) {
      for (const raw of row.tags ?? []) {
        const tag = raw.trim().toLowerCase();
        if (tag.length === 0 || (needle && !tag.includes(needle))) continue;
        const slugs = slugsByTag.get(tag) ?? new Set<string>();
        slugs.add(row.slug);
        slugsByTag.set(tag, slugs);
      }
    }
    return [...slugsByTag.entries()]
      .map(([tag, slugs]) => ({ tag, count: slugs.size }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, limit);
  }

  /**
   * TASK-1094 M11 (OD-1) — archive a whole agent LINEAGE (every live version of the slug).
   *
   * Soft and reversible: each version row goes to `resourceStatus = ARCHIVED`, which every live
   * read (`findLineagesForTenant`, `findAllVersionsBySlug`, `findAllForTenant`) already excludes,
   * so the slug disappears from the register, the invocation plane and the resolvers at once.
   * Refused (409 `AGENT_IN_USE`, blockers listed) while the slug is assigned in this tenant or is
   * named by a `core.agent` node of a PUBLISHED workflow version — archiving either would break a
   * live consultation path. A lineage carries no single `_version`, so this is a state transition
   * with no If-Match (the `deprecate` precedent). Unknown or foreign slug ⇒ 404 (404-over-403).
   */
  async archiveLineage(slug: string): Promise<AgentArchiveResponse> {
    const tenantId = this.requireTenant();
    const versions = (await this.agentRepository.findAllVersionsBySlug(tenantId, slug)).filter((row) => row.tenantId === tenantId);
    if (versions.length === 0) throw new NotFoundException('Agent not found');

    const blockers = await this.archiveBlockers(tenantId, slug);
    if (blockers.assignments.length > 0 || blockers.workflows.length > 0) {
      throw new ConflictException({
        code: 'AGENT_IN_USE',
        message: `Agent \`${slug}\` is still in use — remove its ${blockers.assignments.length} assignment(s) and ${blockers.workflows.length} published workflow reference(s) before archiving it.`,
        blockers,
      });
    }

    const by = this.requestUserId ?? undefined;
    for (const version of versions) {
      version.archive(by);
      await this.agentRepository.update(version.id, version);
    }
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: versions[0].id,
      data: { action: 'archive', slug, versionCount: versions.length },
    });
    return { slug, archived: true, versionCount: versions.length };
  }

  /** TASK-1094 M11 (OD-1) — restore an archived lineage: every ARCHIVED version back to ENABLED. */
  async restoreLineage(slug: string): Promise<AgentArchiveResponse> {
    const tenantId = this.requireTenant();
    const rows = await this.agentRepository.findAll({ filters: { tenantId, slug, resourceStatus: ResourceStatusType.ARCHIVED } } as never);
    const versions = rows.filter((row) => row.tenantId === tenantId && row.slug === slug);
    if (versions.length === 0) throw new NotFoundException('Archived agent not found');

    const by = this.requestUserId ?? undefined;
    for (const version of versions) {
      version.enable(by);
      await this.agentRepository.update(version.id, version);
    }
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: versions[0].id,
      data: { action: 'restore', slug, versionCount: versions.length },
    });
    return { slug, archived: false, versionCount: versions.length };
  }

  /** What keeps `slug` from being archived: this tenant's assignments + PUBLISHED workflows naming it. */
  private async archiveBlockers(tenantId: string, slug: string): Promise<AgentArchiveBlockers> {
    const assignmentRows = this.assignmentRepository ? await this.assignmentRepository.findAllVisible(tenantId) : [];
    const assignments = assignmentRows
      .filter((row) => row.tenantId === tenantId && row.agentSlug === slug)
      .map((row) => ({
        scope: row.scope,
        scopeId: row.scopeId ?? null,
        task: row.task as AgentTask,
        selectorKey: row.selectorKey ? row.selectorKey : null,
      }));

    const workflowRows = this.workflowDefinitionRepository
      ? await this.workflowDefinitionRepository.findAll({
          filters: { tenantId, status: WorkflowDefinitionStatus.PUBLISHED, resourceStatus: ResourceStatusType.ENABLED },
        } as never)
      : [];
    const workflows = workflowRows
      .filter((row) => row.tenantId === tenantId && referencesAgentSlug(row.compiledConfig, slug))
      .map((row) => ({ slug: row.slug, versionNumber: row.versionNumber }))
      .sort((a, b) => a.slug.localeCompare(b.slug) || a.versionNumber - b.versionNumber);
    return { assignments, workflows };
  }

  /**
   * TASK-1182 P-2 — the workflow versions whose compiled artifact pins `slug@versionNumber`: PUBLISHED
   * and DEPRECATED, because a rollback can re-activate either. The same match `AgentUsageService` counts.
   */
  private async workflowsPinningVersion(
    tenantId: string,
    slug: string,
    versionNumber: number,
  ): Promise<Array<{ slug: string; versionNumber: number }>> {
    if (!this.workflowDefinitionRepository) return [];
    const rows = [];
    for (const status of [WorkflowDefinitionStatus.PUBLISHED, WorkflowDefinitionStatus.DEPRECATED]) {
      rows.push(
        ...(await this.workflowDefinitionRepository.findAll({ filters: { tenantId, status, resourceStatus: ResourceStatusType.ENABLED } } as never)),
      );
    }
    return rows
      .filter((row) => row.tenantId === tenantId && pinsAgentVersion(row.compiledConfig, slug, versionNumber))
      .map((row) => ({ slug: row.slug, versionNumber: row.versionNumber }))
      .sort((a, b) => a.slug.localeCompare(b.slug) || a.versionNumber - b.versionNumber);
  }

  /** `listLineages({ archived: true })` — ARCHIVED lineages, folded and paginated in memory. */
  private async listArchivedLineages(tenantId: string, query: ListAgentLineagesQuery): Promise<PaginatedAgentLineageResponse> {
    const rows = await this.agentRepository.findAll({
      filters: { tenantId, ...(query.task ? { task: query.task } : {}), resourceStatus: ResourceStatusType.ARCHIVED },
    } as never);
    const bySlug = new Map<string, AgentEntity[]>();
    for (const row of rows) {
      if (row.tenantId !== tenantId) continue;
      bySlug.set(row.slug, [...(bySlug.get(row.slug) ?? []), row]);
    }
    const lineages = [...bySlug.values()]
      .map((group) => foldAgentLineage(group as never))
      .sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
    const limit = query.limit && query.limit > 0 ? query.limit : DEFAULT_PAGE_SIZE;
    const page = query.page && query.page > 0 ? query.page : DEFAULT_PAGE;
    // Same skip derivation as formatFindAllProps: page is 1-based, and 0 also means the first page.
    const skip = Math.max(0, (page - 1) * limit);
    const slice = lineages.slice(skip, skip + limit);
    const slugs = await this.modelSlugMap(slice.map((lineage) => lineage.task));
    this.broadcastSysEvent(SysEventType.ResourceViewed, { data: { action: 'listLineages', archived: true, count: slice.length } });
    return new PaginatedAgentLineageResponse({
      count: lineages.length,
      limit,
      page,
      data: slice.map((lineage) => ({ ...AgentDtoMapper.toLineageResponse(lineage, NO_ASSIGNMENT, slugs), archived: true })),
    });
  }

  async getById(id: string): Promise<AgentResponse> {
    const entity = await this.loadVisible(id);
    this.broadcastSysEvent(SysEventType.ResourceViewed, { resourceId: entity.id });
    const response = await this.respond(entity);
    response.effectiveContextSchema = await this.effectiveContextSchemaOf(entity);
    return response;
  }

  /**
   * OD-6 / R1 — WHICH context schema this agent's prompt paths are checked against, and where it
   * came from: its own pin (`agent`), or — for an agent that pins none — the trigger schema of a
   * published workflow whose `core.agent` node runs it (`workflow`). `null` when neither applies.
   */
  private async effectiveContextSchemaOf(entity: AgentEntity): Promise<AgentEffectiveContextSchemaResponse | null> {
    if (entity.contextSchemaId) {
      const own = await this.resolveContextSchema(entity);
      return own.resolved ? { id: own.resolved.schemaId, versionNumber: own.resolved.versionNumber, inheritedFrom: 'agent' } : null;
    }
    const inherited = await this.workflowContextSchema(entity);
    return inherited ? { id: inherited.schemaId, versionNumber: inherited.versionNumber, inheritedFrom: 'workflow' } : null;
  }

  /**
   * OD-6 — the trigger context schema an agent with NO pin of its own inherits: the one a
   * published, active workflow of this tenant binds, when one of its `core.agent` nodes names this
   * agent. Workflows are read in slug order, so the answer is deterministic when several bind it.
   *
   * VALIDATION only — it is never frozen into the agent's compiled artifact, which keeps an agent
   * that pins nothing exactly the runtime artifact it was. TOTAL: any failure answers `null`
   * (no inheritance), because a publish must not fail on this method's own dependency.
   */
  private async workflowContextSchema(entity: AgentEntity): Promise<AgentCompiledContextSchema | null> {
    if (!this.workflowDefinitionRepository || !this.contextSchemas) return null;
    let definitions: Awaited<ReturnType<WorkflowDefinitionRepository['findActivePublishedByTenant']>>;
    try {
      definitions = await this.workflowDefinitionRepository.findActivePublishedByTenant(entity.tenantId);
    } catch {
      return null;
    }
    for (const definition of definitions) {
      if (!definition.contextSchemaId || !graphRunsAgent(definition.graph, entity.slug)) continue;
      try {
        const outcome = await this.contextSchemas.resolveReference(definition.contextSchemaId, definition.contextSchemaVersionNumber ?? null);
        if (outcome.outcome === 'failed') continue;
        return {
          schemaId: outcome.schemaId,
          versionNumber: outcome.versionNumber,
          versionId: outcome.versionId,
          payloadSchema: outcome.payloadSchema,
        };
      } catch {
        continue;
      }
    }
    return null;
  }

  async listVersions(id: string): Promise<AgentResponse[]> {
    const entity = await this.loadVisible(id);
    const versions = await this.agentRepository.findAllVersionsBySlug(entity.tenantId, entity.slug);
    this.broadcastSysEvent(SysEventType.ResourceViewed, { resourceId: entity.id, data: { action: 'listVersions', count: versions.length } });
    return this.respondMany(versions);
  }

  /**
   * TASK-974 D-1 — the BUSINESS plane, so a platform hidden agent is filtered OUT.
   *
   * For every ordinary tenant the row is simply absent (it lives in SYSTEM and is never cloned),
   * so this filter exists for the ONE tenant that owns a copy: the Global playground, where the
   * platform admin AUTHORS it before promotion. Without it, Global's integrators would see — and
   * be able to invoke — an agent that is not part of any tenant's product surface.
   */
  async listPublished(task?: AgentTask): Promise<AgentSummaryResponse[]> {
    const tenantId = this.requireTenant();
    const visible = await this.agentRepository.findPublishedActiveVisible(tenantId, task);
    const rows = visible.filter((row) => !isPlatformHiddenAgentSlug(row.slug));
    const defaults = await this.tenantDefaultSlugs(tenantId, [...new Set(rows.map((row) => row.task))]);
    this.broadcastSysEvent(SysEventType.ResourceViewed, { data: { action: 'listPublished', task: task ?? null, count: rows.length } });
    return rows.map((row) => AgentDtoMapper.toSummary(row, defaults.get(row.task) === row.slug));
  }

  async getPublishedBySlug(slug: string): Promise<AgentSummaryResponse> {
    const tenantId = this.requireTenant();
    // TASK-974 D-1 — the same 404 an unknown slug gets, raised BEFORE the read so a hidden agent
    // is indistinguishable from one that does not exist (404-over-403, applied to visibility).
    if (isPlatformHiddenAgentSlug(slug)) throw new NotFoundException('Agent not found');
    const row = await this.agentRepository.findPublishedActiveBySlug(tenantId, slug);
    if (!row) throw new NotFoundException('Agent not found');
    const defaults = await this.tenantDefaultSlugs(tenantId, [row.task]);
    this.broadcastSysEvent(SysEventType.ResourceViewed, { resourceId: row.id });
    return AgentDtoMapper.toSummary(row, defaults.get(row.task) === row.slug);
  }

  // ============================================================
  // Writes
  // ============================================================

  async create(dto: CreateAgentRequest): Promise<AgentResponse> {
    const tenantId = this.requireTenant();
    this.assertTagGrammar(dto.tags);
    // TASK-1036 W2 — before any read, so a refused create touches nothing.
    this.guardPlatformManagedParameters(dto.task, dto.parameters, undefined);
    const model = await this.loadModelOrThrow(dto.modelId, tenantId);
    const fallbackEntries = this.fallbackEntriesOf(dto) ?? [];
    const fallbackModels = await this.loadFallbackModelsOrThrow(
      fallbackEntries.map((entry) => entry.modelId),
      tenantId,
    );

    // TASK-1036 W3 — a library prompt bound without a pin gets the template's approved version.
    const instruction = await this.stampPromptPins(dto.instruction);
    const view = this.viewOf(dto.task, { ...dto, instruction });
    const findings = this.structuralFindings(view, model, fallbackModels);
    this.throwIfBlocking(findings, 'The agent configuration is not valid.');

    const saved = await this.databaseService.baseClient.$transaction(async (tx) => {
      const maxVersionNumber = await this.agentRepository.findMaxVersionNumber(tenantId, dto.slug, tx);
      const entity = AgentFactory.CreateAgent({
        tenantId,
        slug: dto.slug,
        name: dto.name,
        description: dto.description ?? null,
        task: dto.task,
        versionNumber: maxVersionNumber + 1,
        modelId: dto.modelId,
        contextSchemaId: dto.contextSchemaId ?? null,
        contextSchemaVersionNumber: dto.contextSchemaVersionNumber ?? null,
        instruction: (instruction ?? null) as JsonValue | null,
        parameters: (stripRetiredAgentGuardrailOptOut(dto.parameters) ?? null) as JsonValue | null,
        inputSchema: (dto.inputSchema ?? null) as JsonValue | null,
        outputSchema: (dto.outputSchema ?? null) as JsonValue | null,
        tools: (dto.tools ?? null) as JsonValue | null,
        tags: dto.tags ?? [],
        createdBy: this.requestUserId ?? undefined,
      });
      entity.validate();
      const created = await this.agentRepository.create(entity, tx);
      await this.writeFallbacks(
        created,
        fallbackModels,
        tx,
        fallbackEntries.map((entry) => entry.enabled),
      );
      return created;
    });

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      createdAt: saved.createdAt,
      data: { slug: saved.slug, versionNumber: saved.versionNumber, task: saved.task, modelId: saved.modelId },
    });
    return this.respond(saved);
  }

  async update(id: string, dto: UpdateAgentRequest, expectedVersion?: number): Promise<AgentResponse> {
    const entity = await this.loadOwned(id);
    this.assertMutable(entity);
    this.assertTagGrammar(dto.tags);
    // TASK-991 OD-3 — after `loadOwned` (existence first, privilege second: a gate whose answer
    // varies by ROW must never become an existence oracle) and before any field is applied, so a
    // refused write leaves the entity exactly as it was loaded.
    const parameters = this.guardPlatformManagedParameters(entity.task, dto.parameters, entity.parameters);

    const model = await this.loadModelOrThrow(dto.modelId ?? entity.modelId, entity.tenantId);
    const currentFallbacks = await this.fallbackRepository.findByAgentId(entity.id);
    const requestedFallbacks = this.fallbackEntriesOf(dto);
    const fallbackModels =
      requestedFallbacks !== undefined
        ? await this.loadFallbackModelsOrThrow(
            requestedFallbacks.map((entry) => entry.modelId),
            entity.tenantId,
          )
        : await this.loadFallbackModelsOrThrow(
            currentFallbacks.map((row) => row.modelId),
            entity.tenantId,
          );

    if (dto.name !== undefined) entity.name = dto.name;
    if (dto.description !== undefined) entity.description = dto.description;
    if (dto.modelId !== undefined) entity.modelId = dto.modelId;
    if (dto.contextSchemaId !== undefined) entity.contextSchemaId = dto.contextSchemaId;
    if (dto.contextSchemaVersionNumber !== undefined) entity.contextSchemaVersionNumber = dto.contextSchemaVersionNumber;
    if (dto.instruction !== undefined) entity.instruction = (await this.stampPromptPins(dto.instruction)) as JsonValue;
    if (parameters !== undefined) entity.parameters = stripRetiredAgentGuardrailOptOut(parameters) as JsonValue;
    if (dto.inputSchema !== undefined) entity.inputSchema = dto.inputSchema as JsonValue;
    if (dto.outputSchema !== undefined) entity.outputSchema = dto.outputSchema as JsonValue;
    if (dto.tools !== undefined) entity.tools = dto.tools as JsonValue;
    if (dto.tags !== undefined) entity.tags = dto.tags;

    const findings = this.structuralFindings(this.viewOf(entity.task, entity), model, fallbackModels);
    this.throwIfBlocking(findings, 'The agent configuration is not valid.');

    // Any edit invalidates a VALIDATED row: the report no longer describes these bytes.
    if (entity.status === WorkflowDefinitionStatus.VALIDATED) {
      entity.status = WorkflowDefinitionStatus.DRAFT;
      entity.validationReport = null;
      entity.validatedAt = null;
    }

    this.assertExpectedVersion(entity, expectedVersion ?? dto.expectedVersion);
    const replaceFallbacks = requestedFallbacks !== undefined;
    if (!entity.hasChanges && !replaceFallbacks) {
      throw new ArgumentInvalidException('No changes to write.');
    }
    entity.updatedBy = this.requestUserId ?? undefined;
    entity.validate();

    const casVersion = expectedVersion ?? dto.expectedVersion ?? entity.version;
    const updated = await this.databaseService.baseClient.$transaction(async (tx) => {
      if (replaceFallbacks) {
        await this.fallbackRepository.deleteAllForAgent(entity.id, tx);
        await this.writeFallbacks(
          entity,
          fallbackModels,
          tx,
          (requestedFallbacks ?? []).map((entry) => entry.enabled),
        );
      }
      return this.agentRepository.updateWithVersion(entity.id, entity, casVersion, tx);
    });

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: { action: 'update', previousVersion: casVersion, newVersion: updated.version },
    });
    return this.respond(updated);
  }

  async deleteById(id: string): Promise<AgentResponse> {
    const entity = await this.loadOwned(id);
    if (entity.isActive) {
      throw new ConflictException('This is the ACTIVE published version of its slug — deprecate it (or activate another version) before deleting.');
    }
    // TASK-1182 AC-2 — a version a workflow still pins keeps RUNNING (OD-21); deleting it would break
    // that workflow at run time. Refused with the pinning versions listed, after existence (`loadOwned`).
    const pinnedBy = await this.workflowsPinningVersion(entity.tenantId, entity.slug, entity.versionNumber);
    if (pinnedBy.length > 0) {
      throw new ConflictException({
        code: 'AGENT_VERSION_IN_USE',
        message: `Agent \`${entity.slug}\` v${entity.versionNumber} is pinned by ${pinnedBy.length} workflow version(s) — republish them on another version before deleting it.`,
        workflows: pinnedBy,
      });
    }
    const deleted = await this.agentRepository.softDelete(entity.id, this.requestUserId ?? undefined);
    this.broadcastSysEvent(SysEventType.ResourceDeleted, { resourceId: entity.id, data: { slug: entity.slug, versionNumber: entity.versionNumber } });
    return this.respond(deleted ?? entity);
  }

  async validate(id: string): Promise<AgentResponse> {
    const entity = await this.loadOwned(id);
    this.assertMutable(entity);
    const { report } = await this.collectFindings(entity);

    entity.validationReport = report as unknown as JsonValue;
    entity.validatedAt = new Date();
    entity.status = report.blocking ? WorkflowDefinitionStatus.DRAFT : WorkflowDefinitionStatus.VALIDATED;
    entity.updatedBy = this.requestUserId ?? undefined;
    const updated = await this.agentRepository.update(entity.id, entity);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: { action: 'validate', blocking: report.blocking, findings: report.findings.length },
    });
    return this.respond(updated);
  }

  async publish(id: string, dto: PublishAgentRequest, options: AgentCascadeOptions = {}): Promise<AgentResponse> {
    const entity = await this.loadOwned(id);
    this.assertMutable(entity);
    // TASK-1182 P-14 — a `latest-approved` pin is frozen at PUBLISH, the way a workflow freezes a
    // `follow-active` agent: a draft saved before an approval must not publish the older prompt.
    // Only numbered `latest-approved` bindings move here; an unpinned one is still refused below.
    entity.instruction = (await this.stampPromptPins(entity.instruction, { numberedOnly: true })) as JsonValue;

    const { report, model, fallbackModels, resolvedPrompt, contextSchema, governance } = await this.collectFindings(entity);
    entity.validationReport = report as unknown as JsonValue;
    entity.validatedAt = new Date();
    if (report.blocking) {
      // Persist the report so the console can show WHY, then fail closed.
      entity.status = WorkflowDefinitionStatus.DRAFT;
      await this.agentRepository.update(entity.id, entity);
      this.throwIfBlocking(report.findings, 'The agent cannot be published.');
    }

    const fallbackRows = await this.fallbackRepository.findByAgentId(entity.id);
    // TASK-1047 FC-3 — the screened instruction pieces ride on the artifact, so a run-time reader
    // with no registry access (the harness, FC-6) can verify a composed system message against them.
    // Omitted — never `null` — when nothing was screened.
    const compiled = {
      ...this.compile(entity, model as AiModelEntity, fallbackModels, fallbackRows, resolvedPrompt, contextSchema),
      ...(governance ? { governance } : {}),
    };
    entity.compiledConfig = compiled as unknown as JsonValue;
    entity.compiledConfigChecksum = checksumOf(compiled);
    entity.status = WorkflowDefinitionStatus.PUBLISHED;
    entity.publishedAt = new Date();
    entity.updatedBy = this.requestUserId ?? undefined;
    // TASK-1182 P-18 — a cascade-created version says what created it.
    if (options.cascade) entity.metaData = withVersionCascadeProvenance(entity.metaData, options.cascade, entity.publishedAt);

    const activate = dto.activate ?? true;
    let updated: AgentEntity;
    if (activate && options.expectedBase) {
      // TASK-1182 P-13c (review C2) — a cascade activation demotes ITS base by compare-and-set on the
      // base's `_version`, inside the same transaction as the activation write. An admin activation
      // that landed while the gates above ran has already demoted (and so re-versioned) the base, so
      // the CAS fails and nothing is written: the admin's version is never demoted by a stale copy.
      entity.isActive = true;
      entity.validate();
      const expected = options.expectedBase;
      updated = await this.databaseService.baseClient.$transaction(async (tx) => {
        const base = await this.loadOwned(expected.id);
        base.isActive = false;
        base.updatedBy = this.requestUserId ?? undefined;
        try {
          await this.agentRepository.updateWithVersion(base.id, base, expected.version, tx);
        } catch (error) {
          if (error instanceof OptimisticConcurrencyException) throw versionCascadeBaseMoved(entity.slug);
          throw error;
        }
        return this.agentRepository.update(entity.id, entity, tx);
      });
    } else {
      if (activate) {
        entity.isActive = true;
        await this.demoteExistingActive(entity.tenantId, entity.slug, entity.id);
      }
      entity.validate();
      // Not a CAS on purpose (the WorkflowDefinition call): a publish never 412s on unrelated metadata drift.
      updated = await this.agentRepository.update(entity.id, entity);
    }

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: {
        action: 'publish',
        versionNumber: updated.versionNumber,
        compiledConfigChecksum: updated.compiledConfigChecksum,
        activate,
        ...cascadeEventTag(options),
      },
    });
    const cascade = activate ? await this.enqueueActivationCascade(updated, options) : null;
    return this.withCascade(await this.respond(updated), cascade);
  }

  async newVersion(sourceId: string, dto: NewAgentVersionRequest, options: AgentCascadeOptions = {}): Promise<AgentResponse> {
    const tenantId = this.requireTenant();
    const source = await this.loadVisible(sourceId);
    const ownLineage = source.tenantId === tenantId;
    if (!ownLineage && source.status !== WorkflowDefinitionStatus.PUBLISHED) {
      // A SYSTEM draft is unreleased platform work; only its published rows are templates.
      throw new NotFoundException('Agent not found');
    }
    if (ownLineage && dto.slug !== undefined && dto.slug !== source.slug) {
      throw new BadRequestException('A new version of your own agent keeps its slug; branch a SYSTEM agent to start a new lineage.');
    }
    const slug = ownLineage ? source.slug : (dto.slug ?? source.slug);
    // TASK-890 H-6, the BRANCH half: a new version off a SYSTEM template must inherit the
    // template's fallback chain, and that chain is only readable under the SOURCE's tenant.
    const sourceFallbacks = await runInTenantContext(this.clsService, source.tenantId, () => this.fallbackRepository.findByAgentId(source.id));
    const fallbackModels = await this.loadFallbackModelsOrThrow(
      sourceFallbacks.map((row) => row.modelId),
      tenantId,
    );

    const saved = await this.databaseService.baseClient.$transaction(async (tx) => {
      const maxVersionNumber = await this.agentRepository.findMaxVersionNumber(tenantId, slug, tx);
      const entity = AgentFactory.CreateAgent({
        tenantId,
        slug,
        name: dto.name ?? source.name,
        description: dto.description ?? source.description ?? null,
        task: source.task,
        versionNumber: maxVersionNumber + 1,
        parentVersionId: source.id,
        modelId: source.modelId,
        contextSchemaId: ownLineage ? (source.contextSchemaId ?? null) : null,
        contextSchemaVersionNumber: ownLineage ? (source.contextSchemaVersionNumber ?? null) : null,
        instruction: source.instruction ?? null,
        parameters: source.parameters ?? null,
        inputSchema: source.inputSchema ?? null,
        outputSchema: source.outputSchema ?? null,
        tools: source.tools ?? null,
        tags: source.tags ?? [],
        createdBy: this.requestUserId ?? undefined,
      });
      entity.validate();
      const created = await this.agentRepository.create(entity, tx);
      await this.writeFallbacks(created, fallbackModels, tx);
      return created;
    });

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      createdAt: saved.createdAt,
      data: {
        action: ownLineage ? 'newVersion' : 'branchTemplate',
        slug: saved.slug,
        versionNumber: saved.versionNumber,
        parentVersionId: source.id,
        ...cascadeEventTag(options),
      },
    });
    return this.respond(saved);
  }

  /**
   * TASK-1182 Phase C (P-12, P-13) — move ONE agent lineage forward for a prompt approval: branch its
   * ACTIVE version (`newVersion`), then `publish` it, which re-stamps every `latest-approved` binding
   * to the template's current approved version (P-14) and runs every publish gate. Never an in-place
   * edit. `activate` is the OD-8 decision the executor took from the approval's verdict; a held
   * version is published but not active.
   *
   * - P-13b: a version of the lineage already carrying this trigger key ⇒ `noop` (a retry).
   * - P-13c: the active version must still be `baseId` right before the publish; otherwise the draft
   *   is withdrawn and `base-moved` is returned, so an admin's publish in the meantime is never
   *   demoted by a copy of its predecessor. Agent publish is not transactional, so the check sits
   *   immediately before it rather than inside one transaction; the queue's single flight (P-13d)
   *   keeps cascades from racing each other.
   * - A publish refused by a gate withdraws the draft and rethrows; the lineage keeps its version.
   */
  async advancePromptPins(baseId: string, input: { provenance: VersionCascadeProvenance; activate: boolean }): Promise<VersionCascadeMoveOutcome> {
    const tenantId = this.requireTenant();
    const base = await this.loadOwned(baseId);
    if (!base.isActive || base.status !== WorkflowDefinitionStatus.PUBLISHED) return { outcome: 'base-moved' };
    const lineage = await this.agentRepository.findAllVersionsBySlug(tenantId, base.slug);
    const done = lineage.find((row) => versionCascadeKeyOf(row.metaData) === input.provenance.key);
    // Review C1 — say whether the version this trigger already made is the ACTIVE one, so a retried
    // job still runs the workflow step for it.
    if (done)
      return {
        outcome: 'noop',
        id: done.id,
        versionNumber: done.versionNumber,
        active: done.isActive && done.status === WorkflowDefinitionStatus.PUBLISHED,
      };

    const draft = await this.newVersion(base.id, {}, { cascade: input.provenance });
    try {
      // P-13c — the base is re-checked INSIDE the activation write (compare-and-set on its `_version`).
      const published = await this.publish(
        draft.id,
        { activate: input.activate },
        { cascade: input.provenance, expectedBase: { id: base.id, version: base.version } },
      );
      return { outcome: input.activate ? 'moved' : 'held', id: published.id, versionNumber: published.versionNumber };
    } catch (error) {
      // swallow-ok: the withdrawal is best effort; the publish failure below is what the cascade reports.
      await this.deleteById(draft.id).catch(() => undefined);
      if (isVersionCascadeBaseMoved(error)) return { outcome: 'base-moved' };
      throw error;
    }
  }

  /**
   * TASK-965 (OD-965-1) — ROLLBACK: elect an already-PUBLISHED version ACTIVE for its slug.
   *
   * Before this, `publish()` was the ONLY writer of `isActive = true` and `assertMutable`
   * refuses a PUBLISHED row, so a published-but-inactive version could never serve again: the
   * only way "back" to v2 was to branch it and publish v4, which adds another row to the very
   * list the owner called chaotic. Activation is a POINTER move, not an edit — the published
   * bytes are untouched, so the immutability rule is not bent to allow it.
   *
   * PUBLISHED only. A DRAFT/VALIDATED row has no compiled config to serve, and a DEPRECATED one
   * was explicitly retired — reviving it silently would make "Deprecated" mean nothing. Both are
   * a 400 naming the status.
   */
  async activate(id: string): Promise<AgentResponse> {
    const entity = await this.loadOwned(id);
    if (entity.status !== WorkflowDefinitionStatus.PUBLISHED) {
      throw new BadRequestException(
        `Only a PUBLISHED agent version can be activated (this one is ${entity.status}). Publish the draft, or branch a new version from the deprecated one.`,
      );
    }

    const demoted = await this.demoteExistingActive(entity.tenantId, entity.slug, entity.id);
    entity.isActive = true;
    entity.updatedBy = this.requestUserId ?? undefined;
    const updated = await this.agentRepository.update(entity.id, entity);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: {
        action: 'activate',
        slug: updated.slug,
        versionNumber: updated.versionNumber,
        demotedVersionNumber: demoted?.versionNumber ?? null,
      },
    });
    // TASK-1182 OD-9 — a rollback is an activation: workflows that follow this agent follow it back.
    const cascade = await this.enqueueActivationCascade(updated);
    return this.withCascade(await this.respond(updated), cascade);
  }

  /**
   * TASK-1182 Phase C (P-16, P-21) — hand an activation to the version cascade, AFTER the write.
   * Not from inside a prompt cascade (that job runs the workflow step for all its agents at once),
   * and never for SYSTEM (OD-10). The port never throws.
   */
  private async enqueueActivationCascade(
    entity: AgentEntity,
    options: AgentCascadeOptions = {},
  ): Promise<{ queued: boolean; jobId?: string } | null> {
    if (!this.versionCascade || options.cascade || entity.tenantId === SYSTEM_TENANT_ID) return null;
    return this.versionCascade.enqueue({
      kind: 'agent-activated',
      tenantId: entity.tenantId,
      slug: entity.slug,
      versionNumber: entity.versionNumber,
      activationRevision: entity.version,
      triggeredBy: this.requestUserId ?? null,
      actor: currentVersionCascadeActor(this.clsService),
    });
  }

  private withCascade(response: AgentResponse, cascade: { queued: boolean; jobId?: string } | null): AgentResponse {
    return cascade ? Object.assign(response, { cascade }) : response;
  }

  async deprecate(id: string): Promise<AgentResponse> {
    const entity = await this.loadOwned(id);
    if (entity.status !== WorkflowDefinitionStatus.PUBLISHED) {
      throw new BadRequestException(`Only a PUBLISHED agent version can be deprecated (this one is ${entity.status}).`);
    }
    entity.status = WorkflowDefinitionStatus.DEPRECATED;
    entity.deprecatedAt = new Date();
    entity.isActive = false;
    entity.updatedBy = this.requestUserId ?? undefined;
    const updated = await this.agentRepository.update(entity.id, entity);
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: { action: 'deprecate', versionNumber: updated.versionNumber },
    });
    return this.respond(updated);
  }

  // ============================================================
  // The draft-agent test bench (TASK-890 §3.8, F-7)
  // ============================================================
  //
  // The gap this closes: before it, the only way to find out what an agent's prompt actually
  // renders to was to publish it, assign it and start a consultation. Every authoring mistake
  // — an unresolved variable, a template bound to the wrong version, a model nothing serves —
  // surfaced in front of a clinician instead of in front of its author.
  //
  // The bench compiles the DRAFT through the SAME `collectFindings` + `compile` path publish
  // uses and never persists `compiledConfig`. That identity is the whole point: a bench that
  // ran a different assembly would be a second implementation of the thing being tested, and
  // "it worked on the bench" would stop meaning anything.

  /**
   * §3.8 — assemble (and optionally run) one DRAFT agent.
   *
   * A dry run (the DEFAULT) generates nothing, meters nothing and returns the exact bytes that
   * would have gone to TEXT. That is the cheapest possible answer to "why is my prompt wrong",
   * and it is the default precisely so that finding out costs nothing.
   *
   * A non-dry run charges the tenant's own `monthlyLlmTokens` (OD-E: the test COUNTS — a bench
   * that spent platform money invisibly would be the one path where usage did not add up).
   *
   * @throws ConflictException — the row is PUBLISHED/DEPRECATED (a published agent is invoked,
   *   not tested: `POST /agents/{slug}/invocations`)
   * @throws NotFoundException — unknown, foreign, or SYSTEM id (404-over-403)
   * @throws BadRequestException — a blocking finding (with the findings), an unresolved prompt
   *   variable (naming the path), or a partial `{provider, model}` override
   */
  async testDraft(id: string, dto: TestAgentRequest): Promise<AgentTestAckResponse> {
    const entity = await this.loadOwned(id);
    if (PUBLISHED_OR_DEPRECATED.has(entity.status)) {
      throw new ConflictException({
        message: `Agent ${entity.id} is ${entity.status}; a published agent is INVOKED, not tested. Use POST /agents/${entity.slug}/invocations, or branch a new version to keep editing.`,
        code: 'AGENT_NOT_DRAFT',
      });
    }
    if (dto.provider !== undefined || dto.model !== undefined) {
      if (!dto.provider || !dto.model) {
        throw new BadRequestException({ message: '`provider` and `model` must be supplied together.', code: 'PROVIDER_MODEL_PAIR' });
      }
    }

    const { report, model, fallbackModels, resolvedPrompt, contextSchema } = await this.collectFindings(entity, 'draft');
    // The same refusal publish makes, with the same shape the console already renders. Nothing
    // is persisted: a test must not move a draft's status or overwrite its stored report.
    this.throwIfBlocking(report.findings, 'The agent cannot be tested.');
    const compiled = this.compile(
      entity,
      model as AiModelEntity,
      fallbackModels,
      await this.fallbackRepository.findByAgentId(entity.id),
      resolvedPrompt,
      contextSchema,
    );

    // Built through the same failure mapping as the render below: a `{ path }` binding resolves
    // through the grammar, so an unresolvable one is a 400 naming the path, not a 500.
    const scope = this.renderMapped(() => this.testScope(entity, dto, contextSchema, compiled.resolvedPrompt));
    // TASK-947 — the SAME composition the invocation route runs, so what the bench shows is
    // what production sends: a composite is SELECTED and joined here, never served as its static
    // projection (which would show an author the base prompt and hide the branch they came to test).
    // TASK-983 R9 — the bench reports EVERY unresolved placeholder, not just the first, so an
    // author fixes a nine-variable prompt in one pass. The `code` and `path` are unchanged
    // (`PROMPT_VARIABLE_UNRESOLVED` + the first path, the shape the console and the admin
    // OpenAPI already document); `missingVariables` rides along additively.
    const missingVariables = unresolvedPromptVariables(compiled.resolvedPrompt, scope);
    if (missingVariables.length > 0) {
      throw new BadRequestException({
        message:
          `The prompt references ${missingVariables.length} variable(s) this test does not supply: ` +
          `${missingVariables.map((path) => `\`${path}\``).join(', ')}. ` +
          'Supply them in `context` / `input` / `variables`, or give the placeholders a `default("…")`.',
        code: 'PROMPT_VARIABLE_UNRESOLVED',
        path: missingVariables[0],
        missingVariables,
      });
    }
    // The ONE composer — the same `composeMessages` call the invocation route makes, so the bench
    // shows exactly the system + user messages production sends (platform rules included).
    // TASK-1036 OD-8 — `message`, else the deprecated `text` alias (the invocation route's read).
    const turn = readTextAgentMessage(dto.input);
    const inputText = turn !== undefined ? this.render(turn, scope, typeof dto.input?.message === 'string' ? 'input.message' : 'input.text') : '';
    const composed = this.renderMapped(() =>
      composeMessages({
        platformRules: platformRules(),
        resolvedPrompt: compiled.resolvedPrompt,
        scope,
        dataBlocks: [agentInputBlock(inputText)],
        templateRef: `agent:${entity.slug}`,
      }),
    );
    const assembledSystemPrompt = composed.system;
    const assembledUserPrompt = composed.user;

    const resolved = await this.testTarget(entity, model as AiModelEntity, dto);
    const ack: AgentTestAckResponse = {
      mode: 'dry-run',
      findings: report.findings as AgentTestAckResponse['findings'],
      assembledSystemPrompt,
      // OD-11 — only a composite HAS a composition; the two single-body forms would carry an
      // empty pair that reads as "nothing was selected", which is a different and wrong claim.
      ...(compiled.resolvedPrompt?.source === 'composite'
        ? {
            composition: {
              selected: [...composed.selected],
              excluded: composed.excluded.map((exclusion) => ({
                key: exclusion.key,
                reason: exclusion.reason,
                // R2 L-5 — the SHAPE of the problem, never an operand the caller's scope supplied.
                ...(exclusion.detail === undefined ? {} : { detail: redactConditionDetail(exclusion.detail) }),
              })),
            },
          }
        : {}),
      assembledUserPrompt,
      resolved,
    };
    if (dto.dryRun ?? true) return ack;

    if (entity.task !== AgentTask.TEXT_GENERATION) {
      // TASK-1114 OD-9 — a SPEECH_TO_TEXT / TEXT_TO_SPEECH / NAMED_ENTITY_RECOGNITION draft runs
      // through its task's OWN path (it used to answer 400 `DRY_RUN_ONLY`).
      return { ...ack, mode: 'run', result: await this.runDraftTask(entity, compiled, dto) };
    }
    if (inputText.length === 0) {
      // Refused rather than sent: an empty prompt spends the tenant's own `monthlyLlmTokens`
      // allowance on a generation that answers nothing, and the author would read the resulting
      // noise as a defect in their agent. A DRY run with no `input.text` is fine — it still shows
      // the assembled system prompt and the resolved target.
      throw new BadRequestException({
        message: 'A live agent test needs something to run on: supply `input.message`. (A dry run does not.)',
        code: 'TEST_INPUT_REQUIRED',
      });
    }
    if (!this.draftTest) {
      throw new BadRequestException('A non-dry agent test cannot run: the test transport is not wired in this composition.');
    }

    const submission = await this.draftTest.submit({
      tenantId: entity.tenantId,
      // TASK-1050 — the agent under test names the bench run's guardrail evaluation.
      agentSlug: entity.slug,
      prompt: assembledUserPrompt,
      systemPrompt: assembledSystemPrompt,
      provider: resolved.provider,
      model: resolved.model,
      // The bench states the bound row's locality exactly as the published agent's calls will.
      deploymentKind: resolved.source === 'row' ? ((model as AiModelEntity).deploymentKind ?? null) : null,
      // TASK-958 F11 — the account the draft is BOUND to (D-3: the model row names the
      // connection), so the bench spends the same one the published agent will. Sent only
      // when the target is the row's OWN: a caller-supplied `{provider, model}` override is
      // a different target, and the row's connection says nothing about it.
      ...(resolved.source === 'row' && (model as AiModelEntity).sourceConnectionId
        ? {
            connectionId: (model as AiModelEntity).sourceConnectionId,
            connectionProvider: (model as AiModelEntity).provider ?? null,
          }
        : {}),
      // TASK-891 (OD-4) — the draft's reasoning posture travels with the run. The bench is where
      // an author checks the control they just set, so it has to be the run that obeys it.
      generation: asRecord(compiled.parameters)?.generation,
    });
    return { ...ack, mode: 'stream', taskId: submission.taskId, streamUrl: submission.streamUrl };
  }

  /**
   * TASK-1114 OD-9 / AC-13 / AC-17 — run a NON-TEXT draft once, through the gateway's own path for
   * its task (`DraftTaskRunner`, registered by the gateway at boot), marked `runKind=test`.
   *
   * The draft is resolved IN MEMORY from the row under test (`resolveDraft`), never by slug, so a
   * published version of the lineage is never what runs. `overrides` reach that one run and are
   * never written anywhere — this method persists nothing.
   */
  private async runDraftTask(
    entity: AgentEntity,
    compiled: AgentCompiledConfig,
    dto: TestAgentRequest,
  ): Promise<NonNullable<AgentTestAckResponse['result']>> {
    const input = dto.input ?? {};
    if (entity.task === AgentTask.SPEECH_TO_TEXT) {
      if (!dto.mediaId) {
        throw new BadRequestException({
          message: 'A live SPEECH_TO_TEXT test needs audio to transcribe: supply `mediaId`.',
          code: 'TEST_MEDIA_REQUIRED',
        });
      }
    } else {
      const field = entity.task === AgentTask.TEXT_TO_SPEECH ? '`input.text` or `input.ssml`' : '`input.text`';
      const hasText = typeof input.text === 'string' && input.text.length > 0;
      const hasSsml = entity.task === AgentTask.TEXT_TO_SPEECH && typeof input.ssml === 'string' && input.ssml.length > 0;
      if (!hasText && !hasSsml) {
        throw new BadRequestException({
          message: `A live ${entity.task} test needs something to run on: supply ${field}.`,
          code: 'TEST_INPUT_REQUIRED',
        });
      }
    }
    const runner = this.draftTest?.draftTaskRunner ?? null;
    if (!this.draftResolver || !runner) {
      throw new ServiceUnavailableException({
        message: `A live ${entity.task} draft test cannot run: the gateway has not wired its test path.`,
        code: 'DRAFT_TEST_RUNNER_UNAVAILABLE',
      });
    }
    // ASR is a chain plane (`AsrAgentResolverService` resolves its primary with `mark`): a primary
    // whose named connection cannot serve fails that chain closed rather than the whole test.
    const binding = entity.task === AgentTask.SPEECH_TO_TEXT ? 'mark' : 'fail-closed';
    const resolved = await this.draftResolver.resolveDraft(entity, compiled, entity.tenantId, binding);
    const overrides = dto.overrides ? { ...dto.overrides } : undefined;
    return (await runner.runDraftTask({
      resolved,
      tenantId: entity.tenantId,
      input,
      ...(dto.mediaId ? { mediaId: dto.mediaId } : {}),
      ...(overrides && Object.keys(overrides).length > 0 ? { overrides } : {}),
    })) as NonNullable<AgentTestAckResponse['result']>;
  }

  /** §3.8 — read the finished run back SERVER-SIDE and record what it consumed (`trigger: AGENT_TEST`). */
  async finalizeDraftTest(id: string, dto: FinalizeAgentTestRequest): Promise<AgentTestResultResponse> {
    // The agent is re-checked even though the result comes from TEXT: `taskId` alone would let
    // any caller holding `manage:Agent` read back a generation started by another tenant.
    const entity = await this.loadOwned(id);
    if (!this.draftTest) {
      throw new BadRequestException('An agent test cannot be finalised: the test transport is not wired in this composition.');
    }
    return this.draftTest.finalize(entity.tenantId, dto.taskId);
  }

  /**
   * The §3.3 render scope for a draft test, in the SAME order the runtime builds it:
   * `context.*` (aliased as `trigger.*` so one prompt is portable between the two call shapes),
   * `input.*`, then the bare-name namespace — the agent's own `instruction.variables` bindings
   * resolved FIRST, then overlaid by the caller's `variables` (the caller wins, exactly as
   * `overrides.promptVariables` wins at a `core.agent` node).
   *
   * A `{ path }` binding is resolved through `renderTemplate` itself rather than a private
   * traversal: one grammar, one resolution, one set of edge cases (own properties only, `null`
   * is missing, non-strings canonically serialised).
   */
  private testScope(
    entity: AgentEntity,
    dto: TestAgentRequest,
    contextSchema: AgentCompiledContextSchema | null,
    resolvedPrompt: ResolvedPrompt,
  ): Record<string, unknown> {
    const context = dto.context ?? {};
    this.assertContextConforms(context, contextSchema);
    // The SHARED builder, not a bench-local copy: the whole value of a draft test is that what
    // renders here is what will render on the invocation route, the realtime lane and the durable
    // lane. When the bench had its own scope it was the only site that resolved `{ path }`
    // bindings, so it rendered a value the three runtimes did not.
    return buildPromptScope({
      // J3-5 — the object `{{context.*}}` resolves against, which under the single-kind rule is
      // the kind itself rather than the envelope wrapping it.
      trigger: this.contextRenderScope(context, contextSchema),
      input: dto.input ?? {},
      variables: { ...asRecord(asRecord(entity.instruction)?.variables), ...(dto.variables ?? {}) },
      templateRef: `agent:${entity.slug}`,
      // TASK-1036 OD-10 — the SAME frozen declarations the invocation route reads, so the bench
      // renders an absent OPTIONAL variable empty exactly as production does.
      variableDeclarations: resolvedPromptVariableDeclarations(resolvedPrompt),
    });
  }

  /**
   * TASK-890 §3.4 — the frozen payload schema is ENFORCING, not advisory.
   *
   * An agent that pins a context schema declares what it needs to do its job; a call that omits
   * a REQUIRED kind is not a degraded call, it is a call that cannot be answered correctly, and
   * the honest failure is a refusal that NAMES the kind (TASK-859 invariant 3, fail closed).
   * Relaxing this to advisory is deliberately a one-line change: drop the throw.
   */
  private assertContextConforms(context: Record<string, unknown>, contextSchema: AgentCompiledContextSchema | null): void {
    if (!contextSchema) return;
    // J3-5 — the SAME rule the invocation route applies (`AgentInvocationService.contextProblems`).
    // The bench is only worth anything if what it accepts is what production accepts.
    const soleKind = soleContextKindSchema(contextSchema.payloadSchema);
    const problems =
      soleKind === null
        ? jsonSchemaValueProblems(contextSchema.payloadSchema, context, 'context')
        : jsonSchemaValueProblems(soleKind, this.contextRenderScope(context, contextSchema), 'context');
    if (problems.length === 0) return;
    throw new BadRequestException({
      message: `The supplied context does not satisfy the schema this agent binds (version ${contextSchema.versionNumber}).`,
      code: 'CONTEXT_SCHEMA_VIOLATION',
      findings: problems,
    });
  }

  /** One render, with an unresolved variable turned into a 400 that NAMES the path. */
  private render(content: string, scope: Record<string, unknown>, templateRef: string): string {
    return this.renderMapped(() => renderTemplate(content, scope, { templateRef }));
  }

  /** The grammar's named failures, as the 400s a bench caller can act on. */
  private renderMapped<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      // TASK-947 (OD-6) — every fragment's condition was false or failed. Publish enforces an
      // unconditional base, so a draft reaching this has already been refused by
      // `PROMPT_COMPOSITION_NO_BASE`; this is the defensive half, and it still names the keys so
      // the answer is "none of these ran" rather than a silent empty prompt.
      if (error instanceof PromptCompositionEmptyError) {
        throw new BadRequestException({
          message: 'No prompt fragment was selected for this test: every fragment’s condition was false or could not be evaluated.',
          code: 'PROMPT_COMPOSITION_EMPTY',
          excluded: error.excluded.map((exclusion) => ({ key: exclusion.key, reason: exclusion.reason })),
        });
      }
      if (error instanceof PromptVariableUnresolvedError) {
        throw new BadRequestException({ message: error.message, code: 'PROMPT_VARIABLE_UNRESOLVED', path: error.path });
      }
      if (error instanceof PromptTemplateSyntaxError) {
        throw new BadRequestException({ message: error.message, code: 'PROMPT_TEMPLATE_SYNTAX' });
      }
      throw error;
    }
  }

  /**
   * What the run would go to, and who pays. `override` is the caller's explicit `{provider,
   * model}` pair (verbatim, as the prompt bench accepts one); `row` is the agent's own bound
   * model, sent as the wire provider apps/text registers and the provider-native `wireModelId`.
   *
   * Funding is DERIVED exactly as production derives it: the SYSTEM tier paying makes it
   * `platform`, the tenant's own row makes it `tenant`. Nothing here stamps a `test` tier — a
   * bench run is ordinary spend on an ordinary credential.
   */
  private async testTarget(entity: AgentEntity, model: AiModelEntity, dto: TestAgentRequest): Promise<AgentTestAckResponse['resolved']> {
    const provider = dto.provider ?? textWireProvider(model.provider ?? '');
    // TASK-890 F9 — the ROUTED id, not the locator `sourceUri` (§3.1). The slug stays the last
    // resort for a `built-in` row that declares neither, which only a dry run ever reaches.
    const wireModel = dto.model ?? model.wireModelId ?? model.slug;
    const source: 'row' | 'override' = dto.provider ? 'override' : 'row';

    let fundingTier: 'platform' | 'tenant' = entity.tenantId === SYSTEM_TENANT_ID ? 'platform' : 'tenant';
    const connectionProvider = model.provider ?? null;
    const service = MODEL_TASK_TYPE_SERVICE[model.taskType as ModelTaskType] ?? AGENT_TASK_SERVICE[entity.task];
    if (this.providerConnections && connectionProvider && service) {
      const connection = await this.providerConnections.resolveConnection(service, connectionProvider, entity.tenantId).catch(() => null);
      if (connection) fundingTier = connection.source === 'system' ? 'platform' : 'tenant';
    }
    return { provider, model: wireModel, fundingTier, source };
  }

  // ============================================================
  // Portability — clone, export, import, sync (TASK-884)
  // ============================================================
  //
  // Owner decisions #2 and #4 in one place, because they are one mechanism seen from four
  // angles: take an agent version that already exists somewhere and land a DRAFT of it
  // somewhere else, copying VALUES and re-resolving or REFUSING every reference.
  //
  // | Verb | Source | Target | Crosses a tenant boundary? |
  // |---|---|---|---|
  // | `clone` | a SYSTEM template, or any agent visible to the tenant | the caller's tenant (a SUPER_ADMIN may name another) | only for that super-admin case |
  // | `exportBySlug` | the same | a JSON file | yes, potentially — so the bundle carries no id, no tenant and no credential |
  // | `importBundle` | a JSON file | the caller's tenant | yes — every reference is re-resolved against what the CALLER can see |
  // | `syncToTenants` | the caller's OWN agent | other tenants the caller manages | yes |
  //
  // Two rules govern the boundary crossings, and both are the `AgentPromotion` posture:
  //
  //  1. A MODEL travels by SLUG and is re-resolved in the target (its own row first, SYSTEM's
  //     otherwise). Unresolvable ⇒ a 409 that NAMES the slug.
  //  2. A TENANT-OWNED prompt template or MCP server does NOT travel. Its id is unreadable in
  //     the target, and copying the row is a second deep-copy pipeline with its own governance
  //     (that is what promotion is for). Refusing, with the binding named, is the honest
  //     answer — and it is what stops a synced agent quietly losing its instruction.
  //
  // An `evalGate` never crosses: `goldenSetId` names a corpus of Vault-Transit-encrypted
  // `GoldenCase` PHI. It survives a SAME-TENANT clone, where it is still valid.
  //
  // Everything lands as a DRAFT, never `isActive`. A copy must not silently become the agent
  // that serves another tenant's live consultations.

  async clone(slug: string, dto: CloneAgentRequest): Promise<AgentResponse> {
    const callerTenantId = this.requireTenant();
    const targetTenantId = dto.tenantId ?? callerTenantId;
    if (targetTenantId !== callerTenantId && !isSuperAdmin(this.requestUser)) {
      // A PRIVILEGE 403, not the 404-over-403 posture: the caller named a tenant explicitly and
      // is being told the naming itself is above their level, which leaks nothing about whether
      // that tenant exists.
      throw new ForbiddenException('Cloning into another tenant is a platform-administrator action.');
    }
    this.assertTagGrammar(dto.tags);

    const source = await this.resolveVisibleSource(slug, dto.sourceVersionNumber);
    if (targetTenantId === source.tenantId && dto.newSlug === source.slug) {
      throw new BadRequestException(
        'A clone starts a NEW lineage; keeping the slug would be a new VERSION of the same one — use POST /admin/agents/{id}/versions for that.',
      );
    }

    const { saved, fallbacks, warnings } = await this.copyInto(source, targetTenantId, {
      slug: dto.newSlug,
      name: dto.name ?? `${source.name} (copy)`,
      description: dto.description ?? source.description ?? null,
      tags: dto.tags,
    });

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      createdAt: saved.createdAt,
      data: {
        action: 'clone',
        slug: saved.slug,
        versionNumber: saved.versionNumber,
        // Both tenants travel in the payload: the event's own `tenantId` is CLS-sourced and
        // names the CALLER's, which is not the tenant the row landed in for a super-admin clone.
        sourceTenantId: source.tenantId,
        targetTenantId,
        sourceAgentId: source.id,
        sourceSlug: source.slug,
        sourceVersionNumber: source.versionNumber,
        warnings,
      },
    });
    return this.respondCopy(saved, fallbacks);
  }

  /**
   * TASK-890 §3.4 (OD-H / OD-M) — the REFERENCE-SET copy: land the SYSTEM agent `slug` in
   * `targetTenantId` as that tenant's OWN published agent.
   *
   * This is `clone` seen from provisioning rather than from a console: no caller ability is
   * consulted (the route above it is `@CanManage('Tenant')`, and `TenantService.create` has no
   * caller ability in a customer tenant at all), the target is named explicitly, and the copy
   * is PUBLISHED — a DRAFT reference set would leave every tenant's assignment pointing at a
   * slug that `findPublishedActiveBySlug` cannot serve, which after the flip is exactly the
   * fail-closed hole provisioning exists to prevent.
   *
   * MISSING-ONLY by lineage: a tenant that already carries the slug — cloned earlier, or
   * authored itself — keeps precisely what it has. Re-copying a pristine clone is the
   * `refresh-locked` mode of the re-sync, an explicit act, never a side effect of provisioning.
   *
   * `promptTemplateId` is the one reference REWRITTEN rather than copied: the caller resolves
   * the tenant's own clone of the bound SYSTEM template and passes it, because after step v the
   * SYSTEM row is not readable from inside the tenant and a copied id would dangle.
   */
  async cloneFromSystem(slug: string, targetTenantId: string): Promise<{ agentId: string; created: boolean; warnings: string[] }> {
    const source = await this.agentRepository.findSystemReferenceBySlug(slug, this.databaseService.baseClient);
    if (!source) {
      throw new NotFoundException(`No PUBLISHED SYSTEM agent '${slug}' to clone from.`);
    }

    return runInTenantContext(this.clsService, targetTenantId, async () => {
      const existing = await this.agentRepository.findAllVersionsBySlug(targetTenantId, slug);
      if (existing.length > 0) {
        const live = existing.find((row) => row.isActive && row.status === WorkflowDefinitionStatus.PUBLISHED);
        if (live) return { agentId: live.id, created: false, warnings: [] };

        // The lineage exists but NOTHING in it serves. That is a provisioning RESIDUE, not a
        // tenant decision: a copy that never reached PUBLISHED leaves the tenant's assignment
        // pointing at a slug `findPublishedActiveBySlug` cannot answer, which after step v is
        // `AGENT_NOT_ASSIGNED` on every call for that task. Re-align a PRISTINE copy — version 1,
        // descended from the SYSTEM source, never re-versioned by the tenant — with its source.
        //
        // Deliberately narrow. A tenant that has authored its own version, or deactivated a
        // later one, has expressed something; only an untouched v1 residue is repaired here.
        const pristine = existing.find(
          (row) => row.versionNumber === 1 && row.sourceTenantId === SYSTEM_TENANT_ID && row.sourceAgentId === source.id,
        );
        if (!pristine) {
          return { agentId: existing[0].id, created: false, warnings: [] };
        }
        pristine.status = source.status;
        pristine.isActive = source.isActive;
        pristine.compiledConfig = source.compiledConfig;
        pristine.compiledConfigChecksum = source.compiledConfigChecksum;
        pristine.validationReport = source.validationReport;
        pristine.validatedAt = source.validatedAt ?? null;
        pristine.publishedAt = pristine.publishedAt ?? new Date();
        pristine.updatedBy = this.requestUserId ?? undefined;
        const repaired = await this.agentRepository.update(pristine.id, pristine);
        return {
          agentId: repaired.id,
          created: false,
          warnings: [`the pristine copy of '${slug}' was not serving (status ${existing[0].status}); it was re-aligned with the platform source`],
        };
      }

      const instruction = await this.referenceInstruction(source, targetTenantId);
      const { saved, warnings } = await this.copyInto(source, targetTenantId, {
        slug: source.slug,
        name: source.name,
        description: source.description ?? null,
        // DROPPED, matching `seed/26-tenant-reference-set.ts` `copyAgents` (TASK-890 J7-2):
        // the platform's tags assert something about the PLATFORM's row, not a tenant's copy.
        // An agent tag is `key:value`, and the platform's values (`platform-default`, the tier
        // markers `modelAllowedForTier` reads) become false claims once they sit on a tenant row
        // the platform does not own. This used to carry `source.tags ?? []` while the seed wrote
        // `[]`, so a synced tenant and a seeded tenant ended up with different rows from the same
        // source. Prompts are the OTHER way round — their tags are content, and they travel.
        tags: [],
        ...(instruction !== undefined ? { instruction } : {}),
      });

      // The copy lands ALREADY PUBLISHED, carrying the SOURCE's compiled artifact — it does not
      // re-run `publish()`.
      //
      // Re-publishing looked more correct and is not. The publish gate asks "is this agent
      // runnable HERE?", and measured on the test stack it answers NO for the ASR and TTS
      // platform agents — `MODEL_UNAVAILABLE`, because their weights are not staged in that
      // environment. That is a fact about the ENVIRONMENT, not about the tenant, and the SYSTEM
      // agent it is a copy of is published regardless; refusing the copy would leave every
      // tenant without an ASR or TTS assignment (the gate below refuses to name a slug that does
      // not resolve) and therefore `AGENT_NOT_ASSIGNED` on its first transcription — a
      // fail-closed hole opened by the very step that exists to prevent one.
      //
      // Copying the artifact is sound for the same reason the seed phase copies it: a compiled
      // config is a FROZEN snapshot (invariant 4), its models are SYSTEM `AiModel` rows that
      // stay shared-read (OD-O), and its resolved prompt carries CONTENT rather than a
      // reference. So the copy is servable wherever the original was, and an unrunnable model
      // still fails at inference with its own named error — exactly as it does today for the
      // SYSTEM row this replaces.
      saved.status = source.status;
      saved.isActive = source.isActive;
      saved.compiledConfig = source.compiledConfig;
      saved.compiledConfigChecksum = source.compiledConfigChecksum;
      saved.validationReport = source.validationReport;
      saved.validatedAt = source.validatedAt ?? null;
      saved.publishedAt = new Date();
      saved.updatedBy = this.requestUserId ?? undefined;
      const published = await this.agentRepository.update(saved.id, saved);

      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: saved.id,
        createdAt: saved.createdAt,
        data: {
          action: 'reference-set-clone',
          slug: saved.slug,
          versionNumber: saved.versionNumber,
          status: published.status,
          sourceTenantId: source.tenantId,
          sourceAgentId: source.id,
          targetTenantId,
          warnings,
        },
      });
      return { agentId: saved.id, created: true, warnings };
    });
  }

  /**
   * The instruction a reference copy stores: the source's, with the prompt binding RE-POINTED at
   * the target tenant's own clone of that SYSTEM template (matched on `sourceTemplateId`).
   *
   * `undefined` ⇒ nothing to rewrite, so `writeCopy` copies the source's instruction verbatim:
   * the agent binds no template at all, or the tenant has no clone of the one it binds — in
   * which case the copy carries the SYSTEM id and `publish()` says so in its findings rather
   * than this method silently unbinding an instruction.
   */
  private async referenceInstruction(source: AgentEntity, targetTenantId: string): Promise<Record<string, unknown> | undefined> {
    const declared = asRecord(source.instruction);
    const refs = boundTemplateRefs(declared);
    if (refs.length === 0 || !this.promptTemplateRepository) return undefined;

    // Resolved FIRST, because `mapBoundTemplateRefs` is a pure rewrite and every read has to be
    // done before it runs. Keyed by source template id, so a composite that binds one template
    // from two fragments looks the clone up once.
    const clones = new Map<string, { id: string; approvedVersionNumber: number | null }>();
    for (const ref of refs) {
      if (clones.has(ref.templateId)) continue;
      const clone = await this.promptTemplateRepository.findByTenantAndSourceTemplateId(targetTenantId, ref.templateId);
      if (clone) clones.set(ref.templateId, { id: clone.id, approvedVersionNumber: clone.approvedVersionNumber ?? null });
    }
    if (clones.size === 0) return undefined;

    return (
      mapBoundTemplateRefs(declared, (ref: BoundTemplateRef) => {
        const clone = clones.get(ref.templateId);
        // No clone for THIS binding ⇒ it keeps the SYSTEM id, and `publish()` says so in its
        // findings rather than this method silently unbinding a fragment.
        if (!clone) return null;
        // The clone's version lineage restarts at 1, so the SOURCE's pin numbers a version that
        // does not exist in the target. Carrying it would pin the agent to a missing snapshot.
        //
        // TASK-1001 (OD-8) — only a pin that EXISTS is translated. An UNPINNED binding means
        // "whatever version is approved when I am published" and stays that way (`undefined`
        // leaves the fragment without a pin). Pinning it at the clone's v1 froze the tenant's
        // output-language policy fragment across every republish, so an admin's approved edit to
        // the one policy row never reached a note. Twin: `repointInstructionTemplates` in
        // `seed/26-tenant-reference-set.ts`, so a seeded and an API-created tenant agree.
        return { templateId: clone.id, versionNumber: ref.versionNumber === null ? undefined : clone.approvedVersionNumber };
      }) ?? undefined
    );
  }

  async exportBySlug(slug: string, versionNumber?: number): Promise<AgentBundleResponse> {
    const source = await this.resolveVisibleSource(slug, versionNumber);
    const model = await this.aiModelRepository.findByIdOrNull(source.modelId).catch(() => null);
    if (!model) {
      throw new ConflictException({
        message: `Agent '${source.slug}' binds a model row that is no longer readable, so it cannot be exported by slug.`,
        code: 'MODEL_NOT_RESOLVABLE',
      });
    }

    const fallbackRows = await this.fallbackRepository.findByAgentId(source.id);
    const fallbackModelSlugs: string[] = [];
    for (const row of [...fallbackRows].sort((a, b) => a.priority - b.priority)) {
      const fallbackModel = await this.aiModelRepository.findByIdOrNull(row.modelId).catch(() => null);
      if (fallbackModel) fallbackModelSlugs.push(fallbackModel.slug);
    }

    const boundTemplates = new Map(
      [...(await this.loadBoundTemplates(source))].map(([id, template]) => [
        id,
        { id: template.id, name: template.name ?? id, isSystemOwned: template.tenantId === SYSTEM_TENANT_ID },
      ]),
    );
    const payload = buildAgentBundlePayload({
      slug: source.slug,
      name: source.name,
      description: source.description ?? null,
      task: String(source.task),
      modelSlug: model.slug,
      fallbackModelSlugs,
      instruction: source.instruction,
      parameters: source.parameters,
      inputSchema: source.inputSchema,
      outputSchema: source.outputSchema,
      tools: source.tools,
      tags: source.tags ?? [],
      boundTemplates,
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: source.id,
      data: { action: 'export', slug: source.slug, versionNumber: source.versionNumber },
    });

    // `tenantKind` is derived from the SYSTEM tenant alone. The Global tenant
    // (`50000000-…`) is a CUSTOMER tenant, not a tier (rule 00), and naming its id in a runtime
    // path is precisely the smell that rule exists to catch — so the server never derives
    // `'global'`; the enum value exists for a client that already knows it is the playground.
    const bundle = buildPortableBundle(
      'agent',
      { tenantKind: source.tenantId === SYSTEM_TENANT_ID ? 'system' : 'tenant', slug: source.slug, version: source.versionNumber },
      payload,
    );
    return bundle as unknown as AgentBundleResponse;
  }

  async importBundle(dto: ImportAgentRequest): Promise<AgentResponse> {
    const tenantId = this.requireTenant();

    const envelopeProblems = portableBundleProblems(dto.bundle, { kind: 'agent' });
    if (envelopeProblems.length > 0) {
      throw new BadRequestException({ message: 'This is not a valid agent bundle.', code: 'BUNDLE_INVALID', findings: envelopeProblems });
    }
    const envelope = dto.bundle as unknown as { source: { slug: string; version: number }; payload: unknown };
    const payloadProblems = agentBundlePayloadProblems(envelope.payload);
    if (payloadProblems.length > 0) {
      throw new BadRequestException({ message: 'The agent bundle payload is not valid.', code: 'BUNDLE_PAYLOAD_INVALID', findings: payloadProblems });
    }
    const payload = envelope.payload as AgentBundlePayload;

    // ---- resolve every reference against what THIS tenant can see -------
    const modelId = await this.resolveModelIdBySlugVisible(payload.modelSlug, tenantId);
    const unresolvable: string[] = modelId === null ? [payload.modelSlug] : [];
    const fallbackModelIds: string[] = [];
    for (const slug of payload.fallbackModelSlugs ?? []) {
      const resolved = await this.resolveModelIdBySlugVisible(slug, tenantId);
      if (resolved === null) unresolvable.push(slug);
      else fallbackModelIds.push(resolved);
    }
    if (unresolvable.length > 0) {
      throw new ConflictException({
        message: `This bundle names model(s) this tenant cannot see: ${[...new Set(unresolvable)].join(', ')}. Register them (or ask a platform administrator to) before importing.`,
        code: 'MODEL_NOT_RESOLVABLE',
      });
    }

    const warnings = [...(payload.notes ?? [])];
    // TASK-1036 W3 — a re-resolved template drops the source's pin; stamp this tenant's approved one.
    const instruction = (await this.stampPromptPins(await this.instructionForBundleImport(payload, tenantId))) as Record<string, unknown> | null;
    await this.assertToolsVisible(payload.tools ?? null, tenantId);

    const slug = dto.slug ?? payload.slug;
    this.assertTagGrammar(payload.tags);
    // TASK-1036 W2 — a bundle is a tenant WRITE like any other: it may not carry platform-managed values.
    this.guardPlatformManagedParameters(payload.task as AgentTask, payload.parameters ?? undefined, undefined);

    const view = this.viewOf(payload.task as AgentTask, { ...payload, instruction });
    const model = await this.loadModelOrThrow(modelId as string, tenantId);
    const fallbackModels = await this.loadFallbackModelsOrThrow(fallbackModelIds, tenantId);
    this.throwIfBlocking(this.structuralFindings(view, model, fallbackModels), 'The imported agent configuration is not valid.');

    const saved = await this.databaseService.baseClient.$transaction(async (tx) => {
      const maxVersionNumber = await this.agentRepository.findMaxVersionNumber(tenantId, slug, tx);
      const entity = AgentFactory.CreateAgent({
        tenantId,
        slug,
        name: dto.name ?? payload.name,
        description: payload.description ?? null,
        task: payload.task as AgentTask,
        versionNumber: maxVersionNumber + 1,
        modelId: modelId as string,
        instruction: (instruction ?? null) as JsonValue | null,
        parameters: (stripRetiredAgentGuardrailOptOut(payload.parameters) ?? null) as JsonValue | null,
        inputSchema: (payload.inputSchema ?? null) as JsonValue | null,
        outputSchema: (payload.outputSchema ?? null) as JsonValue | null,
        tools: (payload.tools ?? null) as JsonValue | null,
        tags: payload.tags ?? [],
        // A bundle carries no ROW id and no tenant id, so an import can only record the
        // LINEAGE half of the provenance pair. That is the honest record: it says which
        // lineage and version this came from, and does not invent a row it never saw.
        sourceSlug: envelope.source.slug,
        sourceVersionNumber: envelope.source.version,
        createdBy: this.requestUserId ?? undefined,
      });
      entity.validate();
      const created = await this.agentRepository.create(entity, tx);
      await this.writeFallbacks(created, fallbackModels, tx);
      return created;
    });

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      createdAt: saved.createdAt,
      data: { action: 'import', slug: saved.slug, versionNumber: saved.versionNumber, sourceSlug: envelope.source.slug, warnings },
    });
    return this.respond(saved);
  }

  async syncToTenants(slug: string, dto: SyncAgentRequest): Promise<AgentSyncResponse> {
    const tenantId = this.requireTenant();
    const userId = this.requestUserId;
    if (!userId) throw new ForbiddenException('Syncing an agent requires an authenticated user.');
    const confirmation = this.confirmations?.assert('agent.sync', { value: dto.reason });

    // TASK-889 — every step of a sync NAMES the tenant it acts on (`runInTenantContext`), so the
    // tenant-scope extension filters it as it would an ordinary single-tenant request. Here that
    // is the source: the agent version, and — hoisted out of the per-target copy on purpose —
    // its fallback chain. `AgentModelFallback` is a plain tenant-scoped model, so a read of it
    // inside a TARGET's step would answer for the target and the chain would silently vanish.
    const { source, sourceFallbacks } = await runInTenantContext(this.clsService, tenantId, async () => {
      const resolved = await this.resolveOwnSource(slug, dto.sourceVersionNumber);
      return { source: resolved, sourceFallbacks: await this.fallbackRepository.findByAgentId(resolved.id) };
    });
    const targets = [...new Set(dto.targetTenantIds)];
    if (targets.includes(tenantId)) {
      throw new BadRequestException('A sync pushes an agent into OTHER tenants; the source tenant is already where it lives.');
    }

    // THE authorization control, and it runs before any target is read or written — so the
    // 404 below is only ever observable by someone already entitled to observe it.
    for (const target of targets) await this.assertManagesAgentsIn(userId, target);

    // Reference gates that do not depend on the target, checked ONCE and before the write.
    await this.assertPortableAcrossTenants(source);

    const results = await this.databaseService.baseClient.$transaction(
      async (tx) => {
        const out: Array<{ tenantId: string; agentId: string; slug: string; versionNumber: number; warnings: string[] }> = [];
        for (const target of targets) {
          // Each target's copy runs AS that target — never under the caller's own working tenant,
          // and never under a tenant `assertManagesAgentsIn` has not just cleared.
          const { saved, warnings } = await runInTenantContext(this.clsService, target, () =>
            this.writeCopy(source, target, { slug: source.slug, name: source.name, description: source.description ?? null }, tx, sourceFallbacks),
          );
          out.push({ tenantId: target, agentId: saved.id, slug: saved.slug, versionNumber: saved.versionNumber, warnings });
        }
        return out;
      },
      // ONE transaction for every target: "half the tenants got the new agent" is a state no
      // operator can reason about, and the alternative — per-target commits — makes a
      // mid-sequence 409 permanent for the tenants already written.
      { timeout: 30_000 },
    );

    for (const result of results) {
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: result.agentId,
        data: {
          action: 'sync',
          sourceTenantId: tenantId,
          targetTenantId: result.tenantId,
          sourceAgentId: source.id,
          slug: result.slug,
          versionNumber: result.versionNumber,
          reason: dto.reason ?? null,
          ...(confirmation ? { confirmation } : {}),
        },
      });
    }

    return { sourceSlug: source.slug, sourceVersionNumber: source.versionNumber, targets: results };
  }

  /**
   * TASK-1036 W3 — binding a library prompt STAMPS its current approved version.
   *
   * The publish gate refuses an unpinned binding (`PROMPT_VERSION_UNPINNED`), and authors should
   * never meet that in the normal flow, so the bind itself writes the pin: top-level
   * `promptVersionNumber` for the single-template form, and per fragment for a composite. A pin
   * the author chose is kept (they may change it; re-binding without one re-stamps, so it can
   * never be CLEARED). A template that is invisible or not APPROVED is left unpinned: nothing is
   * auto-approved (D-7), and publish then names the real reason (`TEMPLATE_NOT_APPROVED`).
   *
   * Returns the input untouched when there is nothing to stamp, otherwise a shallow copy — the
   * caller's DTO is never mutated.
   */
  private async stampPromptPins<T>(instruction: T, options: { numberedOnly?: boolean } = {}): Promise<T> {
    const record = asRecord(instruction);
    if (!record) return instruction;
    const pinFor = (binding: Record<string, unknown>) =>
      options.numberedOnly && binding.promptVersionNumber === undefined ? Promise.resolve(null) : this.pinFor(binding);
    if (Array.isArray(record.fragments)) {
      let changed = false;
      const fragments: unknown[] = [];
      for (const fragment of record.fragments) {
        const entry = asRecord(fragment);
        const version = entry ? await pinFor(entry) : null;
        if (entry && version !== null) {
          fragments.push(withStampedPin(entry, version));
          changed = true;
        } else {
          fragments.push(fragment);
        }
      }
      return (changed ? { ...record, fragments } : instruction) as T;
    }
    const version = await pinFor(record);
    return (version === null ? instruction : withStampedPin(record, version)) as T;
  }

  /** The approved version to stamp on one binding, or `null` when it needs none (or none can be honestly chosen). */
  private async pinFor(binding: Record<string, unknown>): Promise<number | null> {
    const templateId = binding.promptTemplateId;
    if (typeof templateId !== 'string' || templateId.length === 0) return null;
    // TASK-1182 P-8 — a binding with no number is stamped whatever its mode; one that has a number is
    // re-stamped only when it FOLLOWS the approved version. A pinned number (OD-6: a number with no
    // mode is pinned) is the author's choice and is kept.
    if (binding.promptVersionNumber !== undefined && effectivePromptVersionPolicy(binding) !== 'latest-approved') return null;
    if (!this.promptTemplateRepository) return null;
    // swallow-ok: stamping is a convenience; an unreadable template is left unpinned and the publish gate re-reads it and refuses with the real reason.
    const template = await this.promptTemplateRepository.findById(templateId).catch(() => null);
    if (!template || template.status !== 'APPROVED') return null;
    const version = template.approvedVersionNumber ?? template.currentVersionNumber ?? null;
    return typeof version === 'number' && Number.isInteger(version) && version >= 1 ? version : null;
  }

  /**
   * TASK-991 (OD-3) generalised by TASK-1036 W2 / OD-11 — the PLATFORM-MANAGED parameter lock.
   *
   * WHICH paths: the contract's `platformManagedPaths(task)` — every parameter leaf outside the
   * tenant-editable set (temperature, max tokens and the §8.6 task switches), plus TASK-991's
   * `readOnly` speaker-embedding slug. See `platform-managed-parameters.ts`.
   *
   * REFUSED, never ignored. Dropping the value on the floor and saving the rest is how an admin
   * concludes the field is broken and files a bug against the wrong thing; a 403 naming the path
   * says who owns it.
   *
   * WHO is exempt: a SUPER_ADMIN, in ANY tenant (OD-11 replaced TASK-991's SYSTEM-only exemption).
   * Their write is taken exactly as written — removing a value is theirs to do.
   *
   * EXISTING VALUES are left untouched: a path the tenant OMITS keeps its stored value
   * (`carryForwardPlatformManagedParameters`), a path sent back unchanged passes, and only an
   * actual change — a new value, or an explicit `null` over a stored one — is refused. `current`
   * is `undefined` on create and import, so there any platform-managed value at all is a change.
   *
   * Returns the parameters to persist (the carried-forward copy for a tenant, `next` otherwise).
   */
  private guardPlatformManagedParameters(task: AgentTask, next: unknown, current: unknown): unknown {
    if (next === undefined) return undefined;
    if (isSuperAdmin(this.requestUser)) return next;
    const merged = carryForwardPlatformManagedParameters(task, next, current);
    const paths = platformManagedParameterChanges(task, merged, current);
    if (paths.length === 0) return merged;
    throw new ForbiddenException({
      message:
        `These agent parameters are managed by the platform: ${paths.join(', ')}. ` +
        'They come from the model defaults a platform administrator maintains; send the stored value back unchanged, or omit it.',
      code: 'AGENT_PARAMETER_PLATFORM_MANAGED',
      paths,
    });
  }

  // ------------------------------------------------------------
  // Portability internals
  // ------------------------------------------------------------

  /** The `key:value` grammar owner decision #6 rests on; a bare key is refused, never trimmed away. */
  private assertTagGrammar(tags?: readonly string[]): void {
    if (tags === undefined) return;
    const problems = agentTagProblems(tags);
    if (problems.length > 0) {
      throw new BadRequestException({ message: 'Agent tags must be `key:value` pairs.', code: 'TAG_GRAMMAR', findings: problems });
    }
  }

  /**
   * The version a clone/export starts from: the caller's OWN lineage (any status — a draft is
   * clonable) or a SYSTEM template (PUBLISHED only, since a SYSTEM draft is unreleased platform
   * work — the same line `newVersion` draws). Anything else is 404, cross-tenant included.
   */
  private async resolveVisibleSource(slug: string, versionNumber?: number): Promise<AgentEntity> {
    const tenantId = this.requireTenant();
    const own = await this.agentRepository.findAllVersionsBySlug(tenantId, slug);
    if (own.length > 0) {
      return this.pickVersion(own, slug, versionNumber);
    }
    // TASK-890 L13 — the PLATFORM-LIBRARY branch, now an explicit reference read on the
    // unscoped client rather than the shared-read widening `findPublishedActiveBySlug` used to
    // provide. Same set as before (SYSTEM, PUBLISHED + ACTIVE), said out loud; a foreign
    // tenant's slug still resolves to nothing and leaves as one 404.
    const shared = await this.agentRepository.findSystemReferenceBySlug(slug, this.databaseService.baseClient);
    if (!shared) throw new NotFoundException('Agent not found');
    if (versionNumber !== undefined && shared.versionNumber !== versionNumber) {
      throw new NotFoundException(`Agent '${slug}' has no version ${versionNumber}`);
    }
    return shared;
  }

  /** A sync pushes the caller's OWN agent; a SYSTEM template is already visible everywhere. */
  private async resolveOwnSource(slug: string, versionNumber?: number): Promise<AgentEntity> {
    const tenantId = this.requireTenant();
    const own = await this.agentRepository.findAllVersionsBySlug(tenantId, slug);
    if (own.length === 0) throw new NotFoundException('Agent not found');
    return this.pickVersion(own, slug, versionNumber);
  }

  /** An explicit version, else the ACTIVE PUBLISHED row, else the newest — never a silent guess between them. */
  private pickVersion(versions: AgentEntity[], slug: string, versionNumber?: number): AgentEntity {
    if (versionNumber !== undefined) {
      const match = versions.find((row) => row.versionNumber === versionNumber);
      if (!match) throw new NotFoundException(`Agent '${slug}' has no version ${versionNumber}`);
      return match;
    }
    return versions.find((row) => row.isActive && row.status === WorkflowDefinitionStatus.PUBLISHED) ?? versions[0];
  }

  /**
   * EVERY template the instruction binds, by row id — one entry for the single-template form,
   * one per template fragment for a composite (TASK-947 OD-10).
   *
   * The traversal is `boundTemplateRefs`, never a local read of `instruction.promptTemplateId`:
   * the three callers (export, the portability gate, promotion) each used to see exactly one
   * binding, and a composite would have left all but the first invisible to all three.
   */
  private async loadBoundTemplates(entity: AgentEntity): Promise<Map<string, PromptTemplateEntity>> {
    const loaded = new Map<string, PromptTemplateEntity>();
    if (!this.promptTemplateRepository) return loaded;
    for (const ref of boundTemplateRefs(asRecord(entity.instruction))) {
      if (loaded.has(ref.templateId)) continue;
      const template = await this.loadTemplateVisible(ref.templateId);
      if (template) loaded.set(ref.templateId, template);
    }
    return loaded;
  }

  private async loadTemplateVisible(templateId: string): Promise<PromptTemplateEntity | null> {
    if (!this.promptTemplateRepository) return null;
    const own = await this.promptTemplateRepository.findById(templateId).catch(() => null);
    if (own) return own;
    // TASK-890 L13 — `PromptTemplate` leaves `SYSTEM_SHARED_READ_MODELS` (§1.5), so the scoped
    // read above no longer answers for a SYSTEM row. The reference library is still readable,
    // explicitly, on the unscoped client — and this is exactly the caller that needs it: the
    // portability check has to be able to SEE that a bound template is platform-owned before it
    // decides the agent is not portable. Without this, every SYSTEM template would read as
    // "missing" and every clone of a platform agent would refuse.
    return this.promptTemplateRepository.findSystemReferenceById(templateId, this.databaseService.baseClient).catch(() => null);
  }

  /** A model slug the CALLER's tenant can bind: its own row shadows SYSTEM's. `null` ⇒ the caller must be told which slug failed. */
  private async resolveModelIdBySlugVisible(slug: string, tenantId: string): Promise<string | null> {
    const own = await this.aiModelRepository.findBySlug(tenantId, slug).catch(() => null);
    if (own) return own.id;
    if (tenantId === SYSTEM_TENANT_ID) return null;
    const platform = await this.aiModelRepository.findBySlug(SYSTEM_TENANT_ID, slug).catch(() => null);
    return platform?.id ?? null;
  }

  /**
   * The instruction an imported bundle stores: EVERY ref resolved back to an id, or a 409 naming
   * the first one this tenant cannot supply (TASK-947 — a composite carries one per fragment).
   *
   * Resolution is per SITE and the map is keyed by site path, so two fragments binding the same
   * template name are two independent resolutions and a fragment the importer could not resolve
   * can never inherit a neighbour's id.
   */
  private async instructionForBundleImport(payload: AgentBundlePayload, tenantId: string): Promise<Record<string, unknown> | null> {
    const resolutions = new Map<string, AgentBundleTemplateResolution>();

    for (const site of readPromptTemplateRefs(payload.instruction)) {
      if (site.ref.kind === 'system' && site.ref.id) {
        const system = await this.promptTemplateRepository?.findById(site.ref.id).catch(() => null);
        // Same row ⇒ the version pin still numbers a version that exists, so it survives.
        if (system && system.tenantId === SYSTEM_TENANT_ID) {
          resolutions.set(site.path, { templateId: system.id, keepVersionPin: true });
          continue;
        }
      }

      const own = await this.promptTemplateRepository?.findByName(tenantId, site.ref.name).catch(() => null);
      if (!own) {
        throw new ConflictException({
          message:
            `This bundle binds the prompt template '${site.ref.name}'${site.fragmentKey ? ` (fragment \`${site.fragmentKey}\`)` : ''}, ` +
            'which this tenant does not have. Create it (or import the template first), then import the agent.',
          code: 'PROMPT_TEMPLATE_NOT_RESOLVABLE',
        });
      }
      // A DIFFERENT row: its version lineage is its own, so the source's pin numbers a version
      // that may not exist here. Dropping it follows the resolved template's approved version.
      resolutions.set(site.path, { templateId: own.id, keepVersionPin: false });
    }

    return instructionForImport(payload.instruction, resolutions);
  }

  /** Every tool binding must name a server this tenant can actually reach; a dangling one is a 409, never a silent drop. */
  private async assertToolsVisible(tools: Array<Record<string, unknown>> | null, tenantId: string): Promise<void> {
    const ids = toolServerIds(tools);
    if (ids.length === 0 || !this.mcpServerRepository) return;
    const missing: string[] = [];
    for (const id of ids) {
      const server = await this.mcpServerRepository.findEnabledById(id).catch(() => null);
      if (!server || (server.tenantId !== tenantId && server.tenantId !== SYSTEM_TENANT_ID)) missing.push(id);
    }
    if (missing.length > 0) {
      throw new ConflictException({
        message: `This bundle binds MCP server(s) this tenant cannot reach: ${missing.join(', ')}. Configure them before importing.`,
        code: 'MCP_SERVER_NOT_RESOLVABLE',
      });
    }
  }

  /**
   * The two bindings that cannot cross a tenant boundary at all. Checked BEFORE the copy so a
   * refusal costs nothing, and named so the fix is obvious: re-bind to a SYSTEM object, or use
   * export/import and let the target bind its own.
   */
  private async assertPortableAcrossTenants(source: AgentEntity): Promise<void> {
    // TASK-947 — EVERY bound template, not just the first: a composite whose base is a platform
    // template and whose second fragment is the tenant's own would otherwise clear this gate and
    // land in the target carrying an id nothing there can read.
    const templates = await this.loadBoundTemplates(source);
    for (const ref of boundTemplateRefs(asRecord(source.instruction))) {
      const template = templates.get(ref.templateId);
      if (template && template.tenantId === SYSTEM_TENANT_ID) continue;
      throw new ConflictException({
        message:
          `Agent '${source.slug}' binds a prompt template that is not SYSTEM-owned${ref.fragmentKey ? ` (fragment \`${ref.fragmentKey}\`)` : ''}, ` +
          'so it cannot be resolved in another tenant. Re-bind it to a platform template, or export it and let the target tenant bind its own.',
        code: 'PROMPT_TEMPLATE_NOT_PORTABLE',
      });
    }

    const ids = toolServerIds((Array.isArray(source.tools) ? source.tools : null) as Array<Record<string, unknown>> | null);
    for (const id of ids) {
      const server = await this.mcpServerRepository?.findEnabledById(id).catch(() => null);
      if (!server || server.tenantId !== SYSTEM_TENANT_ID) {
        throw new ConflictException({
          message: `Agent '${source.slug}' binds MCP server ${id}, which is not part of the SYSTEM registry and therefore does not exist in another tenant.`,
          code: 'MCP_SERVER_NOT_PORTABLE',
        });
      }
    }
  }

  /**
   * The caller must hold `manage:Agent` in the target.
   *
   * A customer tenant they do not manage is **404**: the tenant id space is not theirs to probe,
   * so "you may not" and "there is no such tenant" must be one answer.
   *
   * SYSTEM is the exception, and deliberately so — its existence is not a secret (it is the
   * platform REFERENCE SET every tenant is provisioned from, and the clone/branch pickers name
   * it out loud), so hiding it behind a 404 would conceal nothing and mislead the caller about
   * why the push failed. It is a **403** naming the real rule: only a platform administrator
   * manages the platform tier. (Before TASK-890 L13 step v this sentence said "every tenant
   * READS its templates through the shared-read cascade" — that cascade is gone for content.)
   */
  private async assertManagesAgentsIn(userId: string, targetTenantId: string): Promise<void> {
    if (!this.policyEngine) {
      // Fail CLOSED: without the engine there is no way to answer "does this caller manage that
      // tenant?", and a cross-tenant write is not a thing to attempt on an unanswered question.
      throw new ForbiddenException('Agent sync is unavailable: the authorization engine is not wired.');
    }
    const ability = await this.policyEngine.buildAbility({ userId, tenantId: targetTenantId }).catch(() => null);
    if (ability?.can('manage', 'Agent')) return;
    if (targetTenantId === SYSTEM_TENANT_ID) {
      throw new ForbiddenException('Only a platform administrator manages the SYSTEM tier; publish into it through the promotion path.');
    }
    throw new NotFoundException(`Tenant ${targetTenantId} not found`);
  }

  /** Clone/sync body: resolve the references, then write the DRAFT. Own transaction unless one is supplied. */
  private async copyInto(
    source: AgentEntity,
    targetTenantId: string,
    overrides: { slug: string; name?: string; description?: string | null; tags?: string[]; instruction?: Record<string, unknown> | null },
  ): Promise<{ saved: AgentEntity; fallbacks: AgentModelFallbackEntity[]; warnings: string[] }> {
    if (targetTenantId !== source.tenantId) await this.assertPortableAcrossTenants(source);
    // TASK-890 H-6, the CLONE half. `AgentModelFallback` is a plain tenant-scoped model — it is
    // NOT shared-read — so reading the SOURCE's chain under the CALLER's working tenant answers
    // `[]` for every SYSTEM template, and the copy silently lands with no fallbacks at all. Name
    // the tenant each step acts on, exactly as `syncToTenants` does (`:654`); the runtime half of
    // the same defect was fixed in `AgentResolverService`.
    const sourceFallbacks = await runInTenantContext(this.clsService, source.tenantId, () => this.fallbackRepository.findByAgentId(source.id));
    return this.databaseService.baseClient.$transaction(async (tx) => this.writeCopy(source, targetTenantId, overrides, tx, sourceFallbacks));
  }

  private async writeCopy(
    source: AgentEntity,
    targetTenantId: string,
    /**
     * `instruction`, when present, REPLACES the source's — the reference-set copy uses it to
     * re-point a platform agent's prompt binding at the TARGET tenant's own clone of that
     * template (§3.4: references are rewritten to the tenant's clones, never left pointing at
     * SYSTEM). Absent ⇒ the source's instruction is copied as it always was.
     */
    overrides: { slug: string; name?: string; description?: string | null; tags?: string[]; instruction?: Record<string, unknown> | null },
    tx: unknown,
    /**
     * The source agent's fallback chain, when the CALLER already read it in the source tenant's
     * context (TASK-889 — `syncToTenants`). Omitted on the clone path, where this method still
     * runs in the caller's own context and the read below is correct as it stands. Passing it is
     * not an optimisation: a target step cannot read a source-tenant row through the scoped
     * client, so the value has to arrive already read.
     */
    knownSourceFallbacks?: readonly AgentModelFallbackEntity[],
  ): Promise<{ saved: AgentEntity; fallbacks: AgentModelFallbackEntity[]; warnings: string[] }> {
    const crossTenant = targetTenantId !== source.tenantId;
    const warnings: string[] = [];

    const modelId = await this.resolveModelIdForTarget(source.modelId, targetTenantId, tx);
    const sourceFallbacks = [...(knownSourceFallbacks ?? (await this.fallbackRepository.findByAgentId(source.id)))].sort(
      (a, b) => a.priority - b.priority,
    );
    const fallbackModelIds: string[] = [];
    for (const row of sourceFallbacks) fallbackModelIds.push(await this.resolveModelIdForTarget(row.modelId, targetTenantId, tx));

    const overridden = overrides.instruction !== undefined;
    const instruction = { ...(overridden ? (overrides.instruction ?? {}) : (asRecord(source.instruction) ?? {})) };
    const hadInstruction = overridden ? overrides.instruction !== null : asRecord(source.instruction) !== undefined;
    if (crossTenant && EVAL_GATE_KEY in instruction) {
      delete instruction[EVAL_GATE_KEY];
      warnings.push(
        'The eval gate was not copied: a golden set is a corpus of encrypted patient data and its pointer never leaves the tenant. Bind one in the target tenant.',
      );
    }
    // Half a reference: a version pin with nothing to pin. It would number a version of nothing
    // in the target, so it does not travel. (A composite pins per FRAGMENT and the contract
    // refuses a top-level pin on one, so this only ever bites the single-template form.)
    if (crossTenant && typeof instruction[PROMPT_VERSION_NUMBER_KEY] === 'number' && !(PROMPT_TEMPLATE_ID_KEY in instruction)) {
      delete instruction[PROMPT_VERSION_NUMBER_KEY];
      // TASK-1182 — the mode is only valid beside a template, like the number.
      delete instruction[PROMPT_VERSION_POLICY_KEY];
    }

    const maxVersionNumber = await this.agentRepository.findMaxVersionNumber(targetTenantId, overrides.slug, tx);
    const entity = AgentFactory.CreateAgent({
      tenantId: targetTenantId,
      slug: overrides.slug,
      name: overrides.name ?? source.name,
      description: overrides.description ?? source.description ?? null,
      task: source.task,
      versionNumber: maxVersionNumber + 1,
      // `parentVersionId` stays NULL: it means "the previous version of THIS lineage", and a
      // copy starts a different one. The provenance edge is the four `source*` columns.
      modelId,
      // The context pin travels only WITHIN a tenant: a schema is cloned, not shared, so a
      // cross-tenant copy would otherwise point at a row the target cannot read. Re-binding it
      // to the target's own clone is the reference-set's job (L13), not the copier's.
      contextSchemaId: crossTenant ? null : (source.contextSchemaId ?? null),
      contextSchemaVersionNumber: crossTenant ? null : (source.contextSchemaVersionNumber ?? null),
      instruction: (hadInstruction ? instruction : null) as JsonValue | null,
      parameters: source.parameters ?? null,
      inputSchema: source.inputSchema ?? null,
      outputSchema: source.outputSchema ?? null,
      tools: source.tools ?? null,
      tags: overrides.tags ?? source.tags ?? [],
      sourceAgentId: source.id,
      sourceTenantId: source.tenantId,
      sourceSlug: source.slug,
      sourceVersionNumber: source.versionNumber,
      createdBy: this.requestUserId ?? undefined,
    });
    entity.validate();
    const saved = await this.agentRepository.create(entity, tx);

    const fallbacks: AgentModelFallbackEntity[] = [];
    for (const [priority, id] of fallbackModelIds.entries()) {
      const link = AgentModelFallbackFactory.CreateAgentModelFallback({
        tenantId: targetTenantId,
        agentId: saved.id,
        priority,
        modelId: id,
        createdBy: this.requestUserId ?? undefined,
      });
      link.validate();
      fallbacks.push(await this.fallbackRepository.create(link, tx));
    }

    return { saved, fallbacks, warnings };
  }

  /**
   * The model row the TARGET tenant must bind. Same-tenant (or a SYSTEM row) keeps the id; a
   * different tenant re-resolves BY SLUG — its own row first, SYSTEM's otherwise — and a slug
   * that resolves to nothing is a 409 naming it, never a dangling `modelId`.
   *
   * The reads take `tx`, which is what makes the target-tenant filter explicit rather than the
   * caller-scoped widening the extended client would apply.
   */
  private async resolveModelIdForTarget(modelId: string, targetTenantId: string, tx: unknown): Promise<string> {
    const source = await this.aiModelRepository.findByIdOrNull(modelId, tx).catch(() => null);
    if (!source) {
      throw new ConflictException({
        message: `The bound model row ${modelId} could not be read, so the copy would leave a dangling reference.`,
        code: 'MODEL_NOT_RESOLVABLE',
      });
    }
    if (source.tenantId === targetTenantId || source.tenantId === SYSTEM_TENANT_ID) return source.id;

    const own = await this.aiModelRepository.findBySlug(targetTenantId, source.slug, tx).catch(() => null);
    if (own) return own.id;
    const platform = await this.aiModelRepository.findBySlug(SYSTEM_TENANT_ID, source.slug, tx).catch(() => null);
    if (platform) return platform.id;
    throw new ConflictException({
      message: `Tenant ${targetTenantId} has no model registered as '${source.slug}', so the copy would leave a dangling reference. Register it there, or ask a platform administrator to publish it.`,
      code: 'MODEL_NOT_RESOLVABLE',
    });
  }

  /**
   * A copy's response built from the rows the copy itself wrote, rather than re-reading them:
   * a cross-tenant clone's fallback rows are plain tenant-scoped and invisible to the caller,
   * so a re-read would report an empty chain that was in fact written.
   */
  private async respondCopy(entity: AgentEntity, fallbacks: AgentModelFallbackEntity[]): Promise<AgentResponse> {
    const slugs = await this.modelSlugMap([entity.task]);
    return AgentDtoMapper.toResponse(entity, fallbacks, slugs);
  }

  // ============================================================
  // Findings — the ONE place that decides publishability
  // ============================================================

  private async collectFindings(
    entity: AgentEntity,
    // TASK-1036 W3 — `publish` for the validate/publish gate (refuses an unpinned library prompt,
    // `PROMPT_VERSION_UNPINNED`); `draft` for the test bench, which compiles a draft as it stands.
    phase: 'draft' | 'publish' = 'publish',
  ): Promise<{
    report: AgentValidationReport;
    model: AiModelEntity | null;
    fallbackModels: AiModelEntity[];
    resolvedPrompt: ResolvedPrompt;
    contextSchema: AgentCompiledContextSchema | null;
    governance: AgentCompiledGovernance | null;
  }> {
    const findings: AgentFinding[] = [];
    const context = await this.resolveContextSchema(entity);
    findings.push(...context.findings);
    const model = await this.loadModel(entity.modelId, entity.tenantId);
    if (!model) {
      findings.push({
        severity: 'ERROR',
        code: 'MODEL_NOT_FOUND',
        path: 'modelId',
        message: `Model ${entity.modelId} is not visible to this tenant.`,
      });
    }
    const fallbackRows = await this.fallbackRepository.findByAgentId(entity.id);
    const fallbackModels: AiModelEntity[] = [];
    for (const row of fallbackRows) {
      const fallback = await this.loadModel(row.modelId, entity.tenantId);
      if (!fallback) {
        findings.push({
          severity: 'ERROR',
          code: 'MODEL_NOT_FOUND',
          path: `fallbacks[${row.priority}]`,
          message: `Fallback model ${row.modelId} is not visible to this tenant.`,
        });
      } else {
        fallbackModels.push(fallback);
      }
    }

    findings.push(
      ...this.structuralFindings(
        this.viewOf(entity.task, entity),
        model ?? undefined,
        fallbackModels,
        model ? this.capabilitiesOf(model) : undefined,
        phase,
      ),
    );

    // ONE readiness read per validate/publish, shared by the primary model and every fallback:
    // it is a single stored snapshot, and re-reading it per row would say the same thing N times.
    const snapshot = this.readiness ? await this.readiness.getSnapshot().catch(() => null) : null;
    if (model) findings.push(...(await this.availabilityFindings(model, entity.task, entity.tenantId, 'modelId', snapshot)));
    for (const [index, fallback] of fallbackModels.entries()) {
      findings.push(...(await this.availabilityFindings(fallback, entity.task, entity.tenantId, `fallbacks[${index}]`, snapshot)));
    }

    let resolvedPrompt: ResolvedPrompt = null;
    if (entity.task === AgentTask.TEXT_GENERATION) {
      const outcome = await this.resolvePrompt(asRecord(entity.instruction));
      findings.push(...outcome.findings);
      resolvedPrompt = outcome.resolvedPrompt;
      // OD-6 — the paths are checked against the agent's own schema, or, when it pins none, the
      // schema a workflow running it binds (inheritance; never frozen into the artifact).
      const pathSchema = context.resolved ?? (entity.contextSchemaId ? null : await this.workflowContextSchema(entity));
      findings.push(...this.promptTemplateFindings(entity, resolvedPrompt, pathSchema, outcome.templateVariables));
      // Publish only: the test bench never applies the layout, so a template must not refuse a test.
      if (phase === 'publish') findings.push(...(await this.documentTemplateFindings(entity)));
    }

    // TASK-1048 — advisory speech-to-text prerequisites (WARNING only, OD-3).
    if (entity.task === AgentTask.SPEECH_TO_TEXT) findings.push(...(await this.asrPrerequisiteFindings(entity)));

    // TASK-1047 D2 — screened once here, at validate/publish (never on the draft bench, which
    // compiles a draft as it stands and runs on the full-screening path).
    const screening = phase === 'publish' ? await this.screeningFindings(entity, resolvedPrompt) : { findings: [], governance: null };
    findings.push(...screening.findings);

    const report: AgentValidationReport = { checkedAt: new Date().toISOString(), blocking: hasBlocking(findings), findings };
    return { report, model, fallbackModels, resolvedPrompt, contextSchema: context.resolved, governance: screening.governance };
  }

  /**
   * TASK-1048 (OD-3) — ADVISORY. An optional speech-to-text stage whose prerequisite is missing is
   * switched off at session time (the core path still transcribes); say so here, at authoring time.
   * Never an ERROR, and a lookup failure skips that one check rather than failing validate/publish.
   */
  private async asrPrerequisiteFindings(entity: AgentEntity): Promise<AgentFinding[]> {
    const findings: AgentFinding[] = [];
    const frontEnd = asRecord(asRecord(entity.parameters)?.audioFrontEnd);
    const diarization = asRecord(frontEnd?.diarization);
    const vad = asRecord(frontEnd?.vad);
    const slugOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
    const usable = async (slug: string, taskType: ModelTaskType): Promise<boolean> => {
      for (const tenantId of [entity.tenantId, SYSTEM_TENANT_ID]) {
        const row = await this.aiModelRepository.findBySlug(tenantId, slug).catch(() => null);
        if (row && row.taskType === taskType && row.resourceStatus === ResourceStatusType.ENABLED) return true;
      }
      return false;
    };

    if (diarization?.enabled === true) {
      const backend = diarization.backend;
      if (backend !== undefined && backend !== null && backend !== 'embedding') {
        findings.push({
          severity: 'WARNING',
          code: 'ASR_DIARIZATION_BACKEND_UNSUPPORTED',
          path: 'parameters.audioFrontEnd.diarization.backend',
          message:
            `Diarization backend ${JSON.stringify(backend)} is not supported (only \`embedding\` is); diarization will be SKIPPED at session time ` +
            'and transcription still runs. Set the backend to `embedding`, or switch diarization off.',
        });
      }
      try {
        let slug = slugOf(diarization.embeddingModelSlug);
        let source = 'agent';
        if (!slug && this.tenantSettings) {
          // The descriptor is `failMode: 'closed'` with no code default, so an UNSET platform
          // default raises — that is "no default configured", which is exactly this finding.
          try {
            slug = slugOf(this.tenantSettings.resolve(STT_DIARIZATION_DEFAULT_EMBEDDING_MODEL_SETTING_KEY, entity.tenantId).value);
          } catch {
            slug = null;
          }
          source = 'platform default';
        }
        if (slug || this.tenantSettings) {
          if (!slug || !(await usable(slug, ModelTaskType.SPEAKER_EMBEDDING))) {
            findings.push({
              severity: 'WARNING',
              code: 'ASR_DIARIZATION_MODEL_MISSING',
              path: 'parameters.audioFrontEnd.diarization.embeddingModelSlug',
              message:
                (slug
                  ? `The ${source} speaker-embedding model '${slug}' is not an enabled SPEAKER_EMBEDDING model visible to this tenant`
                  : 'Diarization is on but no speaker-embedding model is configured for this agent or as the platform default') +
                '; diarization will be SKIPPED at session time (transcription still runs). ' +
                "A platform administrator sets the agent's `audioFrontEnd.diarization.embeddingModelSlug` or the platform default speaker-embedding model.",
            });
          }
        }
      } catch (error) {
        this.logger.warn({
          message: 'ASR diarization prerequisite check skipped',
          agentId: entity.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (vad?.enabled === true) {
      try {
        const slug = slugOf(vad.modelSlug);
        if (!slug || !(await usable(slug, ModelTaskType.VOICE_ACTIVITY_DETECTION))) {
          findings.push({
            severity: 'WARNING',
            code: 'ASR_VAD_MODEL_MISSING',
            path: 'parameters.audioFrontEnd.vad.modelSlug',
            message:
              'Voice-activity detection is on but no enabled VOICE_ACTIVITY_DETECTION model resolves; the runtime will segment on energy instead. ' +
              'Set `audioFrontEnd.vad.modelSlug`, or switch VAD off.',
          });
        }
      } catch (error) {
        this.logger.warn({
          message: 'ASR VAD prerequisite check skipped',
          agentId: entity.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return findings;
  }

  /**
   * TASK-1047 D2 (OD-4) — screen every instruction piece by guardrail and register the verdicts.
   * The pieces are the pointer-rendered body / fragments (FC-1/FC-2): what the composer emits at
   * call time, so the digest stamped here is the digest it will look up. A refusal of any kind is
   * an ERROR finding at the piece's path; there is no override.
   */
  private async screeningFindings(
    entity: AgentEntity,
    resolvedPrompt: ResolvedPrompt,
  ): Promise<{ findings: AgentFinding[]; governance: AgentCompiledGovernance | null }> {
    if (!this.governedPrompts) return { findings: [], governance: null };
    const pieces = piecesFromResolvedPrompt(resolvedPrompt, { sourceType: 'AGENT', sourceId: entity.id });
    if (pieces.length === 0) return { findings: [], governance: null };
    const result = await this.governedPrompts.screenAndRegister(entity.tenantId, pieces, { judgeMedicalScope: true });
    const findings = result.findings.map((finding) => this.screeningFinding(entity, finding));
    const governance =
      result.passed && result.policyVersion ? { policyVersion: result.policyVersion, pieceDigests: [...new Set(result.digests)] } : null;
    return { findings, governance };
  }

  private screeningFinding(entity: AgentEntity, finding: GovernedPieceFinding): AgentFinding {
    let path = 'instruction';
    if (finding.pieceKind === 'FRAGMENT') {
      const fragments = asRecord(entity.instruction)?.fragments;
      const index = Array.isArray(fragments) ? fragments.findIndex((fragment) => asRecord(fragment)?.key === finding.pieceKey) : -1;
      path = index >= 0 ? `instruction.fragments[${index}]` : 'instruction.fragments';
    }
    const subject = finding.pieceKind === 'FRAGMENT' ? `Fragment \`${finding.pieceKey ?? '?'}\`` : 'The instruction';
    const message =
      finding.code === 'PROMPT_SCREENING_UNAVAILABLE'
        ? `${subject} could not be screened (${finding.reason}); publishing waits until guardrail screening is available.`
        : isBlockingPromptFinding(finding)
          ? // TASK-1157 AC-16 — this finding carries `regions` itself, so the sentence need not repeat the hashes.
            `${subject} was refused by guardrail screening: ${finding.regions ? finding.reason.replace(/; regions: [^)]*/, '') : finding.reason}.`
          : `${subject} — guardrail screening note: ${finding.reason}.`;
    const result: AgentFinding = { severity: isBlockingPromptFinding(finding) ? 'ERROR' : 'WARNING', code: finding.code, path, message };
    // TASK-1059 I-1: a medical-scope refusal carries its check and off-scope region keys through.
    return finding.check ? Object.assign(result, { check: finding.check, regions: finding.regions }) : result;
  }

  /**
   * TASK-890 §3.4 — resolve the agent's context-schema PIN, in the CALLER's tenant only.
   *
   * A schema is CONTENT: it is cloned into a tenant and never shared from SYSTEM (OD-H, §1.5), so
   * `resolveReference` answers 404-shaped for a SYSTEM id exactly as it does for another
   * customer's. That is why an unresolvable pin is a FINDING rather than a throw — the code has
   * to distinguish "no such schema here" from "that version does not exist", and the console
   * offers a different fix for each.
   *
   * The resolved payload schema is FROZEN into `compiledConfig.contextSchema` by `compile()`. The
   * runtime never re-reads the row (TASK-859 invariant 4): a schema published after this agent
   * was must not retroactively change what a live invocation is validated against.
   */
  private async resolveContextSchema(entity: AgentEntity): Promise<{ resolved: AgentCompiledContextSchema | null; findings: AgentFinding[] }> {
    const schemaId = entity.contextSchemaId ?? null;
    if (!schemaId) return { resolved: null, findings: [] };

    if (!this.contextSchemas) {
      // Fail CLOSED: an agent that PINS a schema and cannot have it resolved would otherwise
      // publish with no frozen snapshot, and its invocations would validate against nothing.
      return {
        resolved: null,
        findings: [
          {
            severity: 'ERROR',
            code: 'CONTEXT_SCHEMA_NOT_FOUND',
            path: 'contextSchemaId',
            message: 'Context schemas are not available to this service instance, so the pinned schema cannot be resolved.',
          },
        ],
      };
    }

    let outcome: ContextSchemaReferenceResolution;
    try {
      outcome = await this.contextSchemas.resolveReference(schemaId, entity.contextSchemaVersionNumber ?? null);
    } catch {
      outcome = { outcome: 'failed', failure: 'CONTEXT_SCHEMA_NOT_FOUND' };
    }

    if (outcome.outcome === 'failed') {
      return {
        resolved: null,
        findings: [
          {
            severity: 'ERROR',
            code: outcome.failure,
            path: outcome.failure === 'CONTEXT_SCHEMA_VERSION_NOT_FOUND' ? 'contextSchemaVersionNumber' : 'contextSchemaId',
            message:
              outcome.failure === 'CONTEXT_SCHEMA_VERSION_NOT_FOUND'
                ? `Context schema ${schemaId} has no version ${entity.contextSchemaVersionNumber ?? '(pinned)'} in this tenant.`
                : `Context schema ${schemaId} is not visible to this tenant. A schema is cloned into a tenant, never shared from the platform tier.`,
          },
        ],
      };
    }

    return {
      resolved: {
        schemaId: outcome.schemaId,
        versionNumber: outcome.versionNumber,
        versionId: outcome.versionId,
        payloadSchema: outcome.payloadSchema,
        // TASK-950 D-3 — frozen for the same reason the payload schema is: the invocation
        // planes must not re-read the schema row to learn which field carries the staff
        // identifier. OMITTED when the pinned version declares none, so an agent that binds
        // no identity field compiles to exactly the bytes it did before this ticket.
        ...(outcome.userIdentity ? { userIdentity: outcome.userIdentity } : {}),
        // TASK-951 D-1 — the same freeze, for the four markers beside identity. The resolver
        // already omits the key when the version declares nothing, so this condition is about
        // a producer that predates the field, not about an empty object.
        ...(outcome.openBindings ? { openBindings: outcome.openBindings } : {}),
      },
      findings: [],
    };
  }

  /**
   * TASK-890 §3.5 — what `publishFindings` needs to know about the agents a graph's `core.agent`
   * nodes reference, by slug. The workflow publish gate is a PURE function in a package with no
   * database, so the per-agent facts have to be resolved by a service and handed in; this is that
   * resolution, and it is public for exactly one caller.
   *
   * Resolution is the published, active row visible to the caller (the same row the runtime would
   * resolve), and an unknown slug is simply ABSENT from the map — `publishFindings` already emits
   * `AGENT_REF_MISSING` for a node whose agent it was told nothing about, and inventing an empty
   * view here would mask that with a variable finding instead.
   */
  async publishAgentViews(slugs: readonly string[]): Promise<Record<string, AgentPublishView>> {
    const tenantId = this.requireTenant();
    const views: Record<string, AgentPublishView> = {};
    for (const slug of new Set(slugs)) {
      const entity = await this.agentRepository.findPublishedActiveBySlug(tenantId, slug).catch(() => null);
      if (!entity) continue;
      const context = await this.resolveContextSchema(entity);
      views[slug] = {
        declaredVariables: Object.keys(asRecord(asRecord(entity.instruction)?.variables) ?? {}),
        contextPayloadSchema: context.resolved?.payloadSchema ?? null,
      };
    }
    return views;
  }

  /**
   * TASK-890 §3.5 — the resolved prompt is a TEMPLATE, so publish checks it like one.
   *
   * Nothing looked at prompt CONTENT before this ticket: an agent could publish with a prompt no
   * renderer could parse, and the failure surfaced mid-consultation rather than at authoring
   * time. Two checks, two severities, and the split is the whole point:
   *
   * - `PROMPT_TEMPLATE_SYNTAX` is an ERROR. A template that cannot PARSE can never render, on
   *   any lane, for any caller.
   * - `PROMPT_VARIABLE_UNDECLARED` rides the OD-C ramp (WARNING in release 1). A reference to a
   *   variable nobody declared MIGHT still resolve — the invocation can pass it — and no agent
   *   binds a context schema yet (gap 4e), so enforcing it today would be a migration wearing a
   *   gate's clothes.
   *
   * `declared` is built from what an agent HAS today: `input.*` from its own `inputSchema`, bare
   * names from `instruction.variables`. `context.*` / `trigger.*` arrive when the agent binds a
   * context schema (L8 resolves the row and freezes the derived payload schema); until then a
   * reference to them is legitimately undeclared, which is exactly what the WARNING says.
   */
  private promptTemplateFindings(
    entity: AgentEntity,
    resolvedPrompt: ResolvedPrompt,
    contextSchema: AgentCompiledContextSchema | null,
    templateVariables: readonly FragmentTemplateVariables[] = [],
  ): AgentFinding[] {
    const instruction = asRecord(entity.instruction) ?? {};
    const boundNames = Object.keys(asRecord(instruction.variables) ?? {});

    // TASK-947 — a composite is CHECKED PER FRAGMENT, at that fragment's own path, plus the two
    // checks that only exist because there is more than one fragment: a `when` reading a root
    // nothing supplies (OD-4), and two templates meaning different things by one bound name
    // (OD-8). The `when` checks run off the AUTHORED instruction rather than the compiled
    // artifact, so they still report when a sibling fragment failed to resolve.
    if (resolvedPrompt?.source === 'composite') {
      const findings: AgentFinding[] = [];
      for (const [index, fragment] of resolvedPrompt.fragments.entries()) {
        findings.push(
          ...this.promptContentFindings(entity, fragment.content, `instruction.fragments[${index}]`, this.fragmentRef(fragment), contextSchema),
        );
      }
      findings.push(...this.conditionFindings(instruction, boundNames));
      findings.push(...this.variableConflictFindings(templateVariables));
      return findings;
    }
    if (isCompositeInstruction(instruction)) {
      // A composition that did not resolve still has conditions worth checking — the author
      // is going to fix the broken fragment and re-publish into the same `when`s.
      return [...this.conditionFindings(instruction, boundNames), ...this.variableConflictFindings(templateVariables)];
    }

    const templateRef =
      resolvedPrompt?.source === 'template'
        ? `prompt template ${resolvedPrompt.promptTemplateId} v${resolvedPrompt.promptVersionNumber}`
        : 'instruction.systemPrompt';
    return this.promptContentFindings(entity, resolvedPrompt?.content, 'instruction', templateRef, contextSchema);
  }

  /** How a fragment names itself in a finding message — the fix is on the fragment, so the key leads. */
  private fragmentRef(fragment: AgentCompiledPromptFragment): string {
    return fragment.source === 'template'
      ? `fragment \`${fragment.key}\` (prompt template ${fragment.promptTemplateId} v${fragment.promptVersionNumber})`
      : `fragment \`${fragment.key}\` (inline)`;
  }

  /** The TASK-890 §3.5 pair — syntax (ERROR) then undeclared references (the OD-C ramp) — over ONE body. */
  private promptContentFindings(
    entity: AgentEntity,
    content: string | undefined,
    path: string,
    templateRef: string,
    contextSchema: AgentCompiledContextSchema | null,
  ): AgentFinding[] {
    if (typeof content !== 'string' || content.length === 0) return [];

    const syntax = templateSyntaxProblems(content);
    if (syntax.length > 0) {
      // A template that does not parse has no meaningful references to cross-check.
      return syntax.map((problem) => ({
        severity: 'ERROR' as const,
        code: 'PROMPT_TEMPLATE_SYNTAX' as const,
        path,
        message: `${templateRef}: ${problem}`,
      }));
    }

    const instruction = asRecord(entity.instruction) ?? {};
    const variables = asRecord(instruction.variables) ?? {};
    const contextPayloadSchema = this.boundContextPayloadSchema(contextSchema);
    // J3-5 — `context.*` resolves against what a RENDER will actually see. Under the single-kind
    // rule (one kind whose key IS the namespace root) the render scope binds the kind's own
    // object, so the gate must check the kind's fields; checking the envelope reported the
    // seeded `{{context.safe_age}}` as undeclared and would have accepted only the one spelling
    // that cannot render. `trigger` keeps the envelope: on a workflow lane that root IS the
    // validated run payload, and the two roots being different is the honest answer.
    const contextRootSchema = contextPayloadSchema === null ? null : (soleContextKindSchema(contextPayloadSchema) ?? contextPayloadSchema);
    const schemaDeclared: DeclaredNamespaces = {
      roots: {
        ...(contextPayloadSchema === null ? {} : { context: contextRootSchema, trigger: contextPayloadSchema }),
        input: asRecord(entity.inputSchema) ?? null,
      },
      variables: Object.keys(variables),
    };
    // A TEXT_GENERATION prompt may also read the flat `context.*` names the gateway binds itself
    // (`PLATFORM_CONTEXT_VARIABLES`), which no schema kind declares.
    const declared = entity.task === AgentTask.TEXT_GENERATION ? withPlatformContextVariables(schemaDeclared) : schemaDeclared;

    return templateReferenceProblems(content, declared).map((problem) => ({
      severity: PROMPT_VARIABLE_UNDECLARED_SEVERITY,
      code: 'PROMPT_VARIABLE_UNDECLARED' as const,
      path,
      message: `${templateRef}: ${problem}`,
    }));
  }

  /**
   * TASK-947 (OD-4) — a `when` may read the render scope's own roots and the agent's bound
   * variable names, and nothing else.
   *
   * A WARNING, on the `PROMPT_VARIABLE_UNDECLARED` ramp and for the same reason: the root MIGHT
   * be supplied by a caller this publish cannot see, and an unevaluable condition EXCLUDES its
   * fragment at run time (OD-5) rather than failing the call. Syntax is a separate, blocking
   * finding the contract already emits (`PROMPT_FRAGMENT_CONDITION_SYNTAX`).
   */
  private async documentTemplateFindings(entity: AgentEntity): Promise<AgentFinding[]> {
    const block = asRecord(asRecord(entity.instruction)?.documentTemplate);
    const slug = typeof block?.slug === 'string' ? block.slug : null;
    if (!slug || !this.documentTemplates) return [];
    // `resolveForGeneration` answers the built-in shape for anything it cannot serve, so a template
    // is usable only when it resolves to ITSELF: the rule the runtime tier chain applies.
    const resolved = await this.documentTemplates.resolveForGeneration(entity.tenantId, slug);
    if (resolved.templateId !== null && resolved.slug === slug) return [];
    return [
      {
        // A SYSTEM agent runs in tenants, where the template is a clone, so SYSTEM cannot judge it.
        severity: entity.tenantId === SYSTEM_TENANT_ID ? 'WARNING' : 'ERROR',
        code: 'DOCUMENT_TEMPLATE_UNAVAILABLE',
        path: 'instruction.documentTemplate',
        // Not more specific: the runtime answer does not say why, and a failed read looks the same.
        message: `Document template \`${slug}\` is not available: it is missing from this tenant, has no usable published version, or could not be read. Publish it or choose another, then validate again.`,
      },
    ];
  }

  private conditionFindings(instruction: Record<string, unknown>, boundNames: readonly string[]): AgentFinding[] {
    const findings: AgentFinding[] = [];
    for (const fragment of readPromptFragments(instruction)) {
      // R1 #6 — the AUTHORED index, so a path here names the same `instruction.fragments[i]` the
      // contract's `fragmentProblems` names even when a non-object entry was dropped ahead of it.
      const index = fragment.index;
      if (typeof fragment.when !== 'string' || fragment.when.length === 0) continue;
      for (const problem of conditionRootProblems(fragment.when, boundNames)) {
        findings.push({
          severity: PROMPT_FRAGMENT_CONDITION_ROOT_SEVERITY,
          code: 'PROMPT_FRAGMENT_CONDITION_ROOT',
          path: `instruction.fragments[${index}].when`,
          message: `fragment \`${fragment.key}\`: ${problem}`,
        });
      }
      for (const path of unguardedConditionPaths(fragment.when)) {
        findings.push({
          severity: 'WARNING',
          code: 'PROMPT_FRAGMENT_CONDITION_UNGUARDED',
          path: `instruction.fragments[${index}].when`,
          message: `fragment \`${fragment.key}\`: \`${path}\` is read with no guard, so the fragment is dropped when that field is missing. Write \`has(${path}) && …\`.`,
        });
      }
    }
    return findings;
  }

  /**
   * TASK-947 (OD-8) — one agent-level `variables` map serves every fragment, so two templates
   * that declare one name with different TYPES cannot both be satisfied by it.
   *
   * An ERROR, unlike the two ramps above: this is not "might resolve at run time", it is two
   * declarations that contradict each other in the artifact being published. The message names
   * both fragments, because the fix is to rename one of them.
   */
  private variableConflictFindings(templateVariables: readonly FragmentTemplateVariables[]): AgentFinding[] {
    const seen = new Map<string, { key: string | null; type: string }>();
    const findings: AgentFinding[] = [];
    for (const fragment of templateVariables) {
      for (const declaration of fragment.declarations) {
        const previous = seen.get(declaration.name);
        if (previous === undefined) {
          seen.set(declaration.name, { key: fragment.key, type: declaration.type });
          continue;
        }
        if (previous.type === declaration.type) continue;
        findings.push({
          severity: 'ERROR',
          code: 'PROMPT_VARIABLE_CONFLICT',
          path: fragment.path,
          message:
            `Fragment \`${fragment.key}\` declares \`${declaration.name}\` as \`${declaration.type}\`, but fragment ` +
            `\`${previous.key}\` declares it as \`${previous.type}\`. One agent-level binding cannot serve both — rename one of them.`,
        });
      }
    }
    return findings;
  }

  /**
   * The derived payload schema of the agent's bound context schema, or `null` when it binds none.
   *
   * TASK-890 L8 — filled. It is the resolution `collectFindings` already made (one read per
   * validate/publish, not one per finding), projected onto the `context.*` / `trigger.*` roots
   * of §3.3. `null` means the agent pins no schema OR the pin did not resolve — in the second
   * case an ERROR finding is already blocking, so the WARNING-level "undeclared variable" check
   * running against an empty namespace cannot mislead anyone.
   */
  private boundContextPayloadSchema(contextSchema: AgentCompiledContextSchema | null): Record<string, unknown> | null {
    return contextSchema?.payloadSchema ?? null;
  }

  /**
   * The object a `{{context.*}}` reference resolves against, given the supplied payload (J3-5).
   *
   * Mirrors `AgentInvocationService.contextScopeFor` and the durable lane's `_prompt_scope`: one
   * unwrap covers both call shapes, so a prompt an author tests here renders identically on the
   * invocation route, the realtime lane and the Temporal lane.
   */
  private contextRenderScope(context: Record<string, unknown>, contextSchema: AgentCompiledContextSchema | null): Record<string, unknown> {
    const payloadSchema = this.boundContextPayloadSchema(contextSchema);
    if (payloadSchema === null) return context;
    const unwrapped = unwrapSingleKindContextPayload(payloadSchema, context);
    return unwrapped !== null && typeof unwrapped === 'object' && !Array.isArray(unwrapped) ? (unwrapped as Record<string, unknown>) : context;
  }

  /** Pure checks: the contract's `agentConfigProblems` + JSON-Schema value checks + authorable I/O schemas. */
  private structuralFindings(
    view: AgentConfigView,
    model?: AiModelEntity,
    fallbackModels: AiModelEntity[] = [],
    capabilities?: AgentProviderCapabilities,
    phase: 'draft' | 'publish' = 'draft',
  ): AgentFinding[] {
    const findings: AgentFinding[] = agentConfigProblems(view, {
      model: model ? toModelView(model) : undefined,
      fallbackModels: fallbackModels.map(toModelView),
      capabilities,
      phase,
    }).map((problem) => ({ ...problem, code: codeForConfigProblem(problem) }));

    const parameters = asRecord(view.parameters);
    if (parameters) {
      for (const problem of jsonSchemaValueProblems(AGENT_PARAMETER_SCHEMAS[view.task], parameters, 'parameters')) {
        findings.push({ severity: 'ERROR', code: 'SCHEMA', path: 'parameters', message: problem });
      }
      // TASK-891 C1 (OD-4) — `generation.reasoning`, refused with a message that NAMES the
      // four efforts. The schema gate above refuses the same values and says only "matches
      // none of the `enum`", which is a puzzle rather than a refusal for someone who wrote
      // `effort: "max"`.
      for (const problem of agentReasoningProblems(parameters)) {
        findings.push({ severity: 'ERROR', code: 'SCHEMA', path: 'parameters', message: problem });
      }
    }
    const instructionSchema = AGENT_INSTRUCTION_SCHEMAS[view.task];
    const instruction = asRecord(view.instruction);
    if (instruction && instructionSchema) {
      for (const problem of jsonSchemaValueProblems(instructionSchema, instruction, 'instruction')) {
        findings.push({ severity: 'ERROR', code: 'SCHEMA', path: 'instruction', message: problem });
      }
    }
    for (const [column, schema] of [
      ['inputSchema', view.inputSchema],
      ['outputSchema', view.outputSchema],
    ] as const) {
      if (schema) {
        for (const problem of authorableJsonSchemaProblems(schema, column)) {
          findings.push({ severity: 'ERROR', code: 'SCHEMA', path: column, message: problem });
        }
      }
    }
    return findings;
  }

  /**
   * TASK-890 §3.7 / §3.11 / §3.12 — the publish gate, on the SAME provider-class table the
   * tenant catalogue answers from, plus advisory readiness.
   *
   * ## Two axes, deliberately not one
   *
   * `usable` (this ERROR) asks *could an agent bound to this row ever run?* — a class fact about
   * the row and its connection. `readiness` (the WARNING) asks *would it have run at the last
   * moment anybody looked?* — an observation with a timestamp. An engine that is down while an
   * author publishes may be up when the graph runs tomorrow, so readiness must never refuse a
   * publish; that is what the RUN-time 503 is for. Collapsing them would make a transient probe
   * failure permanently unpublishable.
   *
   * ## The class table (`providerClassOf`, `ai-provider-connection/constants.ts`)
   *
   * | Class | usable when |
   * |---|---|
   * | `platform-self-host` | EITHER measurement finds the weights: the bucket inventory says AVAILABLE / NOT_APPLICABLE, **or** the readiness sweep says `ready` |
   * | `engine-served` | the SYSTEM engine connection resolves (ENABLED). There is no credential to bring, so ENABLED is the whole test — but it IS a test: a disabled engine row is a deliberate platform veto |
   * | `cloud-byo` | the tenant's own connection is ENABLED **and carries key material** — the "resolves but never delivers" split |
   * | `tenant-self-host` | the same. `authMode: none` passes on the stand-in the write path stored |
   * | `cloud-platform` | the cascade resolved a KEYED connection (tenant row wins, SYSTEM on absence, `null` on veto or a withheld platform-credential entitlement) |
   *
   * A row whose provider this platform cannot classify at all (`null`) is refused rather than
   * assumed usable — the seeds carry rows with no provider, and guessing for them is how an
   * agent reaches production bound to something nothing serves.
   *
   * Service comes from the MODEL's own task type (`MODEL_TASK_TYPE_SERVICE`) and falls back to
   * the AGENT's task: a fallback chain may legitimately hold a row whose task type maps to no
   * connection plane, and the agent's own service is the honest answer there.
   */
  /**
   * The `AiProviderConnection` a BYO model row would actually spend (TASK-958 D-3).
   *
   * The row it was DECLARED on when it names one, read through the port's by-id
   * cascade (`resolveConnection` with `options.connectionId`), which is the one place
   * that boundary is enforced: an id outside the two tiers this tenant may read is a
   * 404, and a disabled row answers `null`. Failing THAT is a real refusal, so it is
   * not swallowed into "the default will do".
   *
   * A row that names none (a pre-declaration BYO row) falls back to the tenant's
   * DEFAULT connection for the provider — what this check read before a provider named
   * a GROUP of connections.
   */
  private async connectionBehind(
    service: ProviderService,
    provider: string,
    tenantId: string,
    model: AiModelEntity,
  ): Promise<{ enabled: boolean; encryptedApiKey: Uint8Array | null } | null> {
    const port = this.providerConnections;
    if (!port) return null;
    if (model.sourceConnectionId) {
      const resolved = await port.resolveConnection(service, provider, tenantId, { connectionId: model.sourceConnectionId }).catch(() => null);
      return resolved ? { enabled: true, encryptedApiKey: resolved.encryptedApiKey } : null;
    }
    const row = port.findDefaultRow ? await port.findDefaultRow(service, provider, tenantId).catch(() => null) : null;
    return row ? { enabled: row.enabled, encryptedApiKey: row.encryptedApiKey } : null;
  }

  private async availabilityFindings(
    model: AiModelEntity,
    task: AgentTask,
    tenantId: string,
    path: string,
    snapshot: InferenceReadinessSnapshot | null,
  ): Promise<AgentFinding[]> {
    if (model.resourceStatus !== ResourceStatusType.ENABLED) {
      return [{ severity: 'ERROR', code: 'MODEL_DISABLED', path, message: `Model \`${model.slug}\` is ${model.resourceStatus}.` }];
    }

    const service: ProviderService | null = MODEL_TASK_TYPE_SERVICE[model.taskType as ModelTaskType] ?? AGENT_TASK_SERVICE[task];
    const providerClass = providerClassOf(service, model.provider ?? null, model);
    // The SAME readiness verdict feeds both axes: it can only ever ADD a way for a self-hosted
    // row to be usable (below), and it is the sole input to the advisory WARNING.
    const readiness = snapshot ? modelReadinessFrom(snapshot, model.id).readiness : 'unknown';
    const unusable = await this.unusableReason(providerClass, service, model, tenantId, readiness);
    if (unusable) {
      return [{ severity: 'ERROR', code: 'MODEL_UNAVAILABLE', path, message: `Model \`${model.slug}\`: ${unusable}` }];
    }
    return this.readinessFindings(model, path, snapshot);
  }

  /** `null` = usable. A string = the reason it is not, in the author's words. */
  private async unusableReason(
    providerClass: ProviderClass | null,
    service: ProviderService | null,
    model: AiModelEntity,
    tenantId: string,
    readiness: ModelReadiness,
  ): Promise<string | null> {
    if (providerClass === null) {
      return `its provider \`${model.provider ?? '(none)'}\` is not one this platform serves, so nothing would run it.`;
    }

    if (providerClass === 'platform-self-host') {
      // TWO measurements, either one sufficient — the SAME rule the tenant catalogue answers
      // from (`AiModelService.usabilityOf`: `bucketHasIt || readiness === 'ready'`). They are not
      // redundant, they look in different places: `availability` is the MinIO bucket inventory,
      // and `readiness` is the serving service answering about its own filesystem. Most of the
      // self-hosted catalogue is resolved out of the HuggingFace cache and never staged in the
      // bucket, so reading `availability` alone made the gate refuse rows the catalogue was
      // simultaneously offering as usable — no tenant could publish an ASR agent at all.
      //
      // `unknown` stays a refusal: nobody looked is not "probably fine". And readiness only ever
      // ADDS usability here — it never subtracts, because a row the bucket HAS stays publishable
      // through a transient engine outage (that outage is the advisory WARNING below, and the
      // 503 at run time).
      const bucketHasIt = model.availability === AiModelAvailability.AVAILABLE || model.availability === AiModelAvailability.NOT_APPLICABLE;
      if (bucketHasIt || readiness === 'ready') return null;
      return (
        `it has no staged weights (availability is ${model.availability}) and the last readiness check ` +
        `${readiness === 'unknown' ? 'never measured it' : `reported \`${readiness}\``}; ` +
        'publish is refused until the weights are available.'
      );
    }

    // TASK-890 §3.1 (L10) — a routed row must name what goes ON THE WIRE.
    //
    // Routing was re-pointed off the locator `sourceUri` onto `wireModelId`, and
    // `toTextCandidate` now DROPS a candidate that declares none — so a `cloud-*` /
    // `engine-served` row without one resolves no candidate at all and the agent fails at RUN
    // time with "no usable candidate", which names neither the row nor the missing column. The
    // gate says it at publish instead.
    //
    // `platform-self-host` is deliberately exempt: `wireModelId` is conditionally NOT NULL for
    // CLOUD only, and the seeded self-hosted catalogue legitimately leaves it null for rows a
    // HOPE service loads by path (measured on dev: 23 such rows, none of them bound to a
    // TEXT_GENERATION agent). Refusing them here would refuse publishes that work.
    if (!model.wireModelId?.trim()) {
      return `it declares no wire model id, so routing has nothing to send as the model name for \`${model.provider ?? '(none)'}\`.`;
    }

    // Every remaining class needs the connection plane. An absent collaborator FAILS CLOSED with
    // a named cause — an optimistic pass here is how an agent publishes onto a credential nobody
    // ever configured.
    const provider = model.provider ?? null;
    if (!this.providerConnections || !service || !provider) {
      return 'its provider connection could not be resolved by this service instance.';
    }

    if (providerClass === 'cloud-byo' || providerClass === 'tenant-self-host') {
      // TASK-958 D-3 — a BYO row was DECLARED on a connection, and that connection is
      // the one this publish would spend. Checking the provider's DEFAULT row instead
      // would pass a model whose own (disabled) connection can never serve it, and
      // refuse one declared on a sibling while the default is merely absent.
      const row = await this.connectionBehind(service, provider, tenantId, model);
      if (!row || !row.enabled) {
        return `it is a bring-your-own \`${provider}\` model and this tenant has no ENABLED ${service}/${provider} connection.`;
      }
      if (!hasKeyMaterial(row.encryptedApiKey)) {
        return `it is a bring-your-own \`${provider}\` model and this tenant's ${service}/${provider} connection carries no credential.`;
      }
      return null;
    }

    const connection = await this.providerConnections.resolveConnection(service, provider, tenantId).catch(() => null);
    if (!connection) {
      return `it is served by \`${provider}\` and no enabled ${service}/${provider} provider connection exists at the tenant or platform tier.`;
    }
    if (providerClass === 'cloud-platform' && !hasKeyMaterial(connection.encryptedApiKey)) {
      return `it is served by the cloud provider \`${provider}\` and the resolved ${service}/${provider} connection carries no credential.`;
    }
    // `engine-served`: ENABLED is the whole test — an engine the platform runs brings its own
    // weights and needs no key (`ENGINE_SERVED_PROVIDERS`).
    return null;
  }

  /**
   * §3.12 — ADVISORY. The platform's LAST observation of this model, never a probe: a tenant
   * publishing an agent must not be able to make the gateway call an engine.
   *
   * `unknown` is not a verdict and never produces a finding (cold snapshot, sweep switched off,
   * inventory never ran). `ready` / `loadable` / `credential_missing` say nothing new here —
   * a missing credential is already the ERROR above, and `loadable` only means the first call
   * pays a model load.
   */
  private readinessFindings(model: AiModelEntity, path: string, snapshot: InferenceReadinessSnapshot | null): AgentFinding[] {
    if (!snapshot) return [];
    const verdict = modelReadinessFrom(snapshot, model.id);
    if (verdict.readiness !== 'engine_down' && verdict.readiness !== 'weights_missing') return [];
    return [
      {
        severity: 'WARNING',
        code: 'MODEL_NOT_READY',
        path,
        message:
          `Model \`${model.slug}\` was ${verdict.readiness === 'engine_down' ? 'not answering' : 'missing its weights'} at the last readiness check` +
          `${verdict.checkedAt ? ` (${verdict.checkedAt.toISOString()})` : ''}${verdict.detail ? `: ${verdict.detail}` : ''}. ` +
          'Publishing is allowed — readiness is measured at a moment, not at run time.',
      },
    ];
  }

  /**
   * The instruction's prompt, RESOLVED and ready to freeze — one method for all three forms
   * (TASK-947 OD-2), because the rule they share is the one that matters: a bound template must
   * be APPROVED and the version it pins must exist.
   *
   * | Form | Resolves to |
   * |---|---|
   * | `{ promptTemplateId, promptVersionNumber? }` | `{ source: 'template', … }` — unchanged since TASK-890 |
   * | `{ systemPrompt }` | `{ source: 'inline', content }` — unchanged |
   * | `{ fragments: [...] }` | `{ source: 'composite', join, content: <static projection>, fragments: [...] }` |
   *
   * A composite resolves EVERY fragment and reports EVERY failure, rather than stopping at the
   * first: an author fixing a three-fragment agent one publish attempt at a time is the exact
   * experience the per-fragment `path` exists to avoid. Any failing fragment ⇒ `resolvedPrompt:
   * null`, so publish still fails closed and never freezes a partial composition.
   *
   * `templateVariables` rides along because the rows are already read here: `promptTemplateFindings`
   * needs each template's declarations for the OD-8 conflict check, and reading them a second
   * time would be one more chance for the two reads to disagree.
   */
  private async resolvePrompt(instruction: Record<string, unknown> | undefined): Promise<{
    findings: AgentFinding[];
    resolvedPrompt: ResolvedPrompt;
    templateVariables: FragmentTemplateVariables[];
  }> {
    if (!instruction) return { findings: [], resolvedPrompt: null, templateVariables: [] };

    if (isCompositeInstruction(instruction)) return this.resolveCompositePrompt(instruction);

    const systemPrompt = typeof instruction.systemPrompt === 'string' ? instruction.systemPrompt : undefined;
    const templateId = typeof instruction.promptTemplateId === 'string' ? instruction.promptTemplateId : undefined;
    if (!templateId) {
      return { findings: [], resolvedPrompt: systemPrompt ? { source: 'inline', content: systemPrompt } : null, templateVariables: [] };
    }
    const outcome = await this.resolveTemplateBinding(
      templateId,
      typeof instruction.promptVersionNumber === 'number' ? instruction.promptVersionNumber : null,
      { templateId: 'instruction.promptTemplateId', versionNumber: 'instruction.promptVersionNumber' },
    );
    if (!outcome.resolved) return { findings: outcome.findings, resolvedPrompt: null, templateVariables: [] };
    return {
      findings: outcome.findings,
      resolvedPrompt: {
        source: 'template',
        promptTemplateId: templateId,
        promptVersionNumber: outcome.resolved.versionNumber,
        content: outcome.resolved.content,
        ...frozenDeclarations(outcome.resolved.declarations),
      },
      templateVariables: [{ key: null, path: 'instruction', declarations: outcome.resolved.declarations }],
    };
  }

  /**
   * TASK-947 §4.1 — the composite form. Fragments are resolved in AUTHORED order and the result
   * carries the static projection (OD-3) so a reader that predates this ticket still serves the
   * base prompt rather than nothing.
   *
   * The index in each finding path is the position in `readPromptFragments`'s output. A fragment
   * entry that is not an object is dropped by that reader AND is already a blocking
   * `PROMPT_FRAGMENT_SHAPE` error from the contract, so the two can only disagree on a publish
   * that is refused anyway.
   */
  private async resolveCompositePrompt(instruction: Record<string, unknown>): Promise<{
    findings: AgentFinding[];
    resolvedPrompt: ResolvedPrompt;
    templateVariables: FragmentTemplateVariables[];
  }> {
    const findings: AgentFinding[] = [];
    const templateVariables: FragmentTemplateVariables[] = [];
    const compiled: AgentCompiledPromptFragment[] = [];
    let failed = false;

    for (const fragment of readPromptFragments(instruction)) {
      // R1 #6 — the AUTHORED index, so a path here names the same `instruction.fragments[i]` the
      // contract's `fragmentProblems` names even when a non-object entry was dropped ahead of it.
      const index = fragment.index;
      const at = `instruction.fragments[${index}]`;
      const when = typeof fragment.when === 'string' ? fragment.when : null;

      if (fragment.promptTemplateId === undefined) {
        // An inline fragment travels verbatim. A fragment that binds NEITHER is a blocking
        // `PROMPT_FRAGMENT_SHAPE` error from the contract; nothing is invented for it here.
        if (fragment.systemPrompt === undefined) {
          failed = true;
          continue;
        }
        compiled.push({ key: fragment.key, source: 'inline', content: fragment.systemPrompt, when });
        continue;
      }

      const outcome = await this.resolveTemplateBinding(fragment.promptTemplateId, fragment.promptVersionNumber ?? null, {
        templateId: `${at}.promptTemplateId`,
        versionNumber: `${at}.promptVersionNumber`,
      });
      findings.push(...outcome.findings);
      if (!outcome.resolved) {
        failed = true;
        continue;
      }
      templateVariables.push({ key: fragment.key, path: at, declarations: outcome.resolved.declarations });
      compiled.push({
        key: fragment.key,
        source: 'template',
        promptTemplateId: fragment.promptTemplateId,
        promptVersionNumber: outcome.resolved.versionNumber,
        content: outcome.resolved.content,
        when,
        ...frozenDeclarations(outcome.resolved.declarations),
      });
    }

    if (failed) return { findings, resolvedPrompt: null, templateVariables };
    return {
      findings,
      resolvedPrompt: {
        source: 'composite',
        content: staticProjection(compiled),
        join: PROMPT_COMPOSITION_JOIN,
        fragments: compiled,
      },
      templateVariables,
    };
  }

  /**
   * ONE template binding, resolved: APPROVED status and an existing version (R-7). The caller
   * supplies the PATHS its findings should carry, which is the whole reason this is shared —
   * `instruction.promptTemplateId` and `instruction.fragments[2].promptTemplateId` are the same
   * check reported at two addresses, not two checks.
   */
  private async resolveTemplateBinding(
    templateId: string,
    pinnedVersionNumber: number | null,
    paths: { templateId: string; versionNumber: string },
  ): Promise<{
    findings: AgentFinding[];
    resolved: { versionNumber: number; content: string; declarations: PromptVariableDeclarationDto[] } | null;
  }> {
    const refuse = (code: AgentFinding['code'], path: string, message: string) => ({
      findings: [{ severity: 'ERROR' as const, code, path, message }],
      resolved: null,
    });

    if (!this.promptTemplateRepository || !this.promptVersionRepository) {
      return refuse('TEMPLATE_NOT_FOUND', paths.templateId, 'Prompt templates are not available to this service instance.');
    }
    const template = await this.promptTemplateRepository.findById(templateId).catch(() => null);
    if (!template) {
      return refuse('TEMPLATE_NOT_FOUND', paths.templateId, `Prompt template ${templateId} is not visible to this tenant.`);
    }
    if (template.status !== 'APPROVED') {
      return refuse(
        'TEMPLATE_NOT_APPROVED',
        paths.templateId,
        `Prompt template \`${template.name ?? templateId}\` is ${template.status ?? 'DRAFT'}; an agent instruction must bind an APPROVED template.`,
      );
    }
    const versionNumber = pinnedVersionNumber ?? template.approvedVersionNumber ?? template.currentVersionNumber ?? null;
    const version =
      versionNumber !== null ? await this.promptVersionRepository.findByVersionNumber(templateId, versionNumber).catch(() => null) : null;
    if (!version || versionNumber === null) {
      return refuse(
        'TEMPLATE_VERSION_NOT_FOUND',
        paths.versionNumber,
        `Prompt template ${templateId} has no version ${versionNumber ?? '(unpinned)'}.`,
      );
    }
    return {
      findings: [],
      resolved: {
        versionNumber,
        content: version.content ?? template.content ?? '',
        declarations: parsePromptVariableDeclarations(version.variables ?? template.variables),
      },
    };
  }

  /** What the resolved provider configuration declares it can do — read off the model row for now. TODO(TASK-862). */
  private capabilitiesOf(model: AiModelEntity): AgentProviderCapabilities {
    const meta = asRecord(model.metaData) ?? {};
    const caps = asRecord(meta.capabilities) ?? meta;
    const supported = Array.isArray(caps.supportedGenerationParams) ? (caps.supportedGenerationParams as string[]) : undefined;
    const supportsSsml = typeof caps.supportsSsml === 'boolean' ? caps.supportsSsml : undefined;
    return { supportedGenerationParams: supported, supportsSsml, label: `${model.provider ?? 'local'}/${model.slug}` };
  }

  /**
   * TASK-890 — `compile()` FREEZES two more facts, and freezing is the point (invariant 4: the
   * runtime never re-reads what publish decided).
   *
   * `contextSchema` carries the derived payload schema of the version the agent pinned, so an
   * invocation is validated against the declaration that was in force when the agent was
   * published — a schema published later must not retroactively invalidate a live call, and an
   * earlier one must not silently keep applying.
   *
   * `guardrail` carries the agent's own opt-out decision, so the resolver and every TEXT post can
   * read it without a second lookup and the usage row can attribute it.
   */
  private compile(
    entity: AgentEntity,
    model: AiModelEntity,
    fallbackModels: AiModelEntity[],
    fallbackRows: AgentModelFallbackEntity[],
    resolvedPrompt: ResolvedPrompt,
    contextSchema: AgentCompiledContextSchema | null,
    // TASK-983 R9 — `requiredVariables` rides along as an INTERSECTION, the same way
    // `CompiledModelRef` carries `wireModelId` and `AgentCompiledContextSchema` carries
    // `userIdentity`: the artifact is JSON, the field is additive-optional on
    // `AgentCompiledConfig`, and stating it here keeps the freeze site honest about what it
    // writes without a second declaration to keep in step.
  ): AgentCompiledConfig & { requiredVariables: string[] } {
    const byId = new Map(fallbackModels.map((row) => [row.id, row]));
    const defaults = AGENT_IO_DEFAULTS[entity.task];
    // Built as a variable so the additive `wireModelId` rides along: `AgentCompiledConfig['model']`
    // in `@arcaai/types` declares the four required members and the artifact is JSON.
    const compiledModel: CompiledModelRef = {
      id: model.id,
      slug: model.slug,
      provider: model.provider ?? null,
      taskType: String(model.taskType),
      wireModelId: model.wireModelId ?? null,
    };
    return {
      task: entity.task,
      service: AGENT_TASK_SERVICE[entity.task],
      // TASK-890 F9 — the ROUTED id (`AiModel.wireModelId`) is FROZEN beside the reference, so a
      // published version names what goes on the wire without a second catalogue read, exactly as
      // `resolvedPrompt` freezes the instruction. A version published before this carries none and
      // routes off the live row instead (`wireModelIdOf`) — there is no republish.
      model: compiledModel,
      fallbacks: [...fallbackRows]
        .filter((row) => row.enabled)
        .sort((a, b) => a.priority - b.priority)
        .map((row) => {
          const fallback = byId.get(row.modelId);
          return { priority: row.priority, id: row.modelId, slug: fallback?.slug ?? row.modelId, provider: fallback?.provider ?? null };
        }),
      instruction: asRecord(entity.instruction) ?? null,
      resolvedPrompt,
      parameters: asRecord(stripRetiredAgentGuardrailOptOut(entity.parameters)) ?? {},
      inputSchema: asRecord(entity.inputSchema) ?? (defaults.inputSchema as Record<string, unknown>),
      outputSchema: asRecord(entity.outputSchema) ?? (defaults.outputSchema as Record<string, unknown>),
      tools: (Array.isArray(entity.tools) ? entity.tools : []) as Array<{ mcpServerId: string; toolName: string }>,
      contextSchema,
      // TASK-983 R9 — WHAT AN INVOCATION MUST SUPPLY, frozen with everything else it depends on.
      // Computed here rather than on the read for the same reason `resolvedPrompt` is: the list
      // is a property of the composed instruction as published, and a reader that re-derived it
      // from a template row that has since moved would publish a contract this artifact does not
      // serve. `AgentDtoMapper.toSummary` projects it; a row published before this ticket carries
      // none and is recomputed there from this same artifact.
      requiredVariables: agentRequiredVariables(asRecord(entity.instruction), resolvedPrompt),
    };
  }

  // ============================================================
  // Internals
  // ============================================================

  private requireTenant(): string {
    const tenantId = this.tenantId;
    if (!tenantId) throw new ArgumentInvalidException('Tenant context required');
    return tenantId;
  }

  private viewOf(
    task: AgentTask,
    source: {
      instruction?: unknown;
      parameters?: unknown;
      inputSchema?: unknown;
      outputSchema?: unknown;
      tools?: unknown;
      contextSchemaId?: string | null;
      contextSchemaVersionNumber?: number | null;
    },
  ): AgentConfigView {
    return {
      task,
      // TASK-890 §3.4 — the contract owns "half a reference is not a reference" (a pinned
      // version with no schema id). It can only enforce it if the view CARRIES the pair.
      contextSchemaId: source.contextSchemaId ?? null,
      contextSchemaVersionNumber: source.contextSchemaVersionNumber ?? null,
      instruction: asRecord(source.instruction) ?? null,
      parameters: asRecord(stripRetiredAgentGuardrailOptOut(source.parameters)) ?? null,
      inputSchema: asRecord(source.inputSchema) ?? null,
      outputSchema: asRecord(source.outputSchema) ?? null,
      tools: Array.isArray(source.tools) ? source.tools : null,
    };
  }

  private throwIfBlocking(findings: readonly AgentFinding[], message: string): void {
    const blocking = findings.filter((finding) => finding.severity === 'ERROR');
    if (blocking.length === 0) return;
    throw new BadRequestException({ message, code: blocking[0].code, findings });
  }

  /** A row visible to the tenant (own or SYSTEM); 404 otherwise. */
  private async loadVisible(id: string): Promise<AgentEntity> {
    const tenantId = this.requireTenant();
    const entity = await this.agentRepository.findByIdVisible(id, tenantId);
    if (!entity) throw new NotFoundException('Agent not found');
    return entity;
  }

  /** 404-over-403: a foreign row — and a SYSTEM row, for a write — is indistinguishable from a missing one. */
  private async loadOwned(id: string): Promise<AgentEntity> {
    const tenantId = this.requireTenant();
    const entity = await this.agentRepository.findByIdVisible(id, tenantId);
    if (!entity || entity.tenantId !== tenantId) throw new NotFoundException('Agent not found');
    return entity;
  }

  private assertMutable(entity: AgentEntity): void {
    if (PUBLISHED_OR_DEPRECATED.has(entity.status)) {
      throw new BadRequestException(`Agent ${entity.id} is ${entity.status} and can no longer be edited. Branch a new version instead.`);
    }
  }

  private async loadModel(modelId: string, tenantId: string): Promise<AiModelEntity | null> {
    const model = await this.aiModelRepository.findById(modelId).catch(() => null);
    if (!model) return null;
    return model.tenantId === tenantId || model.tenantId === SYSTEM_TENANT_ID ? model : null;
  }

  private async loadModelOrThrow(modelId: string, tenantId: string): Promise<AiModelEntity> {
    const model = await this.loadModel(modelId, tenantId);
    if (!model) throw new BadRequestException({ message: `Unknown modelId '${modelId}'.`, code: 'MODEL_NOT_FOUND' });
    return model;
  }

  private async loadFallbackModelsOrThrow(modelIds: readonly string[], tenantId: string): Promise<AiModelEntity[]> {
    const models: AiModelEntity[] = [];
    for (const modelId of modelIds) models.push(await this.loadModelOrThrow(modelId, tenantId));
    return models;
  }

  /**
   * TASK-1087 — the request's ordered chain as `{ modelId, enabled }[]`, or `undefined` when the
   * request names no chain. `fallbacks` is the contract; `fallbackModelIds` is the deprecated
   * one-release alias (every entry enabled). Sending both is ambiguous, so it is a 400.
   */
  private fallbackEntriesOf(dto: {
    fallbacks?: readonly { modelId: string; enabled?: boolean }[];
    fallbackModelIds?: readonly string[];
  }): { modelId: string; enabled: boolean }[] | undefined {
    if (dto.fallbacks !== undefined && dto.fallbackModelIds !== undefined) {
      throw new BadRequestException({
        message: 'Send either `fallbacks` or the deprecated `fallbackModelIds`, not both.',
        code: 'FALLBACKS_AMBIGUOUS',
      });
    }
    if (dto.fallbacks !== undefined) return dto.fallbacks.map((entry) => ({ modelId: entry.modelId, enabled: entry.enabled !== false }));
    if (dto.fallbackModelIds !== undefined) return dto.fallbackModelIds.map((modelId) => ({ modelId, enabled: true }));
    return undefined;
  }

  private async writeFallbacks(agent: AgentEntity, models: readonly { id: string }[], tx: unknown, enabled: readonly boolean[] = []): Promise<void> {
    for (const [priority, model] of models.entries()) {
      const link = AgentModelFallbackFactory.CreateAgentModelFallback({
        tenantId: agent.tenantId,
        agentId: agent.id,
        priority,
        modelId: model.id,
        enabled: enabled[priority] ?? true,
        createdBy: this.requestUserId ?? undefined,
      });
      link.validate();
      await this.fallbackRepository.create(link, tx);
    }
  }

  /** Returns the version that STOPPED serving, or `null` when nothing was demoted — `activate` names it in its event. */
  private async demoteExistingActive(tenantId: string, slug: string, exceptId: string): Promise<AgentEntity | null> {
    const current = await this.agentRepository.findOwnActiveBySlug(tenantId, slug);
    if (!current || current.id === exceptId) return null;
    current.isActive = false;
    current.updatedBy = this.requestUserId ?? undefined;
    await this.agentRepository.update(current.id, current);
    return current;
  }

  /**
   * TASK-965 — what each of the tenant's slugs SERVES, in one read.
   *
   * `tenantDefault` is the UNQUALIFIED tenant-tier row, because that is the one the cascade
   * resolves for a request that names no department and no tags — a tag-qualified tenant row is
   * an opinion about SOME requests and is counted as a selector instead. Departments are counted
   * by `scopeId`, so two tiers of the same department never count twice. SYSTEM rows are the
   * reference set, not a tier (OD-M), so they are filtered out here exactly as the cascade
   * ignores them.
   */
  private async assignmentSummaries(tenantId: string): Promise<Map<string, AgentLineageAssignmentResponse>> {
    const summaries = new Map<string, AgentLineageAssignmentResponse>();
    if (!this.assignmentRepository) return summaries;

    const departmentsBySlug = new Map<string, Set<string>>();
    const rows = await this.assignmentRepository.findAllVisible(tenantId);
    for (const row of rows) {
      if (row.tenantId !== tenantId) continue;
      const summary = summaries.get(row.agentSlug) ?? { ...NO_ASSIGNMENT };
      if (row.selectorKey) {
        summary.selectorCount += 1;
      } else if (row.scope === PipelinePolicyScope.TENANT) {
        summary.tenantDefault = true;
      }
      if (row.scope === PipelinePolicyScope.DEPARTMENT && row.scopeId) {
        const departments = departmentsBySlug.get(row.agentSlug) ?? new Set<string>();
        departments.add(row.scopeId);
        departmentsBySlug.set(row.agentSlug, departments);
      }
      summaries.set(row.agentSlug, summary);
    }
    for (const [slug, departments] of departmentsBySlug) {
      const summary = summaries.get(slug);
      if (summary) summary.departmentCount = departments.size;
    }
    return summaries;
  }

  private async tenantDefaultSlugs(tenantId: string, tasks: readonly AgentTask[]): Promise<Map<AgentTask, string | null>> {
    const defaults = new Map<AgentTask, string | null>();
    if (!this.assignments) return defaults;
    for (const task of tasks) {
      const resolved = await this.assignments.resolve(tenantId, task, null);
      defaults.set(task, resolved.agentSlug);
    }
    return defaults;
  }

  private async modelSlugMap(tasks: readonly AgentTask[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const task of new Set(tasks)) {
      const taskType = AGENT_TASK_MODEL_TASK_TYPE[task] as ModelTaskType;
      const models = await this.aiModelRepository.findByTaskTypeSharedRead(taskType).catch(() => [] as AiModelEntity[]);
      for (const model of models) map.set(model.id, model.slug);
    }
    return map;
  }

  private async respond(entity: AgentEntity): Promise<AgentResponse> {
    const fallbacks = await this.fallbackRepository.findByAgentId(entity.id);
    const slugs = await this.modelSlugMap([entity.task]);
    return AgentDtoMapper.toResponse(entity, fallbacks, slugs);
  }

  private async respondMany(entities: AgentEntity[]): Promise<AgentResponse[]> {
    const slugs = await this.modelSlugMap(entities.map((entity) => entity.task));
    const out: AgentResponse[] = [];
    for (const entity of entities) {
      const fallbacks = await this.fallbackRepository.findByAgentId(entity.id);
      out.push(AgentDtoMapper.toResponse(entity, fallbacks, slugs));
    }
    return out;
  }
}

function toModelView(model: AiModelEntity): AgentModelView {
  return { slug: model.slug, taskType: String(model.taskType), provider: model.provider ?? undefined };
}

function checksumOf(compiled: AgentCompiledConfig): string {
  return `sha256:${createHash('sha256').update(canonicalJson(compiled)).digest('hex')}`;
}
