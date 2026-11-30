/**
 * TASK-1188 C-5 — the `platform-task` mode of the model gate, as the resolvers of a PLATFORM task
 * hold it: NER (`nlp.ner`), the `nlp.*` playground elections, the harness judge (`harness.judge`),
 * the harness worker's fixed-task model and the guardrail guard-model selection.
 *
 * Those tasks are elected on the SYSTEM tier only and run on every tenant's behalf, so no plan binds
 * them and no tenant opts out of them: the gate checks ONLY that the engine serving the model is
 * registered and healthy (`ENGINE_NOT_REGISTERED` / `ENGINE_UNHEALTHY`). A cloud vendor or an
 * in-process platform service (`built-in`, nlp) is not an engine, and is admitted.
 *
 * The gate is opened by the routing-policy service that elects the model
 * (`IAiRoutingPolicyService.openPlatformTaskGate`), so every platform-task resolver, which already
 * holds that service, reaches it without new wiring. An unwired gate (no source, no opener, or an
 * opener that answers `null`) FAILS CLOSED with 503 `ELIGIBILITY_GATE_UNAVAILABLE` (TASK-1188 Phase 2
 * follow-up); it used to admit everything.
 */
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { MODEL_TASK_TYPE_SERVICE, type ProviderService } from '../ai-provider-connection/constants';
import {
  EligibilityGateUnavailableException,
  MODEL_UNAVAILABLE_WHY,
  type GateModel,
  type ModelAvailability,
  type ModelGateCheck,
  type ModelUnavailableReason,
} from './model-availability';

/** Anything that can open the platform-task gate (the routing-policy service, in production). */
export interface PlatformTaskGateSource {
  openPlatformTaskGate?(): Promise<ModelGateCheck | null>;
}

/** A model a platform task elected: a catalogue row (its `taskType` names the serving plane). */
export interface PlatformTaskModel extends GateModel {
  taskType?: string | null;
}

/** The plane a model is served on, from the ONE task→service map. */
export function platformTaskServiceOf(model: PlatformTaskModel): ProviderService | null {
  return model.taskType ? (MODEL_TASK_TYPE_SERVICE[model.taskType as keyof typeof MODEL_TASK_TYPE_SERVICE] ?? null) : null;
}

/** The platform-task gate, or 503 `ELIGIBILITY_GATE_UNAVAILABLE` when nothing is wired to open one. */
export async function openPlatformTaskGate(source: PlatformTaskGateSource | null | undefined): Promise<ModelGateCheck> {
  const gate = source?.openPlatformTaskGate ? await source.openPlatformTaskGate() : null;
  if (!gate) throw new EligibilityGateUnavailableException('platform-task gate: no routing-policy service can open it');
  return gate;
}

/** The verdict for each model, in order, with ONE batched read for all of them. */
export async function platformTaskVerdicts(
  source: PlatformTaskGateSource | null | undefined,
  models: readonly PlatformTaskModel[],
): Promise<ModelAvailability[]> {
  if (models.length === 0) return [];
  const gate = await openPlatformTaskGate(source);
  // Grouped by plane, since a legacy model's serving row is keyed by `(service, provider)`.
  const byService = new Map<ProviderService | null, PlatformTaskModel[]>();
  for (const model of models) {
    const service = platformTaskServiceOf(model);
    byService.set(service, [...(byService.get(service) ?? []), model]);
  }
  if (gate.prefetch) await Promise.all([...byService].map(([service, group]) => gate.prefetch!(group, service)));
  return Promise.all(models.map((model) => gate.check(model, platformTaskServiceOf(model))));
}

export async function platformTaskVerdict(source: PlatformTaskGateSource | null | undefined, model: PlatformTaskModel): Promise<ModelAvailability> {
  return (await platformTaskVerdicts(source, [model]))[0]!;
}

/** The refusal body every platform-task resolver surfaces: the reason IS the stable code. */
function refusalBody(reason: ModelUnavailableReason, modelSlug: string, taskKey: string): Record<string, unknown> {
  return {
    code: reason,
    reason,
    taskKey,
    modelSlug,
    message: `Model '${modelSlug}' elected for '${taskKey}' ${MODEL_UNAVAILABLE_WHY[reason]}, so the platform task cannot run on it.`,
  };
}

/** Inference time: the elected model cannot serve now (503, the platform-task resolvers' fail-closed posture). */
export class PlatformTaskModelUnavailableException extends ServiceUnavailableException {
  constructor(
    readonly reason: ModelUnavailableReason,
    modelSlug: string,
    taskKey: string,
  ) {
    super(refusalBody(reason, modelSlug, taskKey));
  }
}

/** Election time: a model whose engine is not serving cannot be selected (409). */
export class PlatformTaskModelRefusedException extends ConflictException {
  constructor(
    readonly reason: ModelUnavailableReason,
    modelSlug: string,
    taskKey: string,
  ) {
    super(refusalBody(reason, modelSlug, taskKey));
  }
}
