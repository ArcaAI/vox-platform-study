import type { TenantAiOptOutEntity } from '@arcaai/domains';
import type { TenantAiOptOutResponse } from './dto';

export class TenantAiOptOutDtoMapper {
  static toResponse(entity: TenantAiOptOutEntity): TenantAiOptOutResponse {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      modelId: entity.modelId ?? null,
      connectionId: entity.connectionId ?? null,
      optedOut: entity.optedOut,
      updatedAt: entity.updatedAt ? new Date(entity.updatedAt).toISOString() : null,
    };
  }
}
