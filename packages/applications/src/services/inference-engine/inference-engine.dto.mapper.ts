import type { InferenceEngineEntity } from '@arcaai/domains';
import type { InferenceEngineHealthProbe, InferenceEngineResponse } from './dto/inference-engine.dto';

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** TASK-1188 C-1 — `InferenceEngineEntity` → `InferenceEngineResponse`. Carries no connection secret. */
export class InferenceEngineDtoMapper {
  static toResponse(entity: InferenceEngineEntity): InferenceEngineResponse {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      slug: entity.slug,
      name: entity.name ?? null,
      engineType: entity.engineType,
      servedTasks: [...(entity.servedTasks ?? [])],
      acceptedFormats: [...(entity.acceptedFormats ?? [])],
      mode: entity.mode,
      healthProbe: (asObject(entity.healthProbe) as unknown as InferenceEngineHealthProbe | null) ?? null,
      status: entity.status,
      statusChangedAt: entity.statusChangedAt ? new Date(entity.statusChangedAt).toISOString() : null,
      statusDetail: asObject(entity.statusDetail),
      connectionId: entity.connectionId,
      version: entity.version,
      createdAt: new Date(entity.createdAt).toISOString(),
      updatedAt: new Date(entity.updatedAt).toISOString(),
    };
  }
}
