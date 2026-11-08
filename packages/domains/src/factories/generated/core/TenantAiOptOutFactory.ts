/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { generateId } from '../../../utils';
import { BaseEntityFactoryCreateProps } from '../../../common';
import { ITenantAiOptOutEntity, TenantAiOptOutEntity } from '../../../entities';

export interface CreateTenantAiOptOutProps extends BaseEntityFactoryCreateProps {
  tenantId: ITenantAiOptOutEntity['tenantId'];
  modelId?: ITenantAiOptOutEntity['modelId'];
  connectionId?: ITenantAiOptOutEntity['connectionId'];
  optedOut?: ITenantAiOptOutEntity['optedOut'];
  metaData?: ITenantAiOptOutEntity['metaData'];
  createdAt?: ITenantAiOptOutEntity['createdAt'];
  createdBy?: ITenantAiOptOutEntity['createdBy'];
}

export class TenantAiOptOutFactory {
  /** A tenant's switch-off of one built-in model OR one built-in provider (exactly one target). */
  static CreateTenantAiOptOut(props: CreateTenantAiOptOutProps): TenantAiOptOutEntity {
    const id = generateId();
    const now = new Date();

    const entity = new TenantAiOptOutEntity({
      id,
      createdAt: props.createdAt || now,
      updatedAt: now,
      createdBy: props.createdBy ?? null,
      updatedBy: null,
      metaData: props.metaData,
      tenantId: props.tenantId,
      modelId: props.modelId ?? null,
      connectionId: props.connectionId ?? null,
      optedOut: props.optedOut ?? true,
    });
    entity.validate();
    return entity;
  }
}
