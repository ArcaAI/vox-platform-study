/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { generateId } from '../../../utils';
import { BaseEntityFactoryCreateProps } from '../../../common';
import { AiProviderConnectionActionEntity, IAiProviderConnectionActionEntity } from '../../../entities';

export interface CreateAiProviderConnectionActionProps extends BaseEntityFactoryCreateProps {
  tenantId: IAiProviderConnectionActionEntity['tenantId'];
  connectionId: IAiProviderConnectionActionEntity['connectionId'];
  connectionSlug: IAiProviderConnectionActionEntity['connectionSlug'];
  service: IAiProviderConnectionActionEntity['service'];
  action: IAiProviderConnectionActionEntity['action'];
  reason: IAiProviderConnectionActionEntity['reason'];
  actorUserId: IAiProviderConnectionActionEntity['actorUserId'];
  actorName: IAiProviderConnectionActionEntity['actorName'];
  changedFields?: IAiProviderConnectionActionEntity['changedFields'];
  metaData?: IAiProviderConnectionActionEntity['metaData'];
  createdAt?: IAiProviderConnectionActionEntity['createdAt'];
  createdBy?: IAiProviderConnectionActionEntity['createdBy'];
}

export class AiProviderConnectionActionFactory {
  /** Record one platform action on a tenant endpoint. Append-only; validated on create. */
  static CreateAiProviderConnectionAction(props: CreateAiProviderConnectionActionProps): AiProviderConnectionActionEntity {
    const id = generateId();
    const now = new Date();

    const entity = new AiProviderConnectionActionEntity({
      id,
      createdAt: props.createdAt || now,
      updatedAt: now,
      createdBy: props.createdBy ?? props.actorUserId,
      updatedBy: null,
      metaData: props.metaData,
      tenantId: props.tenantId,
      connectionId: props.connectionId,
      connectionSlug: props.connectionSlug,
      service: props.service,
      action: props.action,
      reason: props.reason.trim(),
      actorUserId: props.actorUserId,
      actorName: props.actorName,
      changedFields: [...new Set(props.changedFields ?? [])],
    });
    entity.validate();
    return entity;
  }
}
