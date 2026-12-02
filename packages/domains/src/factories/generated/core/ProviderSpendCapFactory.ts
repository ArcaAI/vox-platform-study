/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { generateId } from '../../../utils';
import { BaseEntityFactoryCreateProps } from '../../../common';
import { IProviderSpendCapEntity, ProviderSpendCapEntity } from '../../../entities';

export interface CreateProviderSpendCapProps extends BaseEntityFactoryCreateProps {
  tenantId: IProviderSpendCapEntity['tenantId'];
  service: IProviderSpendCapEntity['service'];
  provider: IProviderSpendCapEntity['provider'];
  connectionId?: IProviderSpendCapEntity['connectionId'];
  monthlyCapMicros: IProviderSpendCapEntity['monthlyCapMicros'];
  notifyAtPct?: IProviderSpendCapEntity['notifyAtPct'];
  metaData?: IProviderSpendCapEntity['metaData'];
  createdAt?: IProviderSpendCapEntity['createdAt'];
  createdBy?: IProviderSpendCapEntity['createdBy'];
}

export class ProviderSpendCapFactory {
  /** TASK-1188 C-4 — a monthly cap on one tenant's platform-funded spend at a provider (or one SYSTEM connection). */
  static CreateProviderSpendCap(props: CreateProviderSpendCapProps): ProviderSpendCapEntity {
    const id = generateId();
    const now = new Date();

    const entity = new ProviderSpendCapEntity({
      id,
      createdAt: props.createdAt || now,
      updatedAt: now,
      createdBy: props.createdBy ?? null,
      updatedBy: null,
      metaData: props.metaData,
      tenantId: props.tenantId,
      service: props.service,
      provider: props.provider,
      connectionId: props.connectionId ?? null,
      monthlyCapMicros: props.monthlyCapMicros,
      notifyAtPct: props.notifyAtPct,
      lastNotifiedPct: null,
      lastNotifiedPeriod: null,
    });
    entity.validate();
    return entity;
  }
}
