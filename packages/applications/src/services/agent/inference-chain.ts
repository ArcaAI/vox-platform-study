/**
 * TASK-1150 — what the three chains (text, STT, TTS) share.
 *
 * The order is: selected model, the agent's own fallback, tenant task default, platform task
 * default (OD-4, OD-14). Tiers 2 and 3 change only model and provider and keep the tenant's own
 * agent (OD-15), so nothing here reads a SYSTEM agent or prompt: a routing policy names a MODEL.
 */
import type { Logger } from '@nestjs/common';
import type { AiModelEntity } from '@arcaai/domains';
import type { ResolvedAgentModel } from '@arcaai/types';
import {
  EligibilityGateUnavailableException,
  ModelUnavailableException,
  type GateModel,
  type ModelGateCheck,
  type TenantModelGate,
} from '../ai-model/model-availability';
import type { ProviderService } from '../ai-provider-connection/constants';
import { TaskSelectionVetoedError } from '../ai-routing-policy/task-selection-veto';
import type { IAiRoutingPolicyService } from '../ai-routing-policy/IAiRoutingPolicyService';
import { toResolvedModel } from './agent-resolver.service';
import { PLATFORM_DEFAULTS_OFF_REASON } from './platform-defaults-off.exception';

export type InferenceTaskKey = 'text.generation' | 'stt.transcribe' | 'tts.synthesize';
export type TaskDefaultKind = 'tenant-default' | 'platform-default';

export interface TaskDefaultModel {
  kind: TaskDefaultKind;
  model: ResolvedAgentModel;
}

/** `resolveOrderedDefaults` is optional so a reader that predates TASK-1166 keeps one row per tier. */
export type RoutingReader = Pick<IAiRoutingPolicyService, 'resolveDefault'> & Partial<Pick<IAiRoutingPolicyService, 'resolveOrderedDefaults'>>;

export interface TaskDefaultOptions {
  /**
   * TASK-1166 — the tenant's model gate; a model it refuses is skipped at both tiers.
   * TASK-1188 Phase 2 follow-up — REQUIRED when a routing reader is given: without it the defaults
   * fail closed (503 `ELIGIBILITY_GATE_UNAVAILABLE`) instead of being admitted unchecked.
   */
  gate?: ModelGateCheck | null;
  /** The connection service the plane serves on (`llm`, `stt`, `tts`), for the provider opt-out. */
  service?: ProviderService;
  /**
   * TASK-1168 (OD-2) — the tenant's "Follow platform defaults" value for this task
   * (`readFollowPlatformDefaults`). `false` leaves the platform-default tier out; the tenant tier
   * stays. The tier is still read, so the caller can tell whether the switch dropped anything. Absent means `true`, which is the behaviour before the switch existed.
   */
  followPlatformDefaults?: boolean;
}

/**
 * Tier 2 and tier 3, in order. A tenant that vetoed its own election refuses both (AC-24). Any
 * other fault leaves them out: resilience configuration never blocks the primary. A tenant whose
 * "Follow platform defaults" switch is off for the task (TASK-1168) gets the tenant tier only.
 *
 * TASK-1166 OD-5 — every live routing row of each tier, the elected default first and then by
 * `priority`, at most 3 per tier; a model already listed is not repeated (the caller's own `push`
 * de-duplicates against the agent's chain). A model the tenant may not use (not in its plan,
 * switched off, its connection suspended) is skipped, so the next default serves.
 */
export async function resolveTaskDefaultModels(
  routing: RoutingReader | undefined,
  tenantId: string,
  taskKey: InferenceTaskKey,
  logger: Pick<Logger, 'warn'>,
  options: TaskDefaultOptions = {},
): Promise<TaskDefaultModel[]> {
  return (await resolveTaskDefaults(routing, tenantId, taskKey, logger, options)).defaults;
}

/** {@link resolveTaskDefaultModels}, plus whether the switch dropped a platform default (TASK-1168). */
export interface TaskDefaultsResolution {
  defaults: TaskDefaultModel[];
  /**
   * `true` only when `followPlatformDefaults` was `false` AND the platform tier had at least one
   * model for the task, so the switch, not an absent platform default, is why it is missing.
   */
  platformDefaultsDropped: boolean;
}

export async function resolveTaskDefaults(
  routing: RoutingReader | undefined,
  tenantId: string,
  taskKey: InferenceTaskKey,
  logger: Pick<Logger, 'warn'>,
  options: TaskDefaultOptions = {},
): Promise<TaskDefaultsResolution> {
  if (!routing) return { defaults: [], platformDefaultsDropped: false };
  const gate = options.gate;
  if (!gate) throw new EligibilityGateUnavailableException(`task defaults for '${taskKey}': no model gate`);
  const followPlatformDefaults = options.followPlatformDefaults !== false;
  let tiers: Array<{ kind: TaskDefaultKind; models: AiModelEntity[] }>;
  try {
    tiers = await readTiers(routing, tenantId, taskKey);
  } catch (error) {
    logger.warn({
      message: 'Task defaults left out of the inference chain',
      tenantId,
      taskKey,
      reason: error instanceof TaskSelectionVetoedError ? 'tenant-vetoed-election' : 'lookup-failed',
      error: error instanceof Error ? error.name : 'unknown',
    });
    return { defaults: [], platformDefaultsDropped: false };
  }

  // TASK-1168 — the switch drops the platform tier. It counts only when that tier had a model.
  let platformDefaultsDropped = false;
  if (!followPlatformDefaults) {
    platformDefaultsDropped = tiers.some(({ kind, models }) => kind === 'platform-default' && models.length > 0);
    tiers = tiers.filter(({ kind }) => kind !== 'platform-default');
    if (platformDefaultsDropped) {
      logger.warn({ message: 'Platform default left out of the inference chain', tenantId, taskKey, reason: PLATFORM_DEFAULTS_OFF_REASON });
    }
  }

  // TASK-1188 C-5 — one batch of engine reads for every default, before the walk checks them one by one.
  await gate.prefetch?.(
    tiers.flatMap(({ models }) => models),
    options.service ?? null,
  );
  const out: TaskDefaultModel[] = [];
  const seen = new Set<string>();
  for (const { kind, models } of tiers) {
    for (const model of models) {
      const key = model.id ?? `${model.tenantId}:${model.slug}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const verdict = await gate.check(model, options.service ?? null);
      if (!verdict.available) {
        logger.warn({ message: 'Task default skipped: not available to this tenant', tenantId, taskKey, kind, modelSlug: model.slug, reason: verdict.reason });
        continue;
      }
      out.push({ kind, model: toResolvedModel(model, 'fallback') });
    }
  }
  return { defaults: out, platformDefaultsDropped };
}

async function readTiers(routing: RoutingReader, tenantId: string, taskKey: InferenceTaskKey): Promise<Array<{ kind: TaskDefaultKind; models: AiModelEntity[] }>> {
  if (routing.resolveOrderedDefaults) {
    const own = await routing.resolveOrderedDefaults(tenantId, taskKey, { tier: 'tenant' });
    const platform = await routing.resolveOrderedDefaults(tenantId, taskKey, { tier: 'system' });
    return [
      { kind: 'tenant-default', models: own.source === 'tenant' ? own.models : [] },
      { kind: 'platform-default', models: platform.models },
    ];
  }
  const own = await routing.resolveDefault(tenantId, taskKey, { noWiden: true });
  const platform = await routing.resolveDefault(tenantId, taskKey, { systemOnly: true });
  return [
    { kind: 'tenant-default', models: own.source === 'tenant' && own.model ? [own.model] : [] },
    { kind: 'platform-default', models: platform.model ? [platform.model] : [] },
  ];
}

/** Anything that can open the tenant's model gate (the credential resolver, in production). */
export interface ModelGateSource {
  availabilityFor?(tenantId: string): Promise<TenantModelGate | null>;
}

/**
 * TASK-1166 — the gate for one resolution. TASK-1188 Phase 2 follow-up — FAILS CLOSED: nothing wired
 * to open one (no source, no `availabilityFor`, or an opener that answers `null`) is a 503
 * `ELIGIBILITY_GATE_UNAVAILABLE`; it used to answer `null`, which every chain read as "admit all".
 */
export async function openModelGate(source: ModelGateSource | undefined, tenantId: string): Promise<TenantModelGate> {
  const gate = source?.availabilityFor ? await source.availabilityFor(tenantId) : null;
  if (!gate) throw new EligibilityGateUnavailableException('tenant model gate: no credential resolver can open it');
  return gate;
}

/**
 * TASK-1166 AC-C2/C3 — the SELECTED model. Available: `true`. Not available and the agent's own
 * autoSwitch toggle is on: `false`, the primary is skipped and the chain serves. Toggle off: the
 * call fails with `MODEL_VETOED` / `MODEL_NOT_IN_PLAN` / `CONNECTION_SUSPENDED` (409), mirroring
 * `ProviderVetoedException`.
 *
 * The RAW toggle decides, not the effective one: the refusal is the tenant's own veto or its plan,
 * not a platform outage, so a tenant that switched autoSwitch off is told rather than silently
 * moved to another model.
 */
export async function admitSelectedModel(
  gate: Pick<TenantModelGate, 'check'>,
  model: GateModel,
  service: ProviderService,
  autoSwitchToggle: boolean,
  context: { tenantId: string; agentSlug: string },
  logger: Pick<Logger, 'warn'>,
): Promise<boolean> {
  // TASK-1188 Phase 2 follow-up — no gate is a wiring fault, never an admission.
  if (!gate) throw new EligibilityGateUnavailableException(`selected model '${model.slug}': no model gate`);
  const verdict = await gate.check(model, service);
  if (verdict.available) return true;
  if (!autoSwitchToggle) throw new ModelUnavailableException(verdict.reason, model.slug, context.tenantId);
  logger.warn({ message: 'Selected model not available to this tenant; the chain serves', ...context, modelSlug: model.slug, reason: verdict.reason });
  return false;
}

/** TASK-1166 — an agent fallback (model or agent) the tenant may not use is skipped. */
export async function admitFallbackModel(
  gate: Pick<TenantModelGate, 'check'>,
  model: GateModel,
  service: ProviderService,
  context: { tenantId: string; agentSlug: string; kind: string },
  logger: Pick<Logger, 'warn'>,
): Promise<boolean> {
  // TASK-1188 Phase 2 follow-up — no gate is a wiring fault, never an admission.
  if (!gate) throw new EligibilityGateUnavailableException(`fallback model '${model.slug}': no model gate`);
  const verdict = await gate.check(model, service);
  if (verdict.available) return true;
  logger.warn({ message: 'Fallback skipped: not available to this tenant', ...context, modelSlug: model.slug, reason: verdict.reason });
  return false;
}

/** What one request needs from a candidate. Absent means this request does not care. */
export interface InferenceNeed {
  /** The tokens the agent asks to generate, which a smaller context window cannot hold. */
  minContextTokens?: number;
  structuredOutput?: boolean;
}

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});

/** `_metadata.capabilities`, or `_metadata` itself for the rows that predate the nesting. */
function capabilitiesOf(model: Pick<ResolvedAgentModel, 'metaData'>): Rec {
  const meta = rec(model.metaData);
  return Object.keys(rec(meta.capabilities)).length > 0 ? rec(meta.capabilities) : meta;
}

/**
 * Why this model cannot serve the request, or `null`. An undeclared capability is UNKNOWN, which
 * is allowed (AC-26): the check only refuses what a row says it cannot do.
 */
export function unmetNeed(model: Pick<ResolvedAgentModel, 'metaData'>, need: InferenceNeed): string | null {
  const capabilities = capabilitiesOf(model);
  const contextLength = capabilities.contextLength;
  if (typeof contextLength === 'number' && need.minContextTokens !== undefined && contextLength < need.minContextTokens) {
    return 'context-too-small';
  }
  if (need.structuredOutput && capabilities.structuredOutput === 'none') return 'no-structured-output';
  return null;
}

/**
 * The agent's generation block, minus what this model does not list. `reasoning` is a posture each
 * adapter renders for its own engine (TASK-891), not a sampling parameter, so a list never names
 * it and it always rides.
 */
export function withSupportedGenerationParams(parameters: Rec, model: Pick<ResolvedAgentModel, 'metaData'>): Rec {
  const listed = capabilitiesOf(model).supportedGenerationParams;
  const generation = parameters.generation;
  if (!Array.isArray(listed) || generation === null || typeof generation !== 'object') return parameters;
  const kept = Object.entries(generation as Rec).filter(([key]) => key === 'reasoning' || listed.includes(key));
  return { ...parameters, generation: Object.fromEntries(kept) };
}
