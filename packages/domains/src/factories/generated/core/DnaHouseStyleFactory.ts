/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BaseEntityFactoryCreateProps } from '../../../common';
import { DnaHouseStyleEntity, IDnaHouseStyleEntity } from '../../../entities';
import { generateId } from '../../../utils';

export interface CreateDnaHouseStyleProps extends BaseEntityFactoryCreateProps {
  tenantId: IDnaHouseStyleEntity['tenantId'];
  scope: IDnaHouseStyleEntity['scope'];
  departmentId?: IDnaHouseStyleEntity['departmentId'];
  name: IDnaHouseStyleEntity['name'];
  styleText?: IDnaHouseStyleEntity['styleText'];
  redactionRules?: IDnaHouseStyleEntity['redactionRules'];
  isActive?: IDnaHouseStyleEntity['isActive'];

  createdAt?: IDnaHouseStyleEntity['createdAt'];
  updatedAt?: IDnaHouseStyleEntity['updatedAt'];
  createdBy?: IDnaHouseStyleEntity['createdBy'];
  updatedBy?: IDnaHouseStyleEntity['updatedBy'];
}

export class DnaHouseStyleFactory {
  static CreateDnaHouseStyle(props: CreateDnaHouseStyleProps): DnaHouseStyleEntity {
    const id = generateId();
    const now = new Date();

    return new DnaHouseStyleEntity({
      id,

      createdAt: props.createdAt || now,
      updatedAt: props.updatedAt || now,
      createdBy: props.createdBy ?? null,
      updatedBy: props.updatedBy || null,

      tenantId: props.tenantId,
      scope: props.scope,
      departmentId: props.departmentId ?? null,
      name: props.name,
      styleText: props.styleText ?? null,
      redactionRules: props.redactionRules ?? null,
      isActive: props.isActive ?? false,
    });
  }
}
