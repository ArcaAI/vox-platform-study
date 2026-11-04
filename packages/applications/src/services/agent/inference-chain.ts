/**
 * TASK-1150 — what the three chains (text, STT, TTS) share.
 *
 * The order is: selected model, the agent's own fallback, tenant task default, platform task
 * default (OD-4, OD-14). Tiers 2 and 3 change only model and provider and keep the tenant's own
 * agent (OD-15), so nothing here reads a SYSTEM agent or prompt: a routing policy names a MODEL.
 */
import type { Logger } from '@nestjs/common';
import type { ResolvedAgentModel } from '@arcaai/types';
import { TaskSelectionVetoedError } from '../ai-routing-policy/task-selection-veto';
import type { IAiRoutingPolicyService } from '../ai-routing-policy/IAiRoutingPolicyService';
import { toResolvedModel } from './agent-resolver.service';

export type InferenceTaskKey = 'text.generation' | 'stt.transcribe' | 'tts.synthesize';
export type TaskDefaultKind = 'tenant-default' | 'platform-default';

export interface TaskDefaultModel {
  kind: TaskDefaultKind;
  model: ResolvedAgentModel;
}

type RoutingReader = Pick<IAiRoutingPolicyService, 'resolveDefault'>;

/**
 * Tier 2 and tier 3, in order. A tenant that vetoed its own election refuses both (AC-24). Any
 * other fault leaves them out: resilience configuration never blocks the primary.
 */
export async function resolveTaskDefaultModels(
  routing: RoutingReader | undefined,
  tenantId: string,
  taskKey: InferenceTaskKey,
  logger: Pick<Logger, 'warn'>,
): Promise<TaskDefaultModel[]> {
  if (!routing) return [];
  const out: TaskDefaultModel[] = [];
  try {
    const own = await routing.resolveDefault(tenantId, taskKey, { noWiden: true });
    if (own.source === 'tenant' && own.model) {
      out.push({ kind: 'tenant-default', model: toResolvedModel(own.model, 'fallback') });
    }
    const platform = await routing.resolveDefault(tenantId, taskKey, { systemOnly: true });
    if (platform.model) {
      out.push({ kind: 'platform-default', model: toResolvedModel(platform.model, 'fallback') });
    }
    return out;
  } catch (error) {
    logger.warn({
      message: 'Task defaults left out of the inference chain',
      tenantId,
      taskKey,
      reason: error instanceof TaskSelectionVetoedError ? 'tenant-vetoed-election' : 'lookup-failed',
      error: error instanceof Error ? error.name : 'unknown',
    });
    return [];
  }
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
