import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AiModelFormat, CoreDatabaseService, InferenceEngineEntity, InferenceEngineRepository } from '@arcaai/domains';
import type { EngineRegistrationTarget } from './IInferenceEngineRegistry';
import { INFERENCE_ENGINE_ERROR_CODES, INFERENCE_ENGINE_STATUS, NON_ARTIFACT_FORMATS } from './inference-engine.constants';

const toTarget = (engine: InferenceEngineEntity): EngineRegistrationTarget => ({
  engineId: engine.id,
  engineSlug: engine.slug,
  connectionId: engine.connectionId,
  acceptedFormats: [...(engine.acceptedFormats ?? [])],
});

/**
 * TASK-1188 B1 / B2 — what a model registration asks the engine registry.
 *
 *  - B1: `engineSlug` names the engine a registered model is served by; the model's
 *    `sourceConnectionId` becomes the engine's own connection.
 *  - B2: a model whose artifact format the engine cannot load is refused **400
 *    `FORMAT_NOT_SERVED_BY_ENGINE`** — whether the engine was named by slug, or the target connection
 *    merely happens to be engine-owned.
 *
 * A dependency of the model-registry services only (it needs nothing but `InferenceEngineRepository`
 * from `CoreDatabaseModule`), so the registry module and the model module stay independent. The
 * callers already passed the platform-registry gate (SUPER_ADMIN, tenant-less), so this adds no gate.
 */
@Injectable()
export class InferenceEngineRegistrationGuard {
  constructor(
    private readonly engineRepository: InferenceEngineRepository,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
  ) {}

  /** The engine `engineSlug` names. 404 when none is registered; 409 when it is RETIRED. */
  async targetForSlug(engineSlug: string): Promise<EngineRegistrationTarget> {
    const engine = await this.engineRepository.findBySlug(engineSlug, this.databaseService.baseClient);
    if (!engine) {
      throw new NotFoundException({
        code: INFERENCE_ENGINE_ERROR_CODES.NOT_FOUND,
        message: `No inference engine '${engineSlug}' is registered.`,
        engineSlug,
      });
    }
    if (engine.status === INFERENCE_ENGINE_STATUS.RETIRED) {
      throw new ConflictException({
        code: INFERENCE_ENGINE_ERROR_CODES.RETIRED,
        message: `Engine '${engineSlug}' is retired; models cannot be registered on it.`,
        engineSlug,
      });
    }
    return toTarget(engine);
  }

  /** The engine that owns `connectionId`, or null when the connection is not engine-owned. */
  async targetForConnection(connectionId: string): Promise<EngineRegistrationTarget | null> {
    const engine = await this.engineRepository.findByConnectionId(connectionId, this.databaseService.baseClient);
    return engine ? toTarget(engine) : null;
  }

  /** B2 — refuse an artifact format the engine does not load. A row with no artifact has nothing to judge. */
  assertFormatServed(target: EngineRegistrationTarget, format: AiModelFormat | string | null | undefined): void {
    if (!format || NON_ARTIFACT_FORMATS.has(format as AiModelFormat)) return;
    if (target.acceptedFormats.includes(format as AiModelFormat)) return;
    throw new BadRequestException({
      code: INFERENCE_ENGINE_ERROR_CODES.FORMAT_NOT_SERVED_BY_ENGINE,
      message:
        `Engine '${target.engineSlug}' does not load ${format} artifacts` +
        (target.acceptedFormats.length > 0 ? ` (it loads ${target.acceptedFormats.join(', ')}).` : ' (it declares no artifact formats).'),
      engineSlug: target.engineSlug,
      format,
      acceptedFormats: target.acceptedFormats,
    });
  }
}
