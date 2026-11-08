import { AiProviderConnectionActionEntity, AiProviderConnectionEntity, ResourceStatusType } from '@arcaai/domains';
import type { AiConnectionAction } from './constants';
import { AiProviderConnectionActionResponse, ConnectionGovernanceResponse } from './dto';

/** TASK-1166 — entity → response for the governance surface. Static, like every DTO mapper. */
export class AiProviderConnectionGovernanceDtoMapper {
  static toActionResponse(entity: AiProviderConnectionActionEntity): AiProviderConnectionActionResponse {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      connectionId: entity.connectionId,
      connectionSlug: entity.connectionSlug,
      service: entity.service,
      action: entity.action as AiConnectionAction,
      reason: entity.reason,
      actorName: entity.actorName,
      changedFields: [...(entity.changedFields ?? [])],
      createdAt: new Date(entity.createdAt).toISOString(),
    };
  }

  /** The governance block for one row and its latest platform action (AC-E5). */
  static toGovernance(connection: AiProviderConnectionEntity, latest: AiProviderConnectionActionEntity): ConnectionGovernanceResponse {
    return {
      state: connection.resourceStatus === ResourceStatusType.SUSPENDED ? 'SUSPENDED' : 'ACTIVE',
      action: latest.action as AiConnectionAction,
      reason: latest.reason,
      actorName: latest.actorName,
      at: new Date(latest.createdAt).toISOString(),
    };
  }
}
