import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { assertExpectedVersion } from '../../common/assertExpectedVersion';
import { platformTaskVerdict } from '../ai-model/platform-task-gate';
import { ClsService } from 'nestjs-cls';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  CoreDatabaseService,
  HARNESS_POLICY_DEFAULTS,
  HarnessPolicyChangeFactory,
  HarnessPolicyChangeRepository,
  HarnessPolicyEntity,
  HarnessPolicyFactory,
  HarnessPolicyRepository,
  JsonValue,
  McpServerRepository,
  SYSTEM_TENANT_ID,
  ResourceType,
  SysEventType,
} from '@arcaai/domains';
import { IActiveUserContext } from '../../interfaces';
import { NotFoundException } from '@nestjs/common';
import { IAiRoutingPolicyService } from '../ai-routing-policy/IAiRoutingPolicyService';
import { TaskSelectionVetoedError } from '../ai-routing-policy/task-selection-veto';
import { PLATFORM_DEFAULTS_OFF_REASON, PlatformDefaultsOffException } from '../agent/platform-defaults-off.exception';
import { TextAgentResolverService } from '../agent/text-agent-resolver.service';
import type { InferenceRetryLane, ResolvedAgentProviderOverride } from '@arcaai/types';
import type { ResolvedTextFallback } from '../agent/text-generation-spec';
import { SecretsService } from '../baseServices/_meta/secrets';
import { McpServerDtoMapper } from '../mcp-server/mcp-server.dto.mapper';
import { ActionConfirmationService } from '../settings-registry/action-confirmation.service';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import { AGENTIC_CONTEXT_KEY_PREFIX } from '../settings-registry/descriptors/agentic-context.descriptors';
import type { McpServerResponse } from '../mcp-server/dto';
import { HarnessPolicyResponse, HarnessPolicySource, UpdateHarnessPolicyRequest } from './dto';
import { CONSULTATION_AUTO_CLOSE_KEY, resolveAutoClosePolicy } from '../settings-registry/descriptors/consultation-lifecycle.descriptors';

/**
 * The TEXT routing tasks callers name:
 *  - `live` → the live-documentation delta summariser.
 *  - `finalize` → the final/comprehensive summary generator.
 *  - `test` → the tenant-admin prompt-template test bench.
 *
 * TASK-876 made this INFORMATIONAL — the task was declared, then used only inside error
 * strings while the body resolved `{ tenantId, departmentId }` with no task at all. TASK-891
 * makes it SELECT again, because one agent cannot hold two reasoning postures and the two
 * phases need opposite ones: measured on `gemma-4-e2b-it-qat`, an unset `reasoning_effort`
 * costs 5168 ms / 184 reasoning tokens where `minimal` costs 1237 ms / 30, against a live
 * flush budget of 20 s for a JSON-shaped note.
 *
 * Selection is still the tenant's assigned TEXT_GENERATION agent through
 * `TextAgentResolverService`; the task simply rides along as a `phase:` SELECTOR TAG, so the
 * tier can hold a qualified row beside its unqualified one. A workflow that wants a specific
 * agent per node still binds a `core.agent` with an explicit `agentRef`, which bypasses the
 * cascade entirely. Callers also keep stamping the task as telemetry (`task_key`).
 */
export type TextRoutingTask = 'live' | 'finalize' | 'test';

/**
 * What a text SELECTION is: the endpoint to call, plus the generation block the agent that was
 * selected actually authored.
 *
 * `generation` closes TASK-891's other half. The task became a real selector (above), and the
 * live-tier agent is seeded with `parameters.generation.reasoning = { enabled: false }` — but
 * this method returned `{ provider, model }` alone, so the block was resolved during the cascade
 * and then DISCARDED. Every assigned-agent caller therefore passed nothing as `generation` to
 * `TextRequestEnrichmentService.applyTextRuntimeProfile`, and the agent's posture was selected
 * and inert. Measured on `gemma-4-e2b-it-qat`: `reasoning_effort` unset costs 5168 ms / 184
 * reasoning tokens where `minimal` costs 1237 ms / 30, against a 20 s live-flush budget.
 *
 * Two properties are load-bearing:
 *
 *   - IT IS THE BLOCK VERBATIM, not a reasoning-shaped extract. This is the same value
 *     `callTextCandidate` builds for a `core.agent` node and the same argument
 *     `applyTextRuntimeProfile` takes, so both live paths speak one shape and a future
 *     ride-along on `parameters.generation.*` needs no change here.
 *   - IT IS OPTIONAL, AND ABSENT WHEN UNAUTHORED. Selection is `failMode: closed` and has
 *     callers well outside this seam (`dna-writing-style.processor.ts`, the finalize
 *     processors, the TEXT proxy and compat controller); an agent with no opinion must yield
 *     exactly the shape they already destructure, with no `generation: undefined` key to be
 *     spread onto a wire by accident.
 *
 * What the caller then DOES with it stays the caller's decision: the assigned-agent live path
 * reads only the reasoning posture from it and keeps its own token budget.
 */
export interface TextSelection {
  provider: string;
  model: string;
  /** `AiModel.deploymentKind` of the serving row, for the egress `provider_locality` stamp. */
  deploymentKind?: string;
  /** `parameters.generation` of the agent that served, when it authored one. */
  generation?: Record<string, unknown>;
  /** TASK-1050 — the slug of the agent that serves, for the guardrail evaluation's `agent_slug`. */
  agentSlug?: string;
  /** TASK-1150 — which candidate of the chain this is. Absent on the primary selection. */
  candidateKind?: string;
  /**
   * TASK-1150 — THIS candidate's own credential, so a chain never spends another row's key. It holds
   * key material: forward it on the `/generate` body and nowhere else, never into a log or a response.
   */
  providerOverride?: ResolvedAgentProviderOverride;
}

/** TASK-1150 — the walk a caller that is not holding the spec makes: the candidates, and its budget. */
export interface TextFallbackWalk {
  selections: TextSelection[];
  /** TASK-1169 AC-21 — the tenant's switch left the platform default out; a walk that runs out says so. */
  platformDefaultsOff?: true;
  /** The `inference.retry.*` lane of the task walked; absent when the settings could not be read. */
  retry?: InferenceRetryLane;
}

/**
 * The authored `parameters.generation` of a resolved candidate, or `undefined` when it has none
 * to state. Lenient by design — this runs on the live flush path, where a malformed block must
 * degrade to "no opinion" rather than fail a consultation over a hyper-parameter (the same
 * posture `readAgentReasoning` takes one layer down).
 */
function generationOf(candidate: { parameters?: Record<string, unknown> }): Record<string, unknown> | undefined {
  const generation = candidate.parameters?.generation;
  return typeof generation === 'object' && generation !== null && !Array.isArray(generation) ? (generation as Record<string, unknown>) : undefined;
}

/** TASK-1050 — `{ agentSlug }` of a resolved candidate, or nothing when it names no agent. */
function agentSlugOf(candidate: { agent?: { slug?: string } }): { agentSlug?: string } {
  const slug = candidate.agent?.slug;
  return typeof slug === 'string' && slug.length > 0 ? { agentSlug: slug } : {};
}

/**
 * The reserved selector KEY the routing task travels as (TASK-884 grammar: lower-case
 * `key:value`, compared by equality everywhere).
 *
 * `phase`, not `task`: the agent vocabulary already spends `task:` on the SERVICE
 * (`task:llm` / `task:stt` / `task:tts`, seeded on every platform agent), and `tier:` on the
 * provenance (`tier:platform-default`). Reusing either would put two meanings behind one key
 * and make the facet unfilterable — the precise drift the pair grammar exists to prevent.
 */
export const TEXT_PHASE_TAG_KEY = 'phase';

/**
 * The routing task as cascade selector tags. The VALUE is the `TextRoutingTask` literal
 * verbatim, so there is no translation table to drift: a new routing task is a new phase tag
 * by construction.
 *
 * A tenant that has authored no qualified row is unaffected — `agentTagsSatisfy` treats an
 * empty selector as matching everything, so the tier's unqualified row still answers every
 * phase. That is what keeps this change invisible to every tenant provisioned before it.
 */
export function textPhaseSelectorTags(task: TextRoutingTask): string[] {
  return [`${TEXT_PHASE_TAG_KEY}:${task}`];
}

/**
 * The SYSTEM-only routing-policy task key that selects the harness
 * LLM-as-judge. SUPER_ADMIN-managed (the `harness.` prefix is super-admin-only
 * in `SUPER_ADMIN_ONLY_TASK_PREFIXES`, `ai-routing-policy/constants.ts`);
 * tenants can only USE the platform default, so `resolveDefault` is pinned to
 * the SYSTEM tier (`systemOnly`) regardless of tenant.
 */
const JUDGE_TASK_KEY = 'harness.judge';

/** The `harness.judge` election as the harness consumes it; all-null = no usable election. */
interface JudgeSelection {
  judgeProvider: string | null;
  judgeModel: string | null;
  /** TASK-1188 J2 — the elected model's deployment kind; the harness derives judge locality from it. */
  judgeDeploymentKind: string | null;
}
const NO_JUDGE: JudgeSelection = { judgeProvider: null, judgeModel: null, judgeDeploymentKind: null };

/**
 * map an `AiModel.provider` to a harness `JudgeProvider` value.
 * LM Studio is served over the OpenAI-compatible wire, so it maps to
 * `openai_compat` (the harness JudgeProvider enum has no `lm-studio` member).
 * Every other provider the judge supports already matches its enum value
 * (`ollama` / `vllm` / `llama-cpp` / `azure` / `bedrock`), so it passes through.
 * Mirrors the `azure → azure-openai` alias `resolveTextSelection` applies.
 */
function toJudgeProvider(provider: string): string {
  return provider === 'lm-studio' ? 'openai_compat' : provider;
}

/** Ciphertext payloads threaded into the change factory. */
interface EncryptedChangePayloads {
  encryptedBeforeJson: Buffer | null;
  encryptedAfterJson: Buffer | null;
  keyVersion: number | null;
}

/**
 * The runtime knobs the clinical loop reads. Decoupled from the entity (whose
 * getters are non-enumerable) and from the DTO (sparse) so merge / snapshot /
 * apply operate on a single, fully-populated value shape.
 *
 * Includes the seven agentic loop knobs. They are NULLABLE
 * overrides: null ⇒ the harness env/code default applies (per-field
 * fallthrough), so the harness only overrides a runtime default when the policy
 * carries an explicit non-null value.
 */
export interface HarnessPolicyKnobs {
  entityFaithfulnessThreshold: number;
  coverageThreshold: number;
  citationPresenceThreshold: number;
  numericDoseThreshold: number;
  groundednessThreshold: number;
  safetyEnabled: boolean;
  phiEnabled: boolean;
  phiFailClosed: boolean;
  maxRegen: number;
  gateSlaSeconds: number;
  gateEscalationSeconds: number;
  toolAllowlist: string[] | null;
  // agentic loop knobs (null ⇒ harness env/code default).
  optimisticDeliveryEnabled: boolean | null;
  atomicFactEnabled: boolean | null;
  retrievalEnabled: boolean | null;
  warmStartEnabled: boolean | null;
  nerPriorsEnabled: boolean | null;
  maxEditReruns: number | null;
  regenFeedbackEnabled: boolean | null;
  /**
   * Master gate for the MCP external-tools path. `null ⇒ no opinion`, which
   * widens to the SYSTEM default and, absent that too, means OFF — so the
   * feature stays dormant until it is explicitly flipped AND the referenced
   * `McpServer.enabled` is true.
   *
   * PER-TENANT since OD-11 (2026-09-01): a tenant admin sets it on its own
   * policy row and that value wins; SYSTEM supplies the platform default for
   * tenants with no opinion.
   *
   * This existed on the entity (and therefore in `KNOB_KEYS`, which derives from
   * `HARNESS_POLICY_DEFAULTS`) but was missing from this interface, from
   * `entityToKnobs`, and from the DTOs — so it could never be patched or read,
   * and the harness's `mcp_tools_enabled` was permanently None.
   */
  mcpToolsEnabled: boolean | null;
}

/**
 * Agentic knobs AND the guardrail/PHI on-off switches are SUPER_ADMIN /
 * SYSTEM-only. Tenant admins may patch clinical THRESHOLDS (faithfulness,
 * coverage, numeric-dose, …) ONLY — they must not set agentic loop knobs or
 * turn the safety and PHI gates off for their tenant. (The `textProvider` /
 * `textModel` selection columns that used to head this list were dropped by
 * TASK-881 — selection is the assigned TEXT_GENERATION agent, not a policy knob.)
 *
 * Includes `safetyEnabled`/`phiEnabled`/`phiFailClosed`:
 * guardrail and NLP are controlled by super admins only. Because this list
 * also drives the SYSTEM overlay in `getEffectivePolicy`, pre-existing tenant
 * rows carrying those three are neutralised at READ time (values are ignored,
 * not deleted — removing a key here restores the tenant row's effect).
 */
const SUPER_ADMIN_ONLY_POLICY_KEYS = [
  'optimisticDeliveryEnabled',
  'atomicFactEnabled',
  'retrievalEnabled',
  'warmStartEnabled',
  'nerPriorsEnabled',
  'maxEditReruns',
  'regenFeedbackEnabled',
  'safetyEnabled',
  'phiEnabled',
  'phiFailClosed',
  // NOTE: `mcpToolsEnabled` used to live here. OWNER DECISION **OD-11**
  // (2026-09-01) makes MCP tools PER-TENANT, so it resolves on the standard
  // tenant → SYSTEM cascade instead (see TENANT_INHERITS_ON_NULL_KEYS below).
  // A platform-wide emergency kill-switch may sit ABOVE it, but this list is
  // not that switch — membership here means "SYSTEM always wins", which is
  // exactly the semantics OD-11 removed.
] as const satisfies readonly (keyof HarnessPolicyKnobs)[];

/**
 * Nullable knobs a tenant may own, where `null` means **"no opinion"** rather
 * than "off" — so the tenant row widens to the SYSTEM default on ABSENCE, which
 * is the two-tier cascade every other config surface uses
 * (`09-infrastructure-devops.md` §Tenant-first resolution).
 *
 * Why this is not merely tidy: a tenant policy row is created on the first edit
 * of ANY knob (a clinical threshold, say). Without null-widening, that unrelated
 * edit would freeze `mcpToolsEnabled` at `null` ⇒ OFF for the tenant, silently
 * revoking a platform default it had been inheriting. The tenant would have
 * disabled MCP by editing a faithfulness threshold.
 */
const TENANT_INHERITS_ON_NULL_KEYS = ['mcpToolsEnabled'] as const satisfies readonly (keyof HarnessPolicyKnobs)[];

const KNOB_KEYS = Object.keys(HARNESS_POLICY_DEFAULTS) as (keyof HarnessPolicyKnobs)[];

/** Read the knob values off a hydrated entity (getters are not enumerable). */
function entityToKnobs(e: HarnessPolicyEntity): HarnessPolicyKnobs {
  return {
    entityFaithfulnessThreshold: e.entityFaithfulnessThreshold,
    coverageThreshold: e.coverageThreshold,
    citationPresenceThreshold: e.citationPresenceThreshold,
    numericDoseThreshold: e.numericDoseThreshold,
    groundednessThreshold: e.groundednessThreshold,
    safetyEnabled: e.safetyEnabled,
    phiEnabled: e.phiEnabled,
    phiFailClosed: e.phiFailClosed,
    maxRegen: e.maxRegen,
    gateSlaSeconds: e.gateSlaSeconds,
    gateEscalationSeconds: e.gateEscalationSeconds,
    toolAllowlist: (e.toolAllowlist as string[] | null) ?? null,
    optimisticDeliveryEnabled: e.optimisticDeliveryEnabled ?? null,
    atomicFactEnabled: e.atomicFactEnabled ?? null,
    retrievalEnabled: e.retrievalEnabled ?? null,
    warmStartEnabled: e.warmStartEnabled ?? null,
    nerPriorsEnabled: e.nerPriorsEnabled ?? null,
    maxEditReruns: e.maxEditReruns ?? null,
    regenFeedbackEnabled: e.regenFeedbackEnabled ?? null,
    // The line whose absence silently dropped the MCP gate from
    // every response built off a policy row.
    mcpToolsEnabled: e.mcpToolsEnabled ?? null,
  };
}

/** Sparse-patch merge: take the DTO value when present, else the base value. */
function mergeKnobs(base: HarnessPolicyKnobs, dto: UpdateHarnessPolicyRequest): HarnessPolicyKnobs {
  const out = { ...base };
  for (const key of KNOB_KEYS) {
    const patched = (dto as Record<string, unknown>)[key];
    if (patched !== undefined) {
      (out as Record<string, unknown>)[key] = patched;
    }
  }
  return out;
}

/** Apply only the DTO's supplied knobs onto an entity (drives change tracking). */
function applyKnobsToEntity(entity: HarnessPolicyEntity, dto: UpdateHarnessPolicyRequest): void {
  for (const key of KNOB_KEYS) {
    const patched = (dto as Record<string, unknown>)[key];
    if (patched !== undefined) {
      // Bracket assignment invokes the entity's prototype setter, so each write
      // is recorded via `setProperty` (only real value changes mark the row dirty).
      (entity as unknown as Record<string, unknown>)[key] = patched;
    }
  }
}

/**
 * HarnessPolicyService — DB-backed, editable runtime policy
 * that drives the clinical documentation loop.
 *
 *  - `getEffectivePolicy` resolves the tenant's own row, else the SYSTEM-tenant
 *    GLOBAL-DEFAULT, else the harness code defaults ("tenant OVERRIDES global").
 *  - `updatePolicy` edits the calling tenant's row (creating it on first edit
 *    from the inherited default), under optimistic-concurrency CAS, and appends
 *    a before/after `HarnessPolicyChange` WORM record in the SAME transaction.
 *  - `updateGlobalDefault` does the same against the SYSTEM-tenant row
 *    (platform-only; the controller gates it with a GLOBAL `manage` ability).
 *
 * The policy write + the WORM change-append are wrapped in a single interactive
 * transaction (mirrors `PromptManagementService`) so an edit is never recorded
 * without its audit row and vice versa.
 */
@Injectable()
export class HarnessPolicyService {
  private readonly logger = new Logger(HarnessPolicyService.name);

  constructor(
    private readonly policyRepository: HarnessPolicyRepository,
    private readonly policyChangeRepository: HarnessPolicyChangeRepository,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    private readonly clsService: ClsService<IActiveUserContext>,
    // Optional so fixtures keep their 4-arg construction and
    // non-Vault deployments degrade to plaintext WORM change rows.
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // optional so existing fixtures keep their 4/5-arg construction. Serves ONLY the
    // SYSTEM-only `harness.judge` routing election (TASK-881: `resolveDefault` directly, the
    // `AiTaskDefault` facade is gone) — text selection is the assigned TEXT_GENERATION agent
    // (`textAgents`, below).
    @Optional() @Inject(IAiRoutingPolicyService) private readonly routingPolicies?: IAiRoutingPolicyService,
    // The SYSTEM-shared MCP registry the worker resolves tool
    // calls against. Optional + trailing so existing fixtures keep their arity;
    // absent ⇒ `mcpServers: []`, i.e. nothing callable (the safe default).
    @Optional() @Inject(McpServerRepository) private readonly mcpServerRepository?: McpServerRepository,
    // Settings-registry read facade for the per-run token budget.
    // Optional + trailing; absent ⇒ null budget ⇒ the harness stays unbounded.
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: EffectiveSettingsService,
    // TASK-876 — the ONE text selection seam: the tenant's assigned TEXT_GENERATION agent.
    // Optional + trailing so existing fixtures keep their arity; absent ⇒ `resolveTextSelection`
    // FAILS CLOSED (selection is `failMode: closed`), never a substituted model.
    @Optional() @Inject(TextAgentResolverService) private readonly textAgents?: TextAgentResolverService,
    // TASK-1057 — the platform reason policy for `harnessPolicy.update`. Optional + trailing so
    // fixtures keep their arity; absent ⇒ no policy is consulted.
    @Optional() @Inject(ActionConfirmationService) private readonly confirmations?: ActionConfirmationService,
    // TASK-1057 — carries the confirmation stamp into the audit log. Optional + trailing.
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  /**
   * Per-run token budget from `agentic.context.tokenBudget.perRun`.
   *
   * The budget lives in the settings registry (the control plane a super admin
   * edits), not on `HarnessPolicy` — but the harness only fetches ONE document at
   * workflow start, so it is served here rather than adding a second round trip
   * from the worker. Null when unresolvable ⇒ the workflow keeps its snapshotted
   * default of 0 (unbounded), i.e. pre-B4 behaviour.
   */
  private async resolveTokenBudgetPerRun(tenantId: string): Promise<number | null> {
    if (!this.effectiveSettings) return null;
    try {
      const result = await this.effectiveSettings.resolveEffective(`${AGENTIC_CONTEXT_KEY_PREFIX}tokenBudget.perRun`, { tenantId });
      const parsed = Number(result.value);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
    } catch (error) {
      this.logger.warn({
        message: 'agentic.context.tokenBudget.perRun lookup failed — the harness will use its unbounded default',
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * `consultation.autoClose.idleMinutes` (tenant → SYSTEM → 12 h) in SECONDS, for the clinician
   * gate: the gate waits as long as the consultation may sit untouched.
   *
   * `open-to-default`: a settings-backend failure or an unusable stored value serves the platform's
   * code default rather than the policy row's historical 24 h. `null` only when no settings graph
   * is wired (positional fixtures).
   */
  private async resolveGateSlaSeconds(tenantId: string): Promise<number | null> {
    if (!this.effectiveSettings) return null;
    let value: unknown;
    try {
      value = (await this.effectiveSettings.resolveEffective(CONSULTATION_AUTO_CLOSE_KEY, { tenantId })).value;
    } catch (error) {
      this.logger.warn({
        message: 'consultation.autoClose lookup failed — the clinician gate uses the platform code default',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return resolveAutoClosePolicy(value).idleMinutes * 60;
  }

  /**
   * Enabled SYSTEM-shared MCP servers, in the shape `McpServerConfig.from_api`
   * parses.
   *
   * `fetch_policy` on the harness side reads `mcpServers` straight off this
   * response — its `models.py` parser was written for exactly this payload and
   * had been receiving `[]` forever because nothing ever populated it.
   *
   * Best-effort by design: a registry read failure yields an empty list rather
   * than sinking the whole effective-policy read (mirrors `resolveTextSelection`
   * and `resolveJudgeSelection`). An empty list simply means nothing is callable.
   */
  private async resolveMcpServers(tenantId: string): Promise<McpServerResponse[]> {
    if (!this.mcpServerRepository) return [];
    try {
      // OD-7: tenant admins register their OWN connectors, so the worker must
      // receive the tenant's rows ALONGSIDE the SYSTEM-shared registry. This is
      // a UNION (a registry), not the override cascade the knobs use — the
      // shared platform servers stay available to every tenant. Scoping to
      // [tenant, SYSTEM] keeps the two-tier boundary: no other customer's rows.
      const scope = tenantId === SYSTEM_TENANT_ID ? [SYSTEM_TENANT_ID] : [tenantId, SYSTEM_TENANT_ID];
      const rows = await this.mcpServerRepository.findAll({ where: { tenantId: { in: scope } } } as never);
      return (rows ?? []).filter((entity) => entity.enabled).map((entity) => McpServerDtoMapper.toResponse(entity));
    } catch (error) {
      this.logger.warn({
        message: 'MCP server registry lookup failed — effective policy will carry no callable servers',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Best-effort encrypt the before/after policy snapshots so
   * the WORM `HarnessPolicyChange` row stores ciphertext (+ a redaction sentinel
   * in the plaintext JSONB). Done OUTSIDE the change transaction (the Vault
   * round-trip must not hold a DB connection open). Returns null when there is no
   * SecretsService or Vault errors — the change is then written in plaintext.
   */
  private async encryptChangePayloads(before: JsonValue | null, after: JsonValue): Promise<EncryptedChangePayloads | null> {
    if (!this.secretsService) return null;
    try {
      return await this.policyChangeRepository.encryptPayloads(this.secretsService, before, after);
    } catch (error) {
      this.logger.warn({
        message: 'HarnessPolicyChange payload encryption failed — writing plaintext change row',
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private get callerTenantId(): string | null {
    return this.clsService.get('tenantId') || null;
  }

  private get callerUserId(): string | null {
    return this.clsService.get('user')?.id ?? null;
  }

  /**
   * The effective policy for a tenant (own row → system default → code default).
   * `tenantId` defaults to the CLS tenant; the worker-facing internal endpoint
   * passes it explicitly.
   *
   * `opts.consultationId` NO LONGER SELECTS ANYTHING ( / OD-12). It used
   * to layer the consultation's department default `DepartmentAgent.harnessOverrides`
   * on top of the resolved policy — an overlay that ran on EVERY return path.
   * The owner decision was to RETIRE that tier outright rather than repoint it:
   * a per-agent override tier has no successor in the workflow substrate, where
   * a node's safety envelope is the node's own config and the tenant's harness
   * policy is the tenant's. Resolution is therefore back to
   * `code default → SYSTEM → tenant`, and `overridesSource` is gone with it.
   *
   * The PARAMETER is retained because `harness-internal.controller.ts` threads it
   * from a wire route the Temporal worker calls, and that controller is not this
   * ticket's to edit. Removing the query param is a follow-on for whoever owns
   * that module; nothing reads it here.
   *
   * TASK-876: the tenant's ASSIGNED TEXT_GENERATION agent (`resolveTextSelection`) overlays
   * `textProvider`/`textModel` on whichever policy row wins — the Python interpreter nodes
   * (`generate.text`, `consultation.realtimeSummary`, the Lane N judgements) read their selection
   * off exactly these two fields.
   *
   * The overlay is UNCONDITIONAL. It used to be gated on `opts.taskKey`, and that gate was a
   * live selection hole: `AgentAssignment`'s key is `(scope, scopeId, task)` — it carries NO role
   * dimension — so a task key never chose WHICH agent serves, while the DURABLE lane
   * (`activities.fetch_policy` → `workflows.py`, which sends no task key) kept reading the
   * RETIRED `HarnessPolicy.textProvider/textModel` columns straight into `GenerateInput`.
   *
   * FAIL-CLOSED: when no agent is assigned at any tier both fields are NULLED and the miss is
   * logged as a configuration error, so the node degrades `no_text_selection` — the legacy
   * columns are never served as a selection again.
   *
   * EVERY field of `_opts` is now inert — hence the underscore. `consultationId` stopped
   * selecting with the retired per-agent overlay, `taskKey` with the gate above.
   * with the node `llmBinding`. The parameter survives because
   * `harness-internal.controller.ts` threads all three from a wire route this ticket does not
   * own; removing the query parameters is a follow-on for that module.
   */
  async getEffectivePolicy(
    tenantId?: string,
    /** @deprecated TASK-876 — every field is accepted for the wire and consulted by nothing. */
    _opts?: { consultationId?: string; taskKey?: string },
  ): Promise<HarnessPolicyResponse> {
    const tid = tenantId ?? this.callerTenantId;
    if (!tid) throw new BadRequestException('Tenant ID is required');
    const taskSelection = await this.resolveTextSelectionOrNull(tid);
    const applyTaskSelection = (resp: HarnessPolicyResponse): HarnessPolicyResponse => {
      resp.textProvider = taskSelection?.provider ?? null;
      resp.textModel = taskSelection?.model ?? null;
      return resp;
    };

    // the judge provider/model come from the SYSTEM-only
    // `harness.judge` routing election, independent of which policy row wins. Resolve
    // once and overlay onto whichever response we return (mirrors the SYSTEM
    // selection-knob overlay below). Null when unconfigured ⇒ the harness falls
    // back to its env/code judge default.
    const judge = await this.resolveJudgeSelection(tid);
    // The MCP registry is independent of which policy row wins, so resolve it
    // once and overlay onto every return path below (same pattern as the judge
    // selection above). Scoped to [tenant, SYSTEM] since OD-7 (tenant-owned
    // connectors), not SYSTEM alone.
    const [mcpServers, tokenBudgetPerRun, derivedGateSlaSeconds] = await Promise.all([
      this.resolveMcpServers(tid),
      this.resolveTokenBudgetPerRun(tid),
      this.resolveGateSlaSeconds(tid),
    ]);
    // The clinician gate SLA is how long the consultation may sit untouched: the tenant's (or
    // platform's) `consultation.autoClose.idleMinutes`, and its first breach is recorded as an
    // escalation only (closing belongs to the auto-close sweep). `null` only without a settings
    // graph (fixtures): the row stands.
    const applyCompletionTimeout = (resp: HarnessPolicyResponse): HarnessPolicyResponse => {
      if (derivedGateSlaSeconds !== null) {
        resp.gateSlaSeconds = derivedGateSlaSeconds;
        resp.gateMaxEscalations = 1;
      }
      return resp;
    };

    const own = await this.policyRepository.findForExactTenant(tid);
    if (own) {
      const resp = toResponse(own, 'tenant');
      // Selection + agentic knobs always come from SYSTEM (tenant
      // override rows for those fields are ignored at runtime). Clinical
      // thresholds remain tenant-overridable on the own row.
      const sys = await this.policyRepository.findSystemDefault();
      if (sys) {
        const sysKnobs = entityToKnobs(sys);
        for (const key of SUPER_ADMIN_ONLY_POLICY_KEYS) {
          (resp as unknown as Record<string, unknown>)[key] = sysKnobs[key];
        }
        // OD-11 cascade: the tenant's own value wins, and SYSTEM fills in only
        // where the tenant expressed NO opinion (null). Widening on absence —
        // never overriding a value the tenant actually set.
        for (const key of TENANT_INHERITS_ON_NULL_KEYS) {
          if ((resp as unknown as Record<string, unknown>)[key] == null) {
            (resp as unknown as Record<string, unknown>)[key] = sysKnobs[key];
          }
        }
      }
      resp.judgeProvider = judge.judgeProvider;
      resp.judgeModel = judge.judgeModel;
      resp.judgeDeploymentKind = judge.judgeDeploymentKind;
      resp.mcpServers = mcpServers;
      resp.tokenBudgetPerRun = tokenBudgetPerRun;
      return applyTaskSelection(applyCompletionTimeout(resp));
    }

    const sys = await this.policyRepository.findSystemDefault();
    if (sys) {
      const resp = toResponse(sys, 'system-default');
      resp.judgeProvider = judge.judgeProvider;
      resp.judgeModel = judge.judgeModel;
      resp.judgeDeploymentKind = judge.judgeDeploymentKind;
      resp.mcpServers = mcpServers;
      resp.tokenBudgetPerRun = tokenBudgetPerRun;
      return applyTaskSelection(applyCompletionTimeout(resp));
    }

    const resp = codeDefaultResponse(tid);
    resp.judgeProvider = judge.judgeProvider;
    resp.judgeModel = judge.judgeModel;
    resp.judgeDeploymentKind = judge.judgeDeploymentKind;
    resp.mcpServers = mcpServers;
    resp.tokenBudgetPerRun = tokenBudgetPerRun;
    return applyTaskSelection(applyCompletionTimeout(resp));
  }

  /**
   * resolve the SYSTEM-only `harness.judge` routing election into a
   * harness-consumable `{ judgeProvider, judgeModel }`. `judgeModel` is the
   * model's `sourceUri` (the id the judge client sends); `judgeProvider` is the
   * model's provider normalised to a `JudgeProvider` value. Best-effort: a
   * missing/misconfigured key (or an un-wired routing-policy service in
   * fixtures) yields `{ null, null }` so the harness falls back to its env/code
   * default — never sinks the effective-policy read (mirrors
   * `resolveTextSelection`). `systemOnly`: `harness.*` is platform-only, so a
   * tenant row never wins and never vetoes.
   */
  private async resolveJudgeSelection(tenantId?: string): Promise<JudgeSelection> {
    if (!this.routingPolicies) return NO_JUDGE;
    try {
      const resolved = await this.routingPolicies.resolveDefault(tenantId ?? SYSTEM_TENANT_ID, JUDGE_TASK_KEY, { systemOnly: true });
      const model = resolved.model;
      if (model?.provider && model.sourceUri) {
        // TASK-1188 C-5 — platform-task gate: a judge on an engine that is not registered or not
        // healthy is SKIPPED, exactly like an absent election (the harness then applies its own
        // judge default; C-6 removes that default by handing the harness the resolved chain).
        const verdict = await platformTaskVerdict(this.routingPolicies, model);
        if (!verdict.available) {
          this.logger.warn({
            message: `Routing election '${JUDGE_TASK_KEY}' skipped by the platform-task gate`,
            modelSlug: model.slug,
            reason: verdict.reason,
          });
          return NO_JUDGE;
        }
        return {
          judgeProvider: toJudgeProvider(model.provider),
          judgeModel: model.sourceUri,
          judgeDeploymentKind: model.deploymentKind ?? null,
        };
      }
    } catch (error) {
      // A VETO is not a lookup failure. The tenant switched its own selection
      // off, and degrading to the env/code judge default would answer that by
      // running the model it declined (TASK-872).
      if (error instanceof TaskSelectionVetoedError) throw error;
      this.logger.warn({
        message: `Routing election lookup failed for '${JUDGE_TASK_KEY}' — harness will use its env/code judge default`,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return NO_JUDGE;
  }

  /**
   * TASK-876 — the single fail-closed text-selection seam every TS `/api/v1/generate` caller
   * funnels through (the live loop, the finalize/pre-summary processors, the DNA processor and
   * the text proxy; the v1 compat controller that also did was deleted by TASK-1004).
   *
   * ONE tier: the tenant's assigned TEXT_GENERATION agent, `department → tenant → SYSTEM`,
   * through `TextAgentResolverService` (which also owns the fallback chain and per-row derived
   * funding). Returns the resolved primary's `{ provider, model }` — the provider as apps/text
   * registers it (`azure` → `azure-openai`) and the provider-native model id (`sourceUri`).
   *
   * `departmentId` is what makes the DEPARTMENT tier of that cascade reachable at all: this seam
   * used to call `resolve({ tenantId })` unconditionally, so a department-scoped `AgentAssignment`
   * could never win. Callers that hold the consultation pass its department; the rest pass null,
   * which starts the cascade at the tenant tier. Null is the honest answer — never a fabricated
   * department.
   *
   * Removed here: the node `llmBinding` (precedence 0), the `text.*` `AiTaskDefault` keys
   * (precedence 1) and the `HarnessPolicy.textProvider/textModel` columns (precedence 2). The
   * routing-policy read does NOT survive as a terminal fallback: the seed ships a SYSTEM
   * TENANT-scope TEXT_GENERATION assignment (`platform-summarization`), so "no agent anywhere"
   * is a configuration error, reported as such.
   *
   * Throws (fail-closed) when nothing is assigned or the resolver is not wired — selection is
   * `failMode: closed`; a tenant veto of the primary provider propagates unchanged.
   *
   * `agentSlug` (TASK-1012 L-3) is a caller's EXPLICIT TEXT_GENERATION agent — the only other
   * way a business-plane caller may choose a model. It skips the cascade (the agent resolver
   * ignores the phase selector for an explicit slug), and a slug the tenant cannot see stays the
   * resolver's 404 rather than being re-worded as "nothing is assigned".
   */
  async resolveTextSelection(
    tenantId?: string,
    task: TextRoutingTask = 'finalize',
    departmentId?: string | null,
    agentSlug?: string | null,
  ): Promise<TextSelection> {
    const tid = tenantId ?? this.callerTenantId;
    if (!tid) throw new BadRequestException('Tenant ID is required');
    if (!this.textAgents) {
      throw new BadRequestException(
        `Text selection for the '${task}' task cannot be resolved: the TEXT_GENERATION agent resolver is not wired in this composition.`,
      );
    }
    try {
      const spec = await this.textAgents.resolve({
        tenantId: tid,
        departmentId: departmentId ?? null,
        ...(agentSlug ? { agentSlug } : {}),
        selectorTags: textPhaseSelectorTags(task),
      });
      const generation = generationOf(spec.primary);
      return {
        provider: spec.primary.provider,
        model: spec.primary.model,
        ...(spec.primary.deploymentKind ? { deploymentKind: spec.primary.deploymentKind } : {}),
        ...(generation ? { generation } : {}),
        ...agentSlugOf(spec.primary),
        // TASK-1150 AC-13 — the connection this agent's model is bound to. Without it a caller's body
        // goes to enrichment, which answers by provider name with the tenant's DEFAULT row.
        ...(spec.primary.providerOverride ? { providerOverride: spec.primary.providerOverride } : {}),
      };
    } catch (error) {
      if (error instanceof NotFoundException && !agentSlug) {
        throw new BadRequestException(
          'No TEXT_GENERATION agent is assigned for this tenant. Assign a published TEXT_GENERATION agent at TENANT or DEPARTMENT scope, or restore the SYSTEM platform default assignment.',
        );
      }
      throw error;
    }
  }

  /**
   * `resolveTextSelection` for the `getEffectivePolicy` overlay: `null` = nothing assigned, which
   * NULLS both fields so the Python node degrades `no_text_selection`. Logged at ERROR — with no
   * agent at the department, tenant OR SYSTEM tier the platform is misconfigured, and the one
   * thing that must never happen instead is the retired `HarnessPolicy` columns passing through
   * as a selection. A veto (or any non-`BadRequestException`) still propagates.
   */
  private async resolveTextSelectionOrNull(tenantId: string): Promise<TextSelection | null> {
    try {
      // No department: this route is reached with a tenant and (optionally) a CONSULTATION id,
      // and deriving the consultation's department here would mean a consultation read this
      // service has no repository for. Null is honest — the cascade starts at the tenant tier —
      // and it is never fabricated. Threading it is a follow-on for whoever gives this service
      // the consultation read.
      return await this.resolveTextSelection(tenantId, 'finalize', null);
    } catch (error) {
      if (error instanceof BadRequestException) {
        this.logger.error({
          message: 'No assigned TEXT_GENERATION agent for the effective-policy overlay — text selection nulled (configuration error, fail closed)',
          tenantId,
          error: error.message,
        });
        return null;
      }
      // TASK-1169 AC-26 — no candidate survived the switch: a nulled selection, not a failed route. The
      // durable `generate` activity then stops on the flag instead of letting TEXT pick its own default.
      if (error instanceof PlatformDefaultsOffException) {
        this.logger.warn({ message: 'No candidate for the effective-policy overlay: platform defaults are off for this task — text selection nulled', tenantId, reason: PLATFORM_DEFAULTS_OFF_REASON });
        return null;
      }
      throw error;
    }
  }

  /**
   * The tenant's text FALLBACK for a task — the FIRST candidate of the resolved agent's
   * ordered chain (explicit fallback agent | the agent's own model chain, then the SYSTEM
   * platform default), gated by the tenant's per-agent HA toggle
   * (`parameters.fallback.autoSwitch`, ON by default — owner decision #4).
   *
   * Fail-OPEN by contract: `null` — never a throw — when the toggle is off, the chain is empty
   * (the primary IS the platform default), the resolver is un-wired, or the lookup faults. A
   * `null` means the caller runs no fallback. The per-tenant `text.*.fallback` keys of the retired `AiTaskDefault`
   * facade (TASK-881) are no longer read.
   *
   * TASK-891 — the candidate's OWN `generation` rides along, exactly as on the primary. A
   * fallback exists to survive a provider outage, not to change how hard the engine thinks: one
   * that silently reasons where the primary declined is the same defect one layer down, and the
   * only way a caller can honour the switched-to agent's posture is to be handed it.
   */
  async resolveTextFallbackSelection(
    tenantId?: string,
    task: Exclude<TextRoutingTask, 'test'> = 'finalize',
    departmentId?: string | null,
  ): Promise<TextSelection | null> {
    const tid = tenantId ?? this.callerTenantId;
    if (!tid || !this.textAgents) return null;
    try {
      // The SAME phase as the primary selection: a chain read under a different phase would be
      // the OTHER tier's agent's chain, which is not a fallback for anything this caller ran.
      const spec = await this.textAgents.resolve({
        tenantId: tid,
        departmentId: departmentId ?? null,
        selectorTags: textPhaseSelectorTags(task),
      });
      if (!spec.fallback.autoSwitch) return null;
      const next = spec.fallback.chain[0];
      if (!next) return null;
      const generation = generationOf(next);
      return {
        provider: next.provider,
        model: next.model,
        ...(next.deploymentKind ? { deploymentKind: next.deploymentKind } : {}),
        ...(generation ? { generation } : {}),
        ...agentSlugOf(next),
      };
    } catch (error) {
      this.logger.warn({
        message: `Text fallback resolution failed for the '${task}' task — no fallback runs`,
        tenantId: tid,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * TASK-1150 (AC-20) — every candidate after the primary, in order, for a caller that walks them
   * itself. `resolveTextFallbackSelection` above answers with the first one only, and a chain may
   * now hold several. Fail-open like it: a fault here means "no fallback runs".
   */
  async resolveTextFallbackWalk(
    tenantId?: string,
    task: Exclude<TextRoutingTask, 'test'> = 'finalize',
    departmentId?: string | null,
  ): Promise<TextFallbackWalk> {
    const tid = tenantId ?? this.callerTenantId;
    if (!tid || !this.textAgents) return { selections: [] };
    try {
      const spec = await this.textAgents.resolve({
        tenantId: tid,
        departmentId: departmentId ?? null,
        selectorTags: textPhaseSelectorTags(task),
      });
      if (!spec.fallback.autoSwitch) return { selections: [] };
      const selections = spec.fallback.chain.map((candidate): TextSelection => {
        const generation = generationOf(candidate);
        return {
          provider: candidate.provider,
          model: candidate.model,
          // AC-17 — each candidate's own locality stamp: a cloud tier after a local primary is pseudonymized.
          ...(candidate.deploymentKind ? { deploymentKind: candidate.deploymentKind } : {}),
          ...(generation ? { generation } : {}),
          ...agentSlugOf(candidate),
          candidateKind: candidate.kind,
          ...(candidate.providerOverride ? { providerOverride: candidate.providerOverride } : {}),
        };
      });
      return {
        selections,
        ...(spec.fallback.platformDefaultsOff ? { platformDefaultsOff: true as const } : {}),
        ...(spec.fallback.retry ? { retry: task === 'live' ? spec.fallback.retry.live : spec.fallback.retry.batch } : {}),
      };
    } catch (error) {
      // TASK-1169 AC-21 — nothing was left to try because the switch left the platform default out.
      if (error instanceof PlatformDefaultsOffException) return { selections: [], platformDefaultsOff: true };
      this.logger.warn({
        message: `Text fallback resolution failed for the '${task}' task — no fallback runs`,
        tenantId: tid,
        error: error instanceof Error ? error.message : String(error),
      });
      return { selections: [] };
    }
  }

  /**
   * TASK-876 — the RESOLVED TEXT_GENERATION fallback chain for the durable worker lane.
   *
   * The realtime lane and the harness `core.agent` activity already receive this block (on the
   * spec and on `GET /internal/agents/resolve` respectively). The DURABLE documentation workflow
   * received only `textProvider`/`textModel`, so a Text outage mid-run failed the run outright
   * while every other text lane had platform HA. The internal policy route now ships it too, the
   * workflow snapshots it as plain activity input, and the `generate` activity walks it.
   *
   * Deliberately NOT a field on `HarnessPolicyResponse`: that DTO is the PUBLIC admin-policy
   * shape, and the chain is worker-plane data (a candidate carries a one-hop provider override).
   * The `@ApiExcludeController()` internal route composes it onto its own answer instead.
   *
   * Fail-OPEN, exactly like `resolveTextFallbackSelection`: `null` when the toggle is off, the
   * chain is empty, the resolver is un-wired or the lookup faults — the workflow then runs the
   * primary alone, which is the behaviour it had before this block existed.
   */
  async resolveTextFallbackChain(tenantId?: string, departmentId?: string | null): Promise<ResolvedTextFallback | null> {
    const tid = tenantId ?? this.callerTenantId;
    if (!tid || !this.textAgents) return null;
    try {
      const spec = await this.textAgents.resolve({ tenantId: tid, departmentId: departmentId ?? null });
      return { ...spec.fallback, primary: spec.primary };
    } catch (error) {
      // TASK-1169 AC-26 — the switch left every candidate out: an empty flagged chain, so the durable
      // `generate` activity stops on the flag. Null would let TEXT pick its own default.
      if (error instanceof PlatformDefaultsOffException) return { autoSwitch: true, chain: [], platformDefaultsOff: true };
      this.logger.warn({
        message: 'Text fallback chain resolution failed for the worker policy read — the run keeps the primary alone',
        tenantId: tid,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** The SYSTEM-tenant GLOBAL-DEFAULT policy (platform editor reads this). */
  async getGlobalDefault(): Promise<HarnessPolicyResponse> {
    const sys = await this.policyRepository.findSystemDefault();
    if (sys) return toResponse(sys, 'system-default');
    return codeDefaultResponse(SYSTEM_TENANT_ID);
  }

  /** Edit the calling tenant's policy row (created on first edit). */
  async updatePolicy(dto: UpdateHarnessPolicyRequest, expectedVersion?: number): Promise<HarnessPolicyResponse> {
    const tid = this.callerTenantId;
    if (!tid) throw new BadRequestException('Tenant ID is required');
    this.assertNoSuperAdminOnlyPolicyWrites(dto);
    return this.upsert(tid, 'tenant', dto, expectedVersion);
  }

  /**
   * Tenant PATCH must not touch selection / agentic knobs
   * (SUPER_ADMIN edits those via `updateGlobalDefault`).
   */
  private assertNoSuperAdminOnlyPolicyWrites(dto: UpdateHarnessPolicyRequest): void {
    const present = SUPER_ADMIN_ONLY_POLICY_KEYS.filter((key) => (dto as Record<string, unknown>)[key] !== undefined);
    if (present.length === 0) return;
    throw new ForbiddenException(`HarnessPolicy fields [${present.join(', ')}] are managed by super administrators only.`);
  }

  /** Edit the SYSTEM-tenant GLOBAL-DEFAULT policy row (platform-only). */
  async updateGlobalDefault(dto: UpdateHarnessPolicyRequest, expectedVersion?: number): Promise<HarnessPolicyResponse> {
    return this.upsert(SYSTEM_TENANT_ID, 'system-default', dto, expectedVersion);
  }

  /**
   * Shared CAS-update-or-create for one policy row + its WORM change record.
   * `expectedVersion` (the `If-Match` value) is the CAS predicate when the row
   * exists; on first edit (no row) it is the inherited default's version and a
   * row is created instead (the UNIQUE(tenantId) index is the create backstop).
   */
  private async upsert(
    tenantId: string,
    source: HarnessPolicySource,
    dto: UpdateHarnessPolicyRequest,
    expectedVersion?: number,
  ): Promise<HarnessPolicyResponse> {
    const changedBy = this.callerUserId;
    const reason = dto.reason ?? null;
    // TASK-1057 — the policy may demand a reason; refuse BEFORE any read-modify-write. The WORM
    // change row has no metadata column, so the stamp rides the structured audit log line.
    const stamp = this.confirmations?.assert('harnessPolicy.update', { value: dto.reason });
    if (stamp) this.logger.log({ message: 'harness.policy_update_confirmation', tenantId, source, changedBy, confirmation: stamp });
    const own = await this.policyRepository.findForExactTenant(tenantId);

    if (own) {
      const before = entityToKnobs(own);
      applyKnobsToEntity(own, dto);
      // OCC precondition BEFORE the no-changes short-circuit: a stale client must
      // get 412 ("you are stale, refetch"), not 400/200, even when the payload
      // would change nothing. RFC 7232 evaluates preconditions independently of
      // the payload; the CAS below still guards concurrent writers.
      assertExpectedVersion(own, expectedVersion, 'harnessPolicy');
      if (!own.hasChanges) {
        // Idempotent no-op edit — nothing to write or audit.
        return toResponse(own, source);
      }
      own.updatedBy = changedBy;
      own.validate();

      // Knobs after the patch == the persisted row's knobs (the update only bumps
      // `version`), so snapshot + encrypt here, before opening the transaction.
      const after = entityToKnobs(own);
      const beforeJson = before as unknown as JsonValue;
      const afterJson = after as unknown as JsonValue;
      const enc = await this.encryptChangePayloads(beforeJson, afterJson);

      const casVersion = expectedVersion ?? own.version;
      const updated = await this.databaseService.baseClient.$transaction(async (tx) => {
        const u = await this.policyRepository.updateWithVersion(own.id, own, casVersion, tx);
        const change = HarnessPolicyChangeFactory.CreateHarnessPolicyChange({
          tenantId,
          changedBy,
          policyVersion: u.version,
          beforeJson,
          afterJson,
          encryptedBeforeJson: enc?.encryptedBeforeJson ?? null,
          encryptedAfterJson: enc?.encryptedAfterJson ?? null,
          keyVersion: enc?.keyVersion ?? null,
          reason,
          createdBy: changedBy,
        });
        await this.policyChangeRepository.create(change, tx);
        return u;
      });
      this.auditUpdate(tenantId, source, updated.id, stamp, casVersion, updated.version);
      return toResponse(updated, source);
    }

    // First edit → create the row, seeded from the inherited default (the
    // SYSTEM global default for a tenant row; the code defaults for the global
    // row itself), then apply the patch over it.
    const inherited = source === 'tenant' ? await this.policyRepository.findSystemDefault() : null;

    // The create path must honor the precondition too. The
    // caller read the effective policy and echoed its version as `If-Match`;
    // what they read is the SYSTEM default's version on BOTH lanes (tenant
    // reads inherit it; the global lane reads the SYSTEM row itself), or the
    // code default's version 0 when no row exists at all. A mismatched
    // validator means they edited against a state that has since changed —
    // RFC 7232 says 412, not a silent create. Mirrors
    // `AiProviderConnectionService.upsertRow`'s absent-row check.
    const reference = source === 'tenant' ? inherited : await this.policyRepository.findSystemDefault();
    const referenceVersion = reference?.version ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== referenceVersion) {
      throw new OptimisticConcurrencyException('harnessPolicy', `${tenantId}:${source}`, {
        expectedVersion,
        currentVersion: referenceVersion,
      });
    }

    const base: HarnessPolicyKnobs = inherited ? entityToKnobs(inherited) : (HARNESS_POLICY_DEFAULTS as unknown as HarnessPolicyKnobs);
    const merged = mergeKnobs(base, dto);
    const entity = HarnessPolicyFactory.CreateHarnessPolicy({ tenantId, ...merged, createdBy: changedBy });
    entity.validate();

    // First edit ⇒ before is null; the created row's knobs == the entity's knobs.
    const afterJson = entityToKnobs(entity) as unknown as JsonValue;
    const enc = await this.encryptChangePayloads(null, afterJson);

    const created = await this.databaseService.baseClient.$transaction(async (tx) => {
      const c = await this.policyRepository.create(entity, tx);
      const change = HarnessPolicyChangeFactory.CreateHarnessPolicyChange({
        tenantId,
        changedBy,
        policyVersion: c.version,
        beforeJson: null,
        afterJson,
        encryptedBeforeJson: enc?.encryptedBeforeJson ?? null,
        encryptedAfterJson: enc?.encryptedAfterJson ?? null,
        keyVersion: enc?.keyVersion ?? null,
        reason,
        createdBy: changedBy,
      });
      await this.policyChangeRepository.create(change, tx);
      return c;
    });
    this.auditUpdate(tenantId, source, created.id, stamp, null, created.version);
    return toResponse(created, source);
  }

  /**
   * TASK-1057 — forced audit row carrying the confirmation stamp, even when no reason was required.
   * Direct emit (not `BaseService.broadcastSysEvent`; this service is not a BaseService): the SYSTEM
   * lane has no CLS tenant, so attribution falls back to the written row's tenant.
   */
  private auditUpdate(
    tenantId: string,
    source: HarnessPolicySource,
    resourceId: string,
    confirmation: unknown,
    previousVersion: number | null,
    newVersion: number,
  ): void {
    this.eventEmitter?.emit(SysEventType.ResourceUpdated, {
      responsibleEntityId: this.callerUserId ?? undefined,
      resourceType: ResourceType.HarnessPolicy,
      resourceId,
      tenantId,
      forceAuditLog: true,
      data: { action: 'harnessPolicy.update', source, previousVersion, newVersion, ...(confirmation ? { confirmation } : {}) },
    });
  }
}

/** Map a hydrated policy entity to the flat effective-policy response. */
function toResponse(e: HarnessPolicyEntity, source: HarnessPolicySource): HarnessPolicyResponse {
  return {
    id: e.id,
    tenantId: e.tenantId,
    source,
    ...entityToKnobs(e),
    // judge selection is overlaid by `getEffectivePolicy` from the
    // SYSTEM `harness.judge` routing election; null here (not a policy-row field).
    judgeProvider: null,
    judgeModel: null,
    judgeDeploymentKind: null,
    // text selection is overlaid by `getEffectivePolicy` from the assigned TEXT_GENERATION
    // agent (TASK-876); the policy row carries no text columns since TASK-881.
    textProvider: null,
    textModel: null,
    // overlaid by `getEffectivePolicy` from the SYSTEM-shared registry.
    mcpServers: [],
    tokenBudgetPerRun: null,
    // Derived from `consultation.autoClose` by
    // `getEffectivePolicy`; not a policy-row field.
    gateMaxEscalations: null,
    updatedAt: e.updatedAt ? e.updatedAt.toISOString() : null,
    version: e.version,
  };
}

/**
 * Fallback response when neither a tenant row nor the SYSTEM default exists —
 * the harness code defaults, with `version: 0` so the ETag interceptor emits no
 * ETag (there is no row to compare-and-set against yet).
 */
function codeDefaultResponse(tenantId: string): HarnessPolicyResponse {
  return {
    id: null,
    tenantId,
    source: 'code-default',
    ...(HARNESS_POLICY_DEFAULTS as unknown as HarnessPolicyKnobs),
    // see `toResponse`: judge, text and MCP selections are overlaid by the caller.
    textProvider: null,
    textModel: null,
    judgeProvider: null,
    judgeModel: null,
    judgeDeploymentKind: null,
    mcpServers: [],
    tokenBudgetPerRun: null,
    gateMaxEscalations: null,
    updatedAt: null,
    version: 0,
  };
}
