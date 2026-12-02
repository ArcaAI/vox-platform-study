import { BadRequestException, ConflictException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AgentTask, AiModelRepository, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { PLATFORM_DEFAULTS_OFF, QuotaExceededException } from '@arcaai/exceptions';
import { fallbackOnNotFound } from '../../common/swallow-policy';
import type { AgentFundingTier, ResolvedAgent, ResolvedAgentModel, ResolvedTtsSpec } from '@arcaai/types';
import { readAgentFallbackGovernance } from '@arcaai/workflow-contract';
import { IAgentAssignmentService } from '../agent-assignment/IAgentAssignmentService';
import type { IAgentAssignmentService as IAgentAssignmentServicePort } from '../agent-assignment/IAgentAssignmentService';
import { IProviderConnectionService } from '../ai-provider-connection/IProviderConnectionService';
import type {
  IProviderConnectionService as IProviderConnectionServicePort,
  ProviderOverrides,
} from '../ai-provider-connection/IProviderConnectionService';
import { mayTenantHold } from '../ai-provider-connection/constants';
import { ProviderCredentialResolver } from '../ai-provider-connection/provider-credential-resolver';
import { ProviderVetoedException } from '../ai-provider-connection/provider-vetoed.exception';
import { IAiRoutingPolicyService } from '../ai-routing-policy/IAiRoutingPolicyService';
import type { IAiRoutingPolicyService as IAiRoutingPolicyServicePort } from '../ai-routing-policy/IAiRoutingPolicyService';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import { AgentResolverService, ConnectionIdentityLookup, providerOverrideKey } from './agent-resolver.service';
import { admitFallbackModel, admitSelectedModel, openModelGate, resolveTaskDefaults } from './inference-chain';
import type { RoutingReader } from './inference-chain';
import { readFollowPlatformDefaults, readInferenceRetryPolicy } from './inference-policy';
import { PLATFORM_DEFAULTS_OFF_REASON, PlatformDefaultsOffException } from './platform-defaults-off.exception';
import { effectiveAutoSwitch, fundingOfAgentRow, fundingOfSelfHostedCandidate } from './text-generation-spec';
import {
  TtsSpecBuildError,
  buildResolvedTtsSpec,
  fallbackTtsModelsOf,
  primaryTtsModelOf,
  selectTtsVoice,
  ttsEngineProvider,
  ttsParametersOf,
  ttsVoiceBindingsOf,
  type TtsCandidateSource,
} from './tts-spec';
import type { TtsCandidateKind, TtsSpecConnection } from '@arcaai/types';

export interface ResolveTtsSpecInput {
  tenantId: string;
  /** Explicit agent (lineage slug). Absent ⇒ the `AgentAssignment` cascade for `TEXT_TO_SPEECH`. */
  agentSlug?: string | null;
  departmentId?: string | null;
}

/** What ONE synthesis request needs from the gateway: the spec, plus the credentials that ride beside it. */
/**
 * TASK-958 — the identity of the connection that supplied ONE candidate's cloud
 * credential: the key it was filed under in `provider_overrides`, and the row it
 * came from (`null` on the "resolver not wired" and "primary with no credential"
 * paths, which name no row).
 */
interface CloudCredential {
  connectionKey: string;
  connectionId: string | null;
  connectionSlug: string | null;
}

/**
 * TASK-958 — the per-request state one chain resolution shares across its candidates:
 * the connection-row identities the wire key is derived from, and the credential already
 * resolved for each key.
 */
interface ChainContext {
  identities: ConnectionIdentityLookup;
  memo: Map<string, CloudCredential>;
}

export interface ResolvedTtsSession {
  spec: ResolvedTtsSpec;
  /** Decrypted BYO/platform cloud credentials keyed by engine — in-memory only, never persisted. */
  providerOverrides?: ProviderOverrides;
  /**
   * TASK-1168 (OD-2, AC-4) — `true` when the tenant's "Follow platform defaults" switch left the
   * platform-default tier out of the chain. On the session, not on `spec`: the spec is the
   * `extra='forbid'` `apps/tts` wire contract. OMITTED otherwise.
   */
  platformDefaultsOff?: true;
}

/**
 * TASK-879 — the ONE resolution from "speak this for tenant T" to a runnable `ResolvedTtsSpec`,
 * the TEXT_TO_SPEECH sibling of `AsrAgentResolverService` and `TextAgentResolverService`:
 *
 *  1. explicit `agentSlug` → a PUBLISHED, ACTIVE `TEXT_TO_SPEECH` agent visible to the tenant,
 *     else the `AgentAssignment` cascade `department → tenant → SYSTEM` — both through TASK-863's
 *     `AgentResolverService`, which owns the 404-over-403 posture (a foreign / unknown /
 *     unpublished slug is one 404);
 *  2. the ORDERED fallback chain (owner decision 2026-11-04, TASK-1150 OD-4, OD-14, OD-15): the
 *     agent's `parameters.fallback.agentSlug` when it names one (kind `fallback-agent`), else the
 *     agent's own `AgentModelFallback` chain (kind `fallback-model`); then the tenant's elected
 *     default for `tts.synthesize` (kind `tenant-default`), then the platform's (kind
 *     `platform-default`). Those two change ONLY model and provider: the agent stays, and no SYSTEM
 *     agent is read. A fallback that will not resolve DEGRADES to the next option — resilience
 *     configuration never blocks the primary synthesis;
 *  3. every candidate carries the NON-SECRET facts of the `AiProviderConnection` row that serves
 *     its engine — endpoint, region, timeout — with funding DERIVED from the tier that supplied
 *     the row. A self-hosted engine with NO enabled row carries `connection: null`, which is what
 *     `tts.<engine>.enabled` used to say: this deployment does not run that engine, so the
 *     runtime walks past it rather than routing into an engine the platform did not enable;
 *  4. every CLOUD engine in the chain gets its credential from TASK-862's
 *     `ProviderCredentialResolver` (`tts`, engine, tenant) as `provider_overrides` — the wire
 *     entry `apps/tts` already consumes. A veto / entitlement refusal on the PRIMARY propagates
 *     (fail closed); on a FALLBACK it leaves that candidate out of the chain, so a tenant that
 *     vetoed one vendor still synthesises on another.
 *
 * Replaces, on all three speech entry points: `TenantTtsConfigService.getEffective` (routing
 * chains, allowed providers, voice bindings, format/speed/sample-rate defaults) and the
 * whole-service `resolveTenantCloudOverrides` fold.
 */
/**
 * TASK-1150 — `apps/tts` types an entry `dict[str, str]`, so a column-backed number on it
 * (`max_concurrent`) answers 422. Stated here: the other services read that field as a number.
 */
function ttsWireEntry<T extends object>(entry: T): T {
  return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, typeof value === 'number' ? String(value) : value])) as T;
}

@Injectable()
export class TtsAgentResolverService {
  private readonly logger = new Logger(TtsAgentResolverService.name);

  constructor(
    private readonly agents: AgentResolverService,
    @Inject(IAgentAssignmentService) private readonly assignments: IAgentAssignmentServicePort,
    private readonly aiModelRepository: AiModelRepository,
    // Both optional so positional test construction and a stack without TASK-862's plane still
    // work: the spec then carries no connection block and no credential, and `apps/tts` fails
    // closed on the candidate rather than inventing an endpoint.
    @Optional() @Inject(IProviderConnectionService) private readonly connections?: IProviderConnectionServicePort,
    @Optional() private readonly credentials?: ProviderCredentialResolver,
    // TASK-1150 — tiers 2 and 3. Unwired, the chain stops at the agent's own fallback.
    @Optional() @Inject(IAiRoutingPolicyService) private readonly routing?: RoutingReader,
    // TASK-1150 — the `inference.retry.*` settings. Unwired, the spec states no retry policy.
    @Optional() private readonly effectiveSettings?: EffectiveSettingsService,
  ) {}

  async resolve(input: ResolveTtsSpecInput): Promise<ResolvedTtsSession> {
    const agent = await this.agents.resolve({
      tenantId: input.tenantId,
      task: AgentTask.TEXT_TO_SPEECH,
      agentSlug: input.agentSlug ?? null,
      departmentId: input.departmentId ?? null,
      // TASK-958 F11 — a chain plane: `applyCloudCredential` resolves a credential per
      // candidate and decides there what an unusable binding means.
      primaryBinding: 'mark',
    });
    return this.resolveFromAgent(agent, input.tenantId);
  }

  /** The chain for an agent the caller already resolved. */
  async resolveFromAgent(agent: ResolvedAgent, tenantId: string): Promise<ResolvedTtsSession> {
    if (agent.task !== AgentTask.TEXT_TO_SPEECH) {
      throw new BadRequestException(`Agent '${agent.slug}' is a ${agent.task} agent; a speech spec needs TEXT_TO_SPEECH.`);
    }
    const primaryModel = primaryTtsModelOf(agent);
    if (!primaryModel) {
      throw new ConflictException({
        code: 'TTS_AGENT_UNRUNNABLE',
        message: `Agent '${agent.slug}' v${agent.versionNumber} resolved no primary text-to-speech model; republish it on a registered model.`,
      });
    }

    const overrides: ProviderOverrides = {};
    // TASK-958 — ONE masked connection read and ONE decrypt per connection, shared by every
    // candidate of this chain. Both are per-request state, so they are built here rather
    // than held on the service: a credential must never outlive the request that resolved it.
    const context: ChainContext = { identities: new ConnectionIdentityLookup(this.connections, 'tts', tenantId), memo: new Map() };
    const governance = readAgentFallbackGovernance(agent.compiledConfig.parameters);
    // TASK-1166 — plan limits, the tenant's switch-offs and suspended connections, for every tier.
    const gate = await openModelGate(this.credentials, tenantId);
    await gate.prefetch([primaryModel, ...fallbackTtsModelsOf(agent)], 'tts');
    const admitted = await admitSelectedModel(gate, primaryModel, 'tts', governance.autoSwitch, { tenantId, agentSlug: agent.slug }, this.logger);
    const selected = admitted ? await this.source(agent, primaryModel, 'primary', tenantId, overrides, context) : null;

    const chain: TtsCandidateSource[] = [];
    const push = (source: TtsCandidateSource | null): void => {
      if (source) chain.push(source);
    };
    const admitFallback = (owner: ResolvedAgent, model: ResolvedAgentModel, kind: string) =>
      admitFallbackModel(gate, model, 'tts', { tenantId, agentSlug: owner.slug, kind }, this.logger);

    if (governance.agentSlug && governance.agentSlug !== agent.slug) {
      const fallbackAgent = await this.tryResolveAgent(tenantId, governance.agentSlug, 'fallback agent', agent.slug);
      const model = fallbackAgent ? primaryTtsModelOf(fallbackAgent) : undefined;
      if (fallbackAgent && model && (await admitFallback(fallbackAgent, model, 'fallback-agent'))) {
        push(await this.source(fallbackAgent, model, 'fallback-agent', tenantId, overrides, context));
      }
    } else {
      for (const model of fallbackTtsModelsOf(agent)) {
        if (await admitFallback(agent, model, 'fallback-model')) push(await this.source(agent, model, 'fallback-model', tenantId, overrides, context));
      }
    }

    // TASK-1150 (owner decision 2026-11-04, OD-4, OD-15, reversing TASK-890 OD-M's "the chain stops
    // at the agent") — tiers 2 and 3 are read from the task election, for the model only.
    // TASK-1168 OD-3 — the tenant's toggle decides, whoever funds the primary. OD-2 — the tenant's
    // "Follow platform defaults" switch decides whether the platform tier is read at all.
    const autoSwitch = effectiveAutoSwitch(governance.autoSwitch);
    let platformDefaultsOff = false;
    if (autoSwitch) {
      const followPlatformDefaults = await readFollowPlatformDefaults(this.effectiveSettings, tenantId, 'tts.synthesize', this.logger);
      const elected = await resolveTaskDefaults(this.routing, tenantId, 'tts.synthesize', this.logger, { gate, service: 'tts', followPlatformDefaults });
      platformDefaultsOff = elected.platformDefaultsDropped;
      for (const { kind, model } of elected.defaults) {
        push(await this.source(agent, model, kind, tenantId, overrides, context));
      }
    }

    // TASK-1150 7c — a primary whose named connection cannot serve is skipped, so the next one serves.
    const primary = selected ?? (autoSwitch ? chain.shift() : undefined);
    if (!primary && platformDefaultsOff) {
      // TASK-1168 AC-4 — nothing is left, and the platform default was not tried because of the switch.
      this.logger.warn({
        message: 'Speech chain exhausted with the platform default left out',
        code: PLATFORM_DEFAULTS_OFF,
        reason: PLATFORM_DEFAULTS_OFF_REASON,
        tenantId,
        taskKey: 'tts.synthesize',
        agentSlug: agent.slug,
      });
      throw new PlatformDefaultsOffException('tts.synthesize', agent.slug);
    }
    if (!primary) {
      throw new ConflictException({
        code: 'TTS_AGENT_UNRUNNABLE',
        message: `Agent '${agent.slug}' v${agent.versionNumber} could not be resolved to a runnable engine.`,
      });
    }
    if (!selected) {
      this.logger.warn({
        message: 'Speech primary left out of the chain; the next candidate serves',
        tenantId,
        agentSlug: agent.slug,
        modelSlug: primaryModel.slug,
        reason: admitted ? 'primary-connection-unavailable' : 'primary-model-unavailable',
      });
    }

    const retry = await readInferenceRetryPolicy(this.effectiveSettings, tenantId, this.logger);
    let spec: ResolvedTtsSpec;
    try {
      spec = buildResolvedTtsSpec({ primary, chain, autoSwitch: governance.autoSwitch, retry });
    } catch (error) {
      if (error instanceof TtsSpecBuildError) throw new ConflictException({ code: 'TTS_AGENT_UNRUNNABLE', message: error.message });
      throw error;
    }

    // Only the engines the spec actually kept may carry a credential: the chain de-dupes by
    // dispatch endpoint, so a dropped duplicate must not leave a key on the wire for an engine
    // nothing will route to.
    // TASK-958 — by CONNECTION KEY, which is what the map is keyed by: with two
    // accounts of one vendor in the chain, filtering by provider NAME would keep or
    // drop both together.
    const kept = new Set(
      [spec.primary, ...spec.fallback.chain].map((candidate) => candidate.connectionKey ?? candidate.model.provider).filter((p): p is string => !!p),
    );
    for (const key of Object.keys(overrides)) {
      if (!kept.has(key)) delete overrides[key];
      else overrides[key] = ttsWireEntry(overrides[key]);
    }
    return {
      spec,
      ...(Object.keys(overrides).length > 0 ? { providerOverrides: overrides } : {}),
      ...(platformDefaultsOff ? { platformDefaultsOff: true as const } : {}),
    };
  }

  private async tryResolveAgent(tenantId: string, slug: string, role: string, primarySlug: string): Promise<ResolvedAgent | null> {
    try {
      return await this.agents.resolve({ tenantId, task: AgentTask.TEXT_TO_SPEECH, agentSlug: slug, departmentId: null, primaryBinding: 'mark' });
    } catch (error) {
      this.logger.warn({
        message: `Speech ${role} did not resolve; continuing without it`,
        tenantId,
        agentSlug: primarySlug,
        fallbackAgentSlug: slug,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * One candidate source: the model's `_metadata`, the connection that serves its engine, and the
   * funding tier DERIVED from the row that supplied it. `null` drops the candidate — reserved for
   * a cloud FALLBACK whose credential is vetoed, un-entitled or absent (it could only 401).
   */
  private async source(
    agent: ResolvedAgent,
    model: ResolvedAgentModel,
    kind: TtsCandidateKind,
    tenantId: string,
    overrides: ProviderOverrides,
    context: ChainContext,
  ): Promise<TtsCandidateSource | null> {
    const metaData = await this.metaDataFor(model, tenantId);
    const engine = ttsEngineProvider(model, metaData);

    // TASK-1150 AC-26 — a task default was not authored against this agent's voice, so one that
    // declares voices without it is skipped. A model that declares none is unknown, which is allowed.
    // The agent's own fallback list is walked past at run time (`tts.spec.candidate_chain`).
    const voices = ttsVoiceBindingsOf(metaData);
    const voice = ttsParametersOf(agent.compiledConfig.parameters).voice;
    const isTaskDefault = kind === 'tenant-default' || kind === 'platform-default';
    if (isTaskDefault && voice && voices.length > 0 && !selectTtsVoice(voices, voice)) {
      this.logger.warn({
        message: 'Speech candidate skipped: it cannot serve this request',
        tenantId,
        agentSlug: agent.slug,
        modelSlug: model.slug,
        kind,
        reason: 'voice-not-declared',
      });
      return null;
    }

    // TASK-958 D-3 — the MODEL ROW names the account. A row declared on a connection
    // resolves THAT connection; a SYSTEM catalogue row names none and keeps the
    // provider-name cascade (B1 narrowed it to the tenant's DEFAULT row).
    const boundConnectionId = model.sourceConnectionId ?? null;
    let credential: CloudCredential | null = null;
    if (engine && mayTenantHold('tts', engine)) {
      credential = await this.applyCloudCredential(agent, engine, kind, tenantId, overrides, boundConnectionId, context);
      if (!credential) return null;
    }

    // TASK-958 D-4/F6 — the key `provider_overrides` is keyed by, and the key
    // `apps/tts` reads its entry under. `engine` for a platform/default row, so a
    // pre-958 payload is byte-identical; `engine:slug` for a named sibling, which is
    // a namespace a provider id can never reach into.
    const connectionKey = credential?.connectionKey ?? engine ?? undefined;
    const connection = engine ? await this.connectionFor(engine, tenantId, credential) : null;
    // A task default keeps the agent but is served by the MODEL's row, so that row decides who
    // funds it (TASK-1150 OD-7): a SYSTEM self-hosted engine is platform spend billed to the tenant.
    const fundedBy = isTaskDefault ? model : agent;
    const fundingOfRow = engine && mayTenantHold('tts', engine) ? fundingOfAgentRow(fundedBy) : fundingOfSelfHostedCandidate(fundedBy, model);
    const fundingTier: AgentFundingTier = (connectionKey ? overrides[connectionKey]?.funding : undefined) ?? (connection ? connection.funding : fundingOfRow);

    return { agent, model, kind, metaData, connection, fundingTier, ...(connectionKey ? { connectionKey } : {}) };
  }

  /**
   * Resolve the cloud credential for `engine` into `overrides`. Returns whether the candidate may
   * stay in the chain.
   *
   * The PRIMARY is never dropped for a credential reason — a veto propagates as a 409, and "no
   * credential anywhere" stays attributable at `apps/tts` (which refuses the engine) rather than
   * being hidden here as a silently shorter chain.
   */
  private async applyCloudCredential(
    agent: ResolvedAgent,
    engine: string,
    kind: TtsCandidateKind,
    tenantId: string,
    overrides: ProviderOverrides,
    boundConnectionId: string | null,
    context: ChainContext,
  ): Promise<CloudCredential | null> {
    // TASK-958 (correctness #5) — the key is known BEFORE the decrypt, because it is a
    // property of the ROW, so a chain naming one connection twice resolves it once. It
    // also keeps a fallback candidate in the chain when the credential it needs is the
    // one the primary already resolved — the `!this.credentials` path below could only
    // answer for the agent that CARRIED the one-hop override, and dropped the rest.
    const bound = boundConnectionId ? await context.identities.byId(boundConnectionId) : null;
    const plannedKey = boundConnectionId ? (bound ? providerOverrideKey(engine, bound) : null) : engine;
    if (plannedKey) {
      const memoised = context.memo.get(plannedKey);
      if (memoised) return memoised;
    }

    const remember = (credential: CloudCredential): CloudCredential => {
      context.memo.set(credential.connectionKey, credential);
      return credential;
    };

    if (!this.credentials) {
      // TASK-862's resolver is not wired: the agent resolver's own one-hop override serves.
      const own = agent.providerOverride;
      if (own && own.provider === engine) {
        const { provider: _provider, ...entry } = own;
        const slug = typeof entry.connection_slug === 'string' ? entry.connection_slug : engine;
        const key = boundConnectionId ? providerOverrideKey(engine, { slug, isDefault: bound?.isDefault }) : engine;
        overrides[key] = entry as ProviderOverrides[string];
        return remember({
          connectionKey: key,
          connectionId: typeof entry.connection_id === 'string' ? entry.connection_id : null,
          connectionSlug: slug,
        });
      }
      return kind === 'primary' ? { connectionKey: engine, connectionId: null, connectionSlug: null } : null;
    }
    try {
      const binding = boundConnectionId
        ? await this.credentials.resolve('tts', engine, tenantId, { connectionId: boundConnectionId })
        : await this.credentials.resolve('tts', engine, tenantId);
      if (binding) {
        const slug = typeof binding.override.connection_slug === 'string' ? binding.override.connection_slug : engine;
        // An UNBOUND resolve can only have been answered by the tenant's DEFAULT row or by
        // the platform's, so it keeps the bare engine key whatever the row is called.
        const key = boundConnectionId ? providerOverrideKey(engine, { slug, isDefault: bound?.isDefault }) : engine;
        overrides[key] = binding.override;
        // TASK-958 F12 — the id comes off the ENTRY, the one value that also travels to
        // `apps/tts`, so the spec block and the credential cannot name different rows.
        const connectionId = typeof binding.override.connection_id === 'string' ? binding.override.connection_id : binding.connectionId;
        return remember({ connectionKey: key, connectionId, connectionSlug: slug });
      }
      // A NAMED connection that answered `null` is disabled or keyless: THAT candidate
      // is unusable and must never widen to the tenant's default — even for a primary,
      // which then fails closed at `buildResolvedTtsSpec` rather than synthesising on
      // an account the binding did not name.
      if (boundConnectionId) return null;
      return kind === 'primary' ? { connectionKey: engine, connectionId: null, connectionSlug: null } : null;
    } catch (error) {
      if (kind === 'primary' || !(error instanceof ProviderVetoedException || error instanceof QuotaExceededException)) throw error;
      this.logger.warn({
        message: 'Speech fallback provider credential refused; candidate left out of the chain',
        tenantId,
        agentSlug: agent.slug,
        provider: engine,
        kind,
        reason: error instanceof ProviderVetoedException ? 'vetoed' : 'platform-default-not-entitled',
      });
      return null;
    }
  }

  /**
   * The connection row that serves `engine`, projected onto the wire block. `null` =
   * no enabled row.
   *
   * TASK-958 — when the candidate is bound to a NAMED connection the endpoint facts
   * come from THAT row (`options.connectionId`), not from the provider-name cascade,
   * so a sibling's `baseUrl`/`region`/`timeoutS` cannot be read off the default. The
   * row's IDENTITY comes from the credential that already resolved it, which is the
   * one place it is decided.
   */
  private async connectionFor(engine: string, tenantId: string, credential: CloudCredential | null): Promise<TtsSpecConnection | null> {
    if (!this.connections) return null;
    const resolved = credential?.connectionId
      ? await this.connections.resolveConnection('tts', engine, tenantId, { connectionId: credential.connectionId })
      : await this.connections.resolveConnection('tts', engine, tenantId);
    if (!resolved) return null;
    return {
      provider: engine,
      baseUrl: resolved.baseUrl ?? null,
      region: resolved.region ?? null,
      timeoutS: resolved.timeoutS ?? null,
      funding: resolved.source === 'tenant' ? 'tenant' : 'platform',
      // OMIT-WHEN-ABSENT, matching `tts.spec.TtsSpecConnection.OPTIONAL_FIELDS`.
      ...(credential?.connectionId ? { connectionId: credential.connectionId } : {}),
      ...(credential?.connectionSlug ? { connectionSlug: credential.connectionSlug } : {}),
    };
  }

  /** `AiModel._metadata` for a materialised model — voices and artifact paths the loader needs. */
  private async metaDataFor(model: ResolvedAgentModel, tenantId: string): Promise<unknown> {
    const lookup = (scopeTenantId: string) =>
      this.aiModelRepository.findBySlug(scopeTenantId, model.slug).catch(
        fallbackOnNotFound(null, {
          logger: this.logger,
          message: 'TTS model metadata lookup failed',
          meta: { modelSlug: model.slug, tenantId: scopeTenantId },
        }),
      );
    const own = tenantId === SYSTEM_TENANT_ID ? null : await lookup(tenantId);
    const row = own ?? (await lookup(SYSTEM_TENANT_ID));
    return row?.metaData ?? null;
  }
}
