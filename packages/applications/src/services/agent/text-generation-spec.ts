/**
 * TASK-876 — the resolved TEXT_GENERATION contract, the text counterpart of `ResolvedAsrSpec`.
 *
 * PURE: no I/O, no DI. `TextAgentResolverService` folds a TASK-863 `ResolvedAgent` (already
 * tenant-scoped, models already materialised) into ONE primary candidate plus an ORDERED
 * fallback chain; the helpers here decide what a candidate IS so the runtime lanes (the live
 * loop, the Temporal `core.agent` activity, every `resolveTextSelection` caller) read one shape.
 *
 * Reference-only rule holds: a candidate carries the model's provider-native id
 * (`wireModelId` — TASK-890 §3.1 re-pointed routing off the locator `sourceUri`), the provider
 * name apps/text registers, the agent's resolved instruction and parameters, and the funding tier
 * DERIVED from the row that serves it — never a credential of its own beyond the one-hop
 * `providerOverride` the agent resolver already produces.
 */
import type { AgentCompiledConfig, AgentFundingTier, InferenceRetryPolicy, ResolvedAgent, ResolvedAgentModel, ResolvedAgentProviderOverride } from '@arcaai/types';
import { SYSTEM_TENANT_ID, type AiModelEntity } from '@arcaai/domains';
import { declaredContextLengthOf } from '../ai-model/serving-profile.util';

export const RESOLVED_TEXT_SPEC_SCHEMA_VERSION = 1 as const;

/**
 * Where a candidate sits in the chain. `tenant-default` and `platform-default` (TASK-1150) are the
 * task elections: the agent stays, only model and provider change.
 */
export type TextCandidateKind = 'primary' | 'fallback-agent' | 'fallback-model' | 'tenant-default' | 'platform-default';

export interface ResolvedTextCandidate {
  kind: TextCandidateKind;
  agent: {
    slug: string;
    versionId: string;
    versionNumber: number;
    /** The tenant that OWNS the agent row (SYSTEM for the platform default). */
    tenantId: string;
    source: ResolvedAgent['source'];
  };
  modelSlug: string;
  /** The provider as apps/text registers it (`azure` → `azure-openai`). */
  provider: string;
  /** The provider-native model id (`AiModel.wireModelId`) — what actually goes on the wire. */
  model: string;
  /**
   * `AiModel.deploymentKind` of the row serving this candidate — what decides the egress
   * `provider_locality` stamped on its `/generate` body. Omitted when the row carries none.
   */
  deploymentKind?: string;
  resolvedPrompt: AgentCompiledConfig['resolvedPrompt'];
  instruction: Record<string, unknown> | null;
  parameters: Record<string, unknown>;
  tools: AgentCompiledConfig['tools'];
  /** DERIVED from the row that serves this candidate — never stamped by a call site. */
  fundingTier: AgentFundingTier;
  /** The one-hop cloud credential for `provider`, when a tier holds one. Never persisted. */
  providerOverride?: ResolvedAgentProviderOverride;
  /**
   * TASK-947 R1 #1 — the agent's FROZEN context schema (`compiledConfig.contextSchema`), so the
   * realtime lane can apply the same single-kind `context` unwrap the invocation route, the bench
   * and the durable lane apply. `null` when the agent pins none. The Python fallback candidate
   * ignores unknown fields, so the wire is unchanged for it.
   */
  contextSchema: AgentCompiledConfig['contextSchema'] | null;
  /**
   * The candidate agent's OWN declared output schema (`compiledConfig.outputSchema`), `null` when
   * it declares none. A fallback that serves under a different agent must be held to that agent's
   * contract; a consumer widens to the primary's schema only when this is `null`.
   */
  outputSchema: Record<string, unknown> | null;
  /**
   * TASK-1150 — the context window the serving row declares, which decides whether a note plan
   * sized for another model fits this candidate. OMITTED when the row declares none: unknown, never
   * guessed.
   */
  contextLength?: number;
}

export interface ResolvedTextFallback {
  /**
   * The EFFECTIVE switch decision (`effectiveAutoSwitch`): the tenant's own toggle, on any primary
   * (TASK-1168 OD-3). A consumer reads it verbatim. `false` here means "this call runs the primary
   * and stops"; `true` means "walk the chain".
   */
  autoSwitch: boolean;
  /**
   * TASK-1168 (OD-2, AC-4) — `true` when the tenant's "Follow platform defaults" switch left the
   * platform-default tier out of `chain`. A walker that runs out names the failure
   * `PLATFORM_DEFAULTS_OFF` instead of the generic one. OMITTED otherwise.
   */
  platformDefaultsOff?: true;
  /**
   * Ordered: explicit fallback agent | the agent's own model chain, then the tenant's task default,
   * then the platform's (TASK-1150 OD-4).
   *
   * There is no `switchAfterConsecutiveFailures` here, and that is deliberate: both TEXT lanes
   * are per-call (the live flush, and the `core.agent` / `generate` activities) and switch on the
   * FIRST failure of the call they are in, keeping no cross-call state a threshold could count.
   * A threshold belongs to a SESSION-scoped runtime — which is what the ASR block has and this
   * one does not. Owner rule: no dead knobs.
   */
  chain: ResolvedTextCandidate[];
  /**
   * TASK-1150 — how hard each candidate is tried and how long the walk may start attempts.
   * OMITTED when the settings could not be read: the runtime then keeps its own behaviour.
   */
  retry?: InferenceRetryPolicy;
  /**
   * TASK-1150 — the resolved primary, for the worker lanes that otherwise know only the snapshotted
   * provider and model. Its override is what sends the call to the row the agent bound.
   */
  primary?: ResolvedTextCandidate;
}

export interface ResolvedTextGenerationSpec {
  schemaVersion: typeof RESOLVED_TEXT_SPEC_SCHEMA_VERSION;
  /** The agent the primary came from, exactly as `AgentResolverService.resolve` returned it. */
  agent: ResolvedAgent;
  primary: ResolvedTextCandidate;
  fallback: ResolvedTextFallback;
}

/**
 * What the internal resolve route returns for a TEXT_GENERATION agent: the TASK-863 shape plus
 * the PRIMARY candidate and the fallback block, so the harness `core.agent` activity can walk the
 * chain without a second resolution (`api_client.py`).
 *
 * `textPrimary` exists because `ResolvedAgent.fundingTier` is set ONLY for a cloud BYO override —
 * a self-hosted platform primary carries `null` there, while its own fallback candidates carry a
 * DERIVED tier. Shipping the primary as a candidate makes both ends of the chain attributable by
 * the same rule (`row.tenantId === SYSTEM_TENANT_ID`), so metering cannot disagree with itself
 * between the primary attempt and the fallback attempt of one call.
 */
export type ResolvedTextGenerationAgent = ResolvedAgent & { textPrimary: ResolvedTextCandidate; textFallback: ResolvedTextFallback };

/** The catalog seeds `azure`; apps/text registers `azure-openai`. The connection plane stays keyed by `azure`. */
export function textWireProvider(provider: string): string {
  return provider === 'azure' ? 'azure-openai' : provider;
}

/**
 * Funding for a candidate served by NO provider connection (a self-hosted model) is a pure
 * function of WHOSE agent row serves it — the same rule `AiRoutingPolicyService.fundRow`
 * applies to a routing row without a connection: SYSTEM → platform, anything else → tenant.
 */
export function fundingOfAgentRow(agent: Pick<ResolvedAgent, 'tenantId'>): AgentFundingTier {
  return agent.tenantId === SYSTEM_TENANT_ID ? 'platform' : 'tenant';
}

/**
 * TASK-1150 (AC-24) — funding of a candidate no credential answers for: a SYSTEM engine is platform
 * spend whoever's agent runs on it, and a tenant's cloned agent does not make it the tenant's. Only
 * for a self-hosted engine: a cloud candidate's funding comes off the credential that serves it.
 */
export function fundingOfSelfHostedCandidate(agent: Pick<ResolvedAgent, 'tenantId'>, model: Pick<ResolvedAgentModel, 'tenantId'>): AgentFundingTier {
  return fundingOfAgentRow(model.tenantId === SYSTEM_TENANT_ID ? (model as Pick<ResolvedAgent, 'tenantId'>) : agent);
}

export function primaryModelOf(agent: ResolvedAgent): ResolvedAgentModel | undefined {
  return agent.models.find((entry) => entry.role === 'primary');
}

/** The agent's own `AgentModelFallback` chain, in priority order. */
export function fallbackModelsOf(agent: ResolvedAgent): ResolvedAgentModel[] {
  return agent.models.filter((entry) => entry.role === 'fallback').sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
}

export interface CandidateFunding {
  fundingTier: AgentFundingTier;
  providerOverride?: ResolvedAgentProviderOverride;
}

/**
 * The override entry a candidate travels with, minus anything the MODEL ROW already decides.
 *
 * TASK-890 §3.7a: a TENANT-owned `AiModel` row is a connection-DECLARED deployment by
 * construction — the tenant plane owns no engine and stages no weights, so `providerClassOf`
 * classifies every tenant row `cloud-byo`. For Azure that matters on the wire:
 * `azure_openai.py` prefers `override.deployment_name` over the request's `model`, so shipping
 * the connection's single `deploymentName` alongside a tenant-declared model would send the
 * connection's deployment no matter which model the agent bound. Dropping the field lets the
 * request's model reach Azure, which is the whole point of declaring more than one.
 *
 * A SYSTEM row keeps the field: there the connection's `deploymentName` names the PLATFORM
 * deployment and no per-model declaration exists to disagree with it.
 */
function overrideForModel(
  model: ResolvedAgentModel,
  providerOverride: ResolvedAgentProviderOverride | undefined,
): ResolvedAgentProviderOverride | undefined {
  if (!providerOverride || model.tenantId === SYSTEM_TENANT_ID) return providerOverride;
  const { deployment_name: _declaredByTheRow, ...rest } = providerOverride;
  return rest as ResolvedAgentProviderOverride;
}

/**
 * TASK-1150 AC-13 — the body fields that send a call to the resolved candidate's OWN connection.
 * Enrichment looks a body with none up by provider NAME, which answers with the tenant's DEFAULT
 * row, so a candidate holding an override must carry it. Empty for a candidate with none.
 */
export function providerOverridesBody(candidate: { provider?: string; providerOverride?: ResolvedAgentProviderOverride }): {
  provider_overrides?: Record<string, Omit<ResolvedAgentProviderOverride, 'provider'>>;
} {
  if (!candidate.provider || !candidate.providerOverride) return {};
  const { provider: _overrideProvider, ...entry } = candidate.providerOverride;
  return { provider_overrides: { [candidate.provider]: entry } };
}

/**
 * One candidate from an agent + one of its materialised models. `null` when the model declares no
 * ROUTED id (`wireModelId`) — such a row cannot be invoked at all, which is exactly what a missing
 * `sourceUri` used to mean here before the §3.1 repoint.
 */
export function toTextCandidate(
  agent: ResolvedAgent,
  model: ResolvedAgentModel,
  kind: TextCandidateKind,
  funding: CandidateFunding,
): ResolvedTextCandidate | null {
  const wireModelId = model.wireModelId?.trim();
  if (!wireModelId) return null;
  const providerOverride = overrideForModel(model, funding.providerOverride);
  const compiled = agent.compiledConfig;
  const contextLength = declaredContextLengthOf({ metaData: model.metaData as AiModelEntity['metaData'] });
  return {
    kind,
    agent: { slug: agent.slug, versionId: agent.agentVersionId, versionNumber: agent.versionNumber, tenantId: agent.tenantId, source: agent.source },
    modelSlug: model.slug,
    provider: textWireProvider(model.provider ?? 'local'),
    model: wireModelId,
    ...(model.deploymentKind ? { deploymentKind: model.deploymentKind } : {}),
    resolvedPrompt: compiled.resolvedPrompt ?? null,
    instruction: compiled.instruction ?? null,
    parameters: compiled.parameters ?? {},
    tools: compiled.tools ?? [],
    fundingTier: funding.fundingTier,
    ...(providerOverride ? { providerOverride } : {}),
    contextSchema: compiled.contextSchema ?? null,
    outputSchema: compiled.outputSchema && typeof compiled.outputSchema === 'object' ? compiled.outputSchema : null,
    ...(contextLength !== null ? { contextLength } : {}),
  };
}

/**
 * The EFFECTIVE fallback switch for a resolved spec: the tenant's own toggle, whoever funds the
 * primary.
 *
 * Owner decision TASK-1168 OD-3 (2026-11-10) retired the TASK-870 #4 funding exception, under which
 * the toggle was ignored on a platform-funded primary and the chain always walked. The tenant's
 * choice now wins everywhere: `false` runs the primary and stops, on BYO and platform-funded
 * primaries alike.
 *
 * Kept as the ONE place the effective value is computed, so `ResolvedTextFallback.autoSwitch` still
 * carries the answer and no runtime lane derives it again.
 */
export function effectiveAutoSwitch(toggle: boolean): boolean {
  return toggle;
}

/**
 * What a candidate actually DISPATCHES TO: provider, provider-native model, and the credential
 * that reaches it (its funding tier, plus the one-hop override's endpoint fields). Two candidates
 * sharing this key are the same endpoint, however different the agent rows behind them are.
 *
 * The credential is part of the key on purpose: a tenant's own Azure deployment and the
 * platform's Azure account can name the same provider and the same model id and still be
 * different endpoints with different quotas — falling back from one to the other is real HA, not
 * a retry.
 */
function candidateEndpointKey(candidate: ResolvedTextCandidate): string {
  const override = candidate.providerOverride;
  return [
    candidate.provider,
    candidate.model,
    candidate.fundingTier,
    override?.base_url ?? '',
    override?.deployment_name ?? '',
    // TASK-958 — WHICH account. Two connections of one vendor may name the same
    // endpoint and the same model id and still be different accounts with separate
    // keys and separate quotas, so falling back from one to the other is real HA.
    // Without this the chain would de-dupe them into a retry against the account
    // that just failed. Empty for every pre-958 candidate, so the key is unchanged.
    override?.connection_id ?? '',
  ].join('::');
}

/**
 * Two candidates are the same runnable thing when they would dispatch to the same ENDPOINT — not
 * merely when they come from the same agent row.
 *
 * The chain exists to survive a provider outage, so a second agent that happens to bind the same
 * provider + model id behind the same credential is a retry against the dead endpoint the walk is
 * trying to escape. (The agent-version + model-slug equality is kept as a belt-and-braces case
 * for a registry row that carries no provider.)
 */
export function sameCandidate(a: ResolvedTextCandidate, b: ResolvedTextCandidate): boolean {
  if (candidateEndpointKey(a) === candidateEndpointKey(b)) return true;
  return a.agent.versionId === b.agent.versionId && a.modelSlug === b.modelSlug;
}
