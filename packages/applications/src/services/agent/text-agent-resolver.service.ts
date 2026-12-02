import { OnEvent } from '@nestjs/event-emitter';
import { TENANT_RESTORE_COMPLETED_EVENT } from '../tenant-checkpoint/lock/tenant-restore-events';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AgentTask } from '@arcaai/domains';
import { PLATFORM_DEFAULTS_OFF, QuotaExceededException } from '@arcaai/exceptions';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { canonicalAgentTags, readAgentFallbackGovernance } from '@arcaai/workflow-contract';
import { IAgentAssignmentService } from '../agent-assignment/IAgentAssignmentService';
import type { IAgentAssignmentService as IAgentAssignmentServicePort } from '../agent-assignment/IAgentAssignmentService';
import { mayTenantHold } from '../ai-provider-connection/constants';
import { ProviderCredentialResolver } from '../ai-provider-connection/provider-credential-resolver';
import { ProviderVetoedException } from '../ai-provider-connection/provider-vetoed.exception';
import { IAiRoutingPolicyService } from '../ai-routing-policy/IAiRoutingPolicyService';
import type { IAiRoutingPolicyService as IAiRoutingPolicyServicePort } from '../ai-routing-policy/IAiRoutingPolicyService';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import { AgentVersionResolverService } from './agent-version-resolver.service';
import { AgentResolverService } from './agent-resolver.service';
import {
  admitFallbackModel,
  admitSelectedModel,
  openModelGate,
  resolveTaskDefaults,
  unmetNeed,
  withSupportedGenerationParams,
} from './inference-chain';
import type { InferenceNeed, RoutingReader } from './inference-chain';
import type { ModelAvailability, TenantModelGate } from '../ai-model/model-availability';
import { readFollowPlatformDefaults, readInferenceRetryPolicy } from './inference-policy';
import { PLATFORM_DEFAULTS_OFF_REASON, PlatformDefaultsOffException } from './platform-defaults-off.exception';
import {
  RESOLVED_TEXT_SPEC_SCHEMA_VERSION,
  effectiveAutoSwitch,
  fallbackModelsOf,
  fundingOfAgentRow,
  fundingOfSelfHostedCandidate,
  primaryModelOf,
  sameCandidate,
  toTextCandidate,
  type CandidateFunding,
  type ResolvedTextCandidate,
  type ResolvedTextGenerationSpec,
  type TextCandidateKind,
} from './text-generation-spec';

export interface ResolveTextSpecInput {
  tenantId: string;
  /** Explicit agent (lineage slug). Absent ⇒ the `AgentAssignment` cascade for `TEXT_GENERATION`. */
  agentSlug?: string | null;
  /**
   * A version PIN (`core.agent.agentRef.versionNumber`). The resolver serves the ACTIVE published
   * version and takes no pin, so honouring one means REFUSING a different version — a pin that
   * ran whatever is active would be no pin at all. Fails CLOSED (409), as the Temporal lane does.
   */
  versionNumber?: number | null;
  departmentId?: string | null;
  /**
   * TASK-884 selector tags for the cascade. TASK-891 uses ONE reserved key — `phase:live` /
   * `phase:finalize` / `phase:test`, minted by `textPhaseSelectorTags` — so the live flush and
   * the finalize synthesis can resolve DIFFERENT agents of the same tenant and task, which is
   * the only way one tenant expresses two reasoning postures.
   *
   * Part of the cache key (see `specCache`), and omitted from the downstream call when empty.
   */
  selectorTags?: readonly string[];
}

/**
 * TASK-876 — the ONE resolution from "generate text for tenant T" to a runnable
 * `ResolvedTextGenerationSpec`, the TEXT_GENERATION counterpart of `AsrAgentResolverService`:
 *
 *  1. explicit `agentSlug` → a PUBLISHED, ACTIVE `TEXT_GENERATION` agent visible to the tenant,
 *     else the `AgentAssignment` cascade `department → tenant → SYSTEM` — both through
 *     TASK-863's `AgentResolverService`, which owns the 404-over-403 posture;
 *  2. the ORDERED fallback chain (owner decision 2026-11-04, TASK-1150 OD-4, OD-14, OD-15): the
 *     agent's `parameters.fallback.agentSlug` when it names one (kind `fallback-agent`), else the
 *     agent's own `AgentModelFallback` chain (kind `fallback-model`); then the tenant's elected
 *     default for `text.generation` (kind `tenant-default`), then the platform's (kind
 *     `platform-default`). Those two change ONLY model and provider: the tenant's own agent, prompt
 *     and output schema stay, and no SYSTEM agent is read. A fallback that will not resolve
 *     DEGRADES to the next option — resilience configuration never blocks the primary;
 *  3. `autoSwitch` is emitted as the EFFECTIVE value (`effectiveAutoSwitch`), which since
 *     TASK-1168 OD-3 is the tenant's own toggle on ANY primary, BYO or platform-funded. Every
 *     consumer (the live loop, the harness activity, `resolveTextFallbackSelection`) reads
 *     `fallback.autoSwitch` verbatim. The platform-default tier is read only when the tenant's
 *     "Follow platform defaults" switch is on for `text.generation` (TASK-1168 OD-2); when it left
 *     the tier out the spec says `fallback.platformDefaultsOff`;
 *  4. every cloud candidate gets its credential from TASK-862's `ProviderCredentialResolver`
 *     (`llm`, provider, tenant) with its funding tier derived from the row that served IT; a
 *     self-hosted candidate is funded by whose agent row serves it (SYSTEM → platform). A veto
 *     or entitlement refusal on the PRIMARY propagates (fail closed); on a FALLBACK it leaves
 *     that candidate out of the chain, so a tenant that vetoed one provider still generates on
 *     another. A backend fault propagates — never disguised as "no credential".
 *
 * Replaces, for every text caller: `AiTaskDefaultService.getEffective('text.*')`,
 * `HarnessPolicy.textProvider/textModel`, a node's `llmBinding`, and the frozen `liveLlm`.
 */
/**
 * How long a resolved spec may be reused. Short on purpose: the live loop flushes every few
 * seconds, so this collapses a burst of flushes into ONE resolution while keeping the worst-case
 * staleness of an agent publish, an `AgentAssignment` write or a credential rotation to seconds.
 */
export const TEXT_SPEC_CACHE_TTL_MS = 15_000;

/** Bound on distinct keys held per process (tenant × department × explicit slug). */
const TEXT_SPEC_CACHE_MAX_ENTRIES = 500;

@Injectable()
export class TextAgentResolverService {
  private readonly logger = new Logger(TextAgentResolverService.name);

  /**
   * Per-process, TTL-only cache of `resolve()`.
   *
   * WHY: a live flush resolved the whole spec from scratch — the assignment cascade, the agent
   * row and its models, the prompt, the platform-default agent, and a credential per cloud
   * candidate — roughly ten round trips, four times per flush on the live documentation lane.
   *
   * KEYED BY `tenantId::departmentId::agentSlug`. **`tenantId` leads and is never optional**
   * (rule 09 §Config caches M1): a cache keyed by anything less serves one tenant's agent — and
   * one tenant's credential — to another. A version PIN is deliberately NOT in the key: the pin
   * is enforced AFTER resolution against the cached spec's `versionNumber`, so a pinned call
   * still fails closed on drift while sharing the entry.
   *
   * TTL-ONLY, and that is a decision, not an omission: no invalidation channel in this monorepo
   * covers an agent publish or an `AgentAssignment` write (`app-settings:invalidate` carries
   * `GlobalSetting` writes, `arca:secrets:invalidate` carries secret rotations; neither is
   * published by `AgentService.publish` or the assignment writer). Wiring one is a follow-on;
   * until then the TTL above is the whole propagation bound — including for a rotated cloud
   * credential carried on a candidate's one-hop `providerOverride`.
   *
   * Entries are cloned on read so a consumer cannot mutate another caller's spec.
   */
  private readonly specCache = new Map<string, { expiresAt: number; spec: ResolvedTextGenerationSpec }>();
  /** In-flight resolutions, so concurrent flushes share ONE round trip instead of racing. */
  private readonly inFlight = new Map<string, Promise<ResolvedTextGenerationSpec>>();

  constructor(
    private readonly agents: AgentResolverService,
    @Inject(IAgentAssignmentService) private readonly assignments: IAgentAssignmentServicePort,
    // Optional so positional test construction and a stack without TASK-862's resolver still
    // work: the agent resolver's own `providerOverride` then serves the primary.
    @Optional() private readonly credentials?: ProviderCredentialResolver,
    // TASK-1150 — tiers 2 and 3. Unwired, the chain stops at the agent's own fallback.
    @Optional() @Inject(IAiRoutingPolicyService) private readonly routing?: RoutingReader,
    // TASK-1150 — the `inference.retry.*` settings. Unwired, the spec states no retry policy.
    @Optional() private readonly effectiveSettings?: EffectiveSettingsService,
    // TASK-1182 AC-1 — a pinned `agentSlug` + `versionNumber` resolves THAT version (PUBLISHED or
    // DEPRECATED, OD-21) through the one pinned-version resolver the harness route also uses.
    // Unwired (positional test construction only), a pin keeps the pre-TASK-1182 drift refusal.
    @Optional() private readonly versions?: AgentVersionResolverService,
  ) {}

  /** A restore rewrote this tenant's agents/assignments from another process; drop its cached specs. */
  @OnEvent(TENANT_RESTORE_COMPLETED_EVENT)
  onTenantRestoreCompleted(payload: { tenantId: string }): void {
    const prefix = `${payload.tenantId}::`;
    for (const key of [...this.specCache.keys()]) if (key.startsWith(prefix)) this.specCache.delete(key);
    for (const key of [...this.inFlight.keys()]) if (key.startsWith(prefix)) this.inFlight.delete(key);
  }

  async resolve(input: ResolveTextSpecInput): Promise<ResolvedTextGenerationSpec> {
    const { tenantId } = input;
    // TASK-891 — the SELECTOR is part of the key. Without it the 15 s window would let the
    // first flush's spec answer every phase behind it, which is exactly the cross-tier bleed
    // the phase tag exists to remove. Canonicalised so `{a,b}` and `{b,a}` share one entry.
    const selector = canonicalAgentTags([...(input.selectorTags ?? [])]).join(',');
    const key = `${tenantId}::${input.departmentId ?? ''}::${input.agentSlug ?? ''}::${selector}`;
    const pinned = this.pinnedVersion(input);
    // TASK-1182 AC-1 — a pin is SERVED, not compared: its own entry (tenant still leads the key),
    // resolved from the pinned row. A version that cannot be served is the resolver's named 404.
    if (pinned !== null && this.versions) return this.cached(`${key}@v${pinned}`, tenantId, input, pinned);
    const spec = await this.cached(key, tenantId, input);
    // Unwired fallback only (see the constructor): refuse a pin the active version does not match.
    if (pinned !== null && spec.agent.versionNumber !== pinned) {
      throw new ConflictException({
        code: 'AGENT_VERSION_DRIFT',
        message: `Agent '${spec.agent.slug}' is pinned to v${pinned} but the active published version is v${spec.agent.versionNumber}.`,
      });
    }
    return spec;
  }

  /** The pinned version of an explicit-slug request, or `null` (no pin, or no slug to pin). */
  private pinnedVersion(input: ResolveTextSpecInput): number | null {
    return typeof input.versionNumber === 'number' && typeof input.agentSlug === 'string' && input.agentSlug.length > 0 ? input.versionNumber : null;
  }

  /** The cache + single-flight wrapper around one full resolution. Errors are never cached. */
  private async cached(
    key: string,
    tenantId: string,
    input: ResolveTextSpecInput,
    pinned: number | null = null,
  ): Promise<ResolvedTextGenerationSpec> {
    const now = Date.now();
    const hit = this.specCache.get(key);
    if (hit && hit.expiresAt > now) return structuredClone(hit.spec);
    if (hit) this.specCache.delete(key);

    const pending = this.inFlight.get(key);
    if (pending) return structuredClone(await pending);

    const work = (async () => {
      const agent =
        pinned !== null && this.versions
          ? await this.versions.resolveVersion(
              { tenantId, slug: input.agentSlug as string, versionNumber: pinned },
              { task: AgentTask.TEXT_GENERATION, primaryBinding: 'mark' },
            )
          : await this.agents.resolve({
              tenantId,
              task: AgentTask.TEXT_GENERATION,
              agentSlug: input.agentSlug ?? null,
              departmentId: input.departmentId ?? null,
              // TASK-958 F11 — this plane walks its OWN chain, so a primary whose named
              // connection cannot serve is a candidate to skip (`fundingFor` returns `null`
              // for it below), not a 409 out of the agent resolver.
              primaryBinding: 'mark',
              // Absent, not empty, when there is nothing to say — see `ResolveAgentInput.selectorTags`.
              ...(input.selectorTags?.length ? { selectorTags: input.selectorTags } : {}),
            });
      return this.resolveFromAgent(agent, tenantId);
    })();
    this.inFlight.set(key, work);
    try {
      const spec = await work;
      this.pruneCache(now);
      this.specCache.set(key, { expiresAt: Date.now() + TEXT_SPEC_CACHE_TTL_MS, spec });
      return structuredClone(spec);
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** Drop expired entries, then the oldest, so a long-lived process cannot grow this map without bound. */
  private pruneCache(now: number): void {
    for (const [key, entry] of this.specCache) {
      if (entry.expiresAt <= now) this.specCache.delete(key);
    }
    while (this.specCache.size >= TEXT_SPEC_CACHE_MAX_ENTRIES) {
      const oldest = this.specCache.keys().next();
      if (oldest.done) break;
      this.specCache.delete(oldest.value);
    }
  }

  /**
   * TASK-1188 Phase 0 finding 7 — the tenant model gate for the PRIMARY alone, for a caller that
   * calls the primary BEFORE resolving the chain (`AgentInvocationService.walkTextChain`). The same
   * verdict `resolveFromAgent` reaches: autoSwitch off throws `ModelUnavailableException` (409);
   * autoSwitch on returns the refusal so the caller skips the primary and walks the chain.
   */
  async admitPrimary(agent: ResolvedAgent, tenantId: string): Promise<ModelAvailability> {
    const primaryModel = primaryModelOf(agent);
    if (!primaryModel) return { available: true };
    // TASK-1188 Phase 2 follow-up — an unwired gate fails closed (503), never `available: true`.
    const gate = await openModelGate(this.credentials, tenantId);
    const verdict = await gate.check(primaryModel, 'llm');
    if (verdict.available) return verdict;
    const governance = readAgentFallbackGovernance(agent.compiledConfig.parameters);
    await admitSelectedModel(gate, primaryModel, 'llm', governance.autoSwitch, { tenantId, agentSlug: agent.slug }, this.logger);
    return verdict;
  }

  /** The chain for an agent the caller already resolved (the internal resolve route, which must not resolve twice). */
  async resolveFromAgent(agent: ResolvedAgent, tenantId: string): Promise<ResolvedTextGenerationSpec> {
    if (agent.task !== AgentTask.TEXT_GENERATION) {
      throw new BadRequestException(`Agent '${agent.slug}' is a ${agent.task} agent; a text-generation spec needs TEXT_GENERATION.`);
    }
    const primaryModel = primaryModelOf(agent);
    const governance = readAgentFallbackGovernance(agent.compiledConfig.parameters);
    // TASK-1166 — plan limits, the tenant's switch-offs and suspended connections, for every tier.
    const gate = await openModelGate(this.credentials, tenantId);
    await gate.prefetch([...(primaryModel ? [primaryModel] : []), ...fallbackModelsOf(agent)], 'llm');
    const admitted = primaryModel
      ? await admitSelectedModel(gate, primaryModel, 'llm', governance.autoSwitch, { tenantId, agentSlug: agent.slug }, this.logger)
      : false;
    const selected = primaryModel && admitted ? await this.candidate(agent, primaryModel, 'primary', tenantId, gate) : null;

    const chain: ResolvedTextCandidate[] = [];
    const push = (candidate: ResolvedTextCandidate | null): void => {
      if (!candidate || (selected && sameCandidate(candidate, selected)) || chain.some((entry) => sameCandidate(entry, candidate))) return;
      chain.push(candidate);
    };

    if (governance.agentSlug && governance.agentSlug !== agent.slug) {
      const fallbackAgent = await this.tryResolveAgent(tenantId, governance.agentSlug, 'fallback agent', agent.slug);
      const model = fallbackAgent ? primaryModelOf(fallbackAgent) : undefined;
      if (fallbackAgent && model) push(await this.candidate(fallbackAgent, model, 'fallback-agent', tenantId, gate));
    } else {
      for (const model of fallbackModelsOf(agent)) push(await this.candidate(agent, model, 'fallback-model', tenantId, gate));
    }

    // TASK-1150 (owner decision 2026-11-04, OD-4, OD-15, reversing TASK-890 OD-M's "the chain stops
    // at the agent") — tiers 2 and 3 are read from the task election, for the model only. The agent
    // here is the caller's own: an agent stays CONTENT, and no SYSTEM agent or prompt is read.
    // TASK-1168 OD-3 — the tenant's toggle decides, whoever funds the primary. TASK-1168 OD-2 — the
    // tenant's "Follow platform defaults" switch decides whether the platform tier is read at all.
    const autoSwitch = effectiveAutoSwitch(governance.autoSwitch);
    let platformDefaultsOff = false;
    if (autoSwitch) {
      const followPlatformDefaults = await readFollowPlatformDefaults(this.effectiveSettings, tenantId, 'text.generation', this.logger);
      const elected = await resolveTaskDefaults(this.routing, tenantId, 'text.generation', this.logger, {
        gate,
        service: 'llm',
        followPlatformDefaults,
      });
      platformDefaultsOff = elected.platformDefaultsDropped;
      for (const { kind, model } of elected.defaults) {
        push(await this.candidate(agent, model, kind, tenantId, gate));
      }
    }

    // TASK-1150 7c — a primary whose named connection cannot serve (disabled, keyless, or the
    // tenant's self-hosted switch is off) is skipped like any other candidate, so the next one
    // serves. Only an agent with nothing left to run is unrunnable.
    const primary = selected ?? (autoSwitch ? chain.shift() : undefined);
    if (!primary && platformDefaultsOff) {
      // TASK-1168 AC-4 — nothing is left, and the platform default was not tried because of the switch.
      this.logger.warn({
        message: 'Text chain exhausted with the platform default left out',
        code: PLATFORM_DEFAULTS_OFF,
        reason: PLATFORM_DEFAULTS_OFF_REASON,
        tenantId,
        taskKey: 'text.generation',
        agentSlug: agent.slug,
      });
      throw new PlatformDefaultsOffException('text.generation', agent.slug);
    }
    if (!primary) {
      throw new ConflictException({
        code: 'TEXT_AGENT_UNRUNNABLE',
        message: `Agent '${agent.slug}' v${agent.versionNumber} binds no runnable primary model (no provider-native model id); republish it on a registered model.`,
      });
    }
    if (!selected) {
      this.logger.warn({
        message: 'Text primary left out of the chain; the next candidate serves',
        tenantId,
        agentSlug: agent.slug,
        modelSlug: primaryModel?.slug,
        reason: admitted ? 'primary-connection-unavailable' : 'primary-model-unavailable',
      });
    }

    const retry = await readInferenceRetryPolicy(this.effectiveSettings, tenantId, this.logger);
    return {
      schemaVersion: RESOLVED_TEXT_SPEC_SCHEMA_VERSION,
      agent,
      primary,
      fallback: { autoSwitch, chain, ...(retry ? { retry } : {}), ...(platformDefaultsOff ? { platformDefaultsOff: true as const } : {}) },
    };
  }

  /** What this agent asks of any model that serves it. */
  private needOf(agent: ResolvedAgent): InferenceNeed {
    const compiled = agent.compiledConfig;
    const generation = compiled.parameters?.generation;
    const maxTokens = generation && typeof generation === 'object' ? (generation as Record<string, unknown>).maxTokens : undefined;
    return {
      ...(typeof maxTokens === 'number' ? { minContextTokens: maxTokens } : {}),
      structuredOutput: Boolean(compiled.outputSchema && typeof compiled.outputSchema === 'object'),
    };
  }

  private async tryResolveAgent(tenantId: string, slug: string, role: string, primarySlug: string): Promise<ResolvedAgent | null> {
    try {
      return await this.agents.resolve({ tenantId, task: AgentTask.TEXT_GENERATION, agentSlug: slug, departmentId: null, primaryBinding: 'mark' });
    } catch (error) {
      this.logger.warn({
        message: `Text ${role} did not resolve; continuing without it`,
        tenantId,
        agentSlug: primarySlug,
        fallbackAgentSlug: slug,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * One candidate with its funding DERIVED. `null` drops it from the chain: no provider-native
   * id, or a cloud FALLBACK whose credential is vetoed / un-entitled / absent (it could only
   * 503). The PRIMARY is never dropped for a credential reason — a veto propagates, and "no
   * credential anywhere" stays attributable at the text service rather than being hidden here.
   *
   * TASK-1150 AC-26 — a fallback that says it cannot do what the agent asks is skipped too, and a
   * generation parameter it does not list is dropped. The primary was checked at publish.
   */
  private async candidate(
    agent: ResolvedAgent,
    model: ResolvedAgentModel,
    kind: TextCandidateKind,
    tenantId: string,
    gate: TenantModelGate,
  ): Promise<ResolvedTextCandidate | null> {
    // TASK-1166 — an agent fallback the tenant may not use. (The selected model and the task
    // defaults are gated where they are chosen.)
    if (
      (kind === 'fallback-model' || kind === 'fallback-agent') &&
      !(await admitFallbackModel(gate, model, 'llm', { tenantId, agentSlug: agent.slug, kind }, this.logger))
    ) {
      return null;
    }
    if (kind !== 'primary') {
      const reason = unmetNeed(model, this.needOf(agent));
      if (reason) {
        this.logger.warn({
          message: 'Text candidate skipped: it cannot serve this request',
          tenantId,
          agentSlug: agent.slug,
          modelSlug: model.slug,
          kind,
          reason,
        });
        return null;
      }
    }
    const funding = await this.fundingFor(agent, model, kind, tenantId);
    if (!funding) return null;
    const candidate = toTextCandidate(agent, model, kind, funding);
    return candidate && kind !== 'primary' ? { ...candidate, parameters: withSupportedGenerationParams(candidate.parameters, model) } : candidate;
  }

  private async fundingFor(
    agent: ResolvedAgent,
    model: ResolvedAgentModel,
    kind: TextCandidateKind,
    tenantId: string,
  ): Promise<CandidateFunding | null> {
    const provider = model.provider;
    // A task default keeps the tenant's agent but is served by the MODEL's row, so that row decides
    // who funds it (TASK-1150 OD-7): a SYSTEM self-hosted row is platform spend billed to the tenant.
    const fundedBy = kind === 'tenant-default' || kind === 'platform-default' ? model : agent;
    const rowFunding: CandidateFunding = { fundingTier: fundingOfAgentRow(fundedBy) };
    if (!provider || !mayTenantHold('llm', provider)) return { fundingTier: fundingOfSelfHostedCandidate(fundedBy, model) };

    if (!this.credentials) {
      // TASK-862's resolver not wired: the agent resolver's own one-hop override serves the primary.
      if (agent.providerOverride?.provider === provider) {
        return { fundingTier: agent.fundingTier ?? rowFunding.fundingTier, providerOverride: agent.providerOverride };
      }
      return kind === 'primary' ? rowFunding : null;
    }

    // TASK-958 D-3 — "the model row names the connection". A row DECLARED on a
    // connection resolves THAT connection by id; a SYSTEM catalogue row names none
    // and keeps the provider-name cascade (which B1 narrowed to the tenant's DEFAULT
    // row), so every pre-958 binding resolves byte-for-byte as before.
    const connectionId = model.sourceConnectionId ?? null;
    try {
      // Called with THREE arguments when there is nothing to say, so an unbound
      // resolve stays indistinguishable from the pre-958 one.
      const binding = connectionId
        ? await this.credentials.resolve('llm', provider, tenantId, { connectionId })
        : await this.credentials.resolve('llm', provider, tenantId);
      if (binding) return { fundingTier: binding.fundingTier, providerOverride: { provider, ...binding.override } };
      // A NAMED connection that answered `null` is disabled or keyless: that
      // candidate is unusable, and it must never widen to the tenant's default —
      // "fall back to a different vendor account" is not what a binding means. A
      // PRIMARY therefore fails closed here (409 `TEXT_AGENT_UNRUNNABLE`) instead of
      // being forwarded on somebody else's key.
      if (connectionId) return null;
      return kind === 'primary' ? rowFunding : null;
    } catch (error) {
      if (kind === 'primary' || !(error instanceof ProviderVetoedException || error instanceof QuotaExceededException)) throw error;
      this.logger.warn({
        message: 'Text fallback provider credential refused; candidate left out of the chain',
        tenantId,
        agentSlug: agent.slug,
        provider,
        kind,
        reason: error instanceof ProviderVetoedException ? 'vetoed' : 'platform-default-not-entitled',
      });
      return null;
    }
  }
}
