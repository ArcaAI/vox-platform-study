/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BaseEntityFactoryCreateProps } from '../../../common';
import { IInferenceEngineEntity, InferenceEngineEntity } from '../../../entities';
import { generateId } from '../../../utils';

export interface CreateInferenceEngineProps extends BaseEntityFactoryCreateProps {
  tenantId: IInferenceEngineEntity['tenantId'];
  slug: IInferenceEngineEntity['slug'];
  name?: IInferenceEngineEntity['name'];
  engineType: IInferenceEngineEntity['engineType'];
  servedTasks?: IInferenceEngineEntity['servedTasks'];
  acceptedFormats?: IInferenceEngineEntity['acceptedFormats'];
  mode: IInferenceEngineEntity['mode'];
  healthProbe?: IInferenceEngineEntity['healthProbe'];
  status?: IInferenceEngineEntity['status'];
  statusChangedAt?: IInferenceEngineEntity['statusChangedAt'];
  statusDetail?: IInferenceEngineEntity['statusDetail'];
  connectionId: IInferenceEngineEntity['connectionId'];

  createdAt?: IInferenceEngineEntity['createdAt'];
  updatedAt?: IInferenceEngineEntity['updatedAt'];
  createdBy?: IInferenceEngineEntity['createdBy'];
  updatedBy?: IInferenceEngineEntity['updatedBy'];
}

export class InferenceEngineFactory {
  static CreateInferenceEngine(props: CreateInferenceEngineProps): InferenceEngineEntity {
    const id = generateId();
    const now = new Date();

    return new InferenceEngineEntity({
      id,

      createdAt: props.createdAt || now,
      updatedAt: props.updatedAt || now,
      createdBy: props.createdBy ?? null,
      updatedBy: props.updatedBy || null,

      tenantId: props.tenantId,
      slug: props.slug,
      name: props.name ?? null,
      engineType: props.engineType,
      servedTasks: props.servedTasks ?? [],
      acceptedFormats: props.acceptedFormats ?? [],
      mode: props.mode,
      healthProbe: props.healthProbe ?? null,
      // Mirrors the column default: a new engine is REGISTERED until the probe says otherwise.
      status: props.status ?? 'REGISTERED',
      statusChangedAt: props.statusChangedAt ?? null,
      statusDetail: props.statusDetail ?? null,
      connectionId: props.connectionId,
    });
  }
}
