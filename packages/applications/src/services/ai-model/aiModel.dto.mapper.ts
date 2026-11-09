import { AiModelEntity, AiTaskKind } from '@arcaai/domains';
import { ModelResponse, ModelServingFactsResponse, RegisteredModelViewResponse } from './dto';
import type { ModelLifecycleStatus } from './lifecycle/model-lifecycle.types';
import { MODEL_TASK_TYPE_TO_PIPELINE_TAG, derivedLocalPath } from './constants';
import { asrProfileOf } from './asr-profile.util';

export class AiModelDtoMapper {
  /**
   * The read-only registry view (any admin): descriptive columns + a one-word
   * status. Built field by field from an allow-list — never by spreading the
   * full response — so a column added to the row later cannot leak through it.
   *
   * `platformDefaultFor` is DERIVED by the caller from the SYSTEM routing elections (TASK-1166 OD-16).
   */
  static toRegisteredModelView(
    entity: AiModelEntity,
    lifecycleStatus: ModelLifecycleStatus,
    platformDefaultFor: readonly AiTaskKind[] = [],
  ): RegisteredModelViewResponse {
    return {
      id: entity.id,
      slug: entity.slug,
      name: entity.name,
      description: entity.description ?? null,
      taskType: entity.taskType,
      libraryName: entity.libraryName,
      format: entity.format,
      servedBy: entity.servedBy,
      deploymentKind: entity.deploymentKind,
      license: entity.license ?? null,
      gated: entity.gated ?? null,
      languages: [...(entity.languages ?? [])],
      memorySizeMb: entity.observedMemoryMb ?? entity.memorySizeMb ?? null,
      lifecycleStatus,
      availability: entity.availability,
      isPlatformDefaultFor: [...platformDefaultFor],
      resourceStatus: entity.resourceStatus,
      updatedAt: new Date(entity.updatedAt).toISOString(),
    };
  }

  /** `platformDefaultFor` is DERIVED by the caller from the SYSTEM routing elections (TASK-1166 OD-16). */
  static toResponse(entity: AiModelEntity, platformDefaultFor: readonly AiTaskKind[] = []): ModelResponse {
    return {
      id: entity.id,
      name: entity.name,
      slug: entity.slug,
      description: entity.description,
      category: entity.category,
      taskType: entity.taskType,
      pipelineTag: MODEL_TASK_TYPE_TO_PIPELINE_TAG[entity.taskType] ?? 'other',
      modelType: entity.modelType,
      source: entity.source,
      sourceUri: entity.sourceUri,
      sourceRevision: entity.sourceRevision,
      format: entity.format,
      libraryName: entity.libraryName,
      servedBy: entity.servedBy,
      deploymentKind: entity.deploymentKind,
      wireModelId: entity.wireModelId ?? null,
      license: entity.license ?? null,
      gated: entity.gated,
      baseModel: entity.baseModel ?? null,
      languages: entity.languages ?? [],
      hfRevision: entity.hfRevision ?? null,
      bucketPrefix: entity.bucketPrefix ?? null,
      primaryObject: entity.primaryObject ?? null,
      manifestDigest: entity.manifestDigest ?? null,
      availability: entity.availability,
      availabilityCheckedAt: entity.availabilityCheckedAt ?? null,
      availabilityDetail: entity.availabilityDetail ?? null,
      isPlatformDefaultFor: [...platformDefaultFor],
      provider: entity.provider ?? null,
      architecture: entity.architecture ?? null,
      memorySizeMb: entity.memorySizeMb,
      computeType: entity.computeType,
      asrProfile: asrProfileOf(entity),
      servingFacts: servingFactsOf(entity.metaData),
      limitedToPlans: [...(entity.limitedToPlans ?? [])],
      contextLength: contextLengthOf(entity.metaData),
      // DERIVED from the bucket identity (TASK-890 §3.11): the stored column is
      // gone, and with it the fallback that used to read it. The three download
      // bookkeeping fields left the DTO with their columns — a publish job's
      // progress is reported by `GET :id/download`, not by the catalogue row.
      localPath: derivedLocalPath(entity),
      checksum: entity.checksum,
      resourceStatus: entity.resourceStatus,
      version: entity.version,
      tags: entity.tags || [],
      tenantId: entity.tenantId || '',
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
      createdBy: entity.createdBy,
      updatedBy: entity.updatedBy,
    };
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The registered context window (`_metadata.capabilities.contextLength`), or null when absent or unusable. */
function contextLengthOf(metaData: unknown): number | null {
  const capabilities = isRecord(metaData) ? metaData.capabilities : undefined;
  const value = isRecord(capabilities) ? capabilities.contextLength : undefined;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** `_metadata.serving` as the platform row shows it — the same validity rules the serving-spec builder applies. */
function servingFactsOf(metaData: unknown): ModelServingFactsResponse | null {
  const serving = isRecord(metaData) ? metaData.serving : undefined;
  if (!isRecord(serving)) return null;
  const { vramGiB, maxNumSeqs, enforceEager, derived } = serving;
  if (typeof vramGiB !== 'number' || !Number.isFinite(vramGiB) || vramGiB <= 0) return null;
  return {
    vramGiB,
    maxNumSeqs: typeof maxNumSeqs === 'number' && Number.isInteger(maxNumSeqs) && maxNumSeqs >= 1 ? maxNumSeqs : null,
    enforceEager: typeof enforceEager === 'boolean' ? enforceEager : null,
    derived: derived === true,
  };
}
