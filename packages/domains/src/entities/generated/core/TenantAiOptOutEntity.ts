/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BusinessException } from '@arcaai/exceptions';
import { BaseTenantEntity, IBaseTenantEntity } from '../../../common';
import * as Enums from '../../../enums';

/**
 * A tenant's switch-off of ONE built-in (SYSTEM) model or ONE built-in
 * self-hosted provider (TASK-1166, D-3 / OD-11). Configuration that references
 * a SYSTEM row, never a copy of it. Exactly one of `modelId` / `connectionId`
 * is set. While `optedOut` is true, no inference tier serves that model (or any
 * model that provider serves) to this tenant.
 */
export interface ITenantAiOptOutEntity extends IBaseTenantEntity {
  modelId?: string | null;
  connectionId?: string | null;
  optedOut: boolean;
}

export class TenantAiOptOutEntity extends BaseTenantEntity {
  private _metaData?: ITenantAiOptOutEntity['metaData'];
  private _modelId?: ITenantAiOptOutEntity['modelId'];
  private _connectionId?: ITenantAiOptOutEntity['connectionId'];
  private _optedOut: ITenantAiOptOutEntity['optedOut'];

  constructor(init: ITenantAiOptOutEntity) {
    super(init);
    this._metaData = init.metaData;
    this._modelId = init.modelId;
    this._connectionId = init.connectionId;
    this._optedOut = init.optedOut ?? true;
  }

  get metaData(): ITenantAiOptOutEntity['metaData'] {
    return this._metaData;
  }

  set metaData(value: ITenantAiOptOutEntity['metaData']) {
    this.setProperty('metaData', value);
  }

  get modelId(): ITenantAiOptOutEntity['modelId'] {
    return this._modelId;
  }

  get connectionId(): ITenantAiOptOutEntity['connectionId'] {
    return this._connectionId;
  }

  get optedOut(): ITenantAiOptOutEntity['optedOut'] {
    return this._optedOut;
  }

  set optedOut(value: ITenantAiOptOutEntity['optedOut']) {
    this.setProperty('optedOut', value);
  }

  public override validate(): void {
    super.validate();
    if (!this._modelId === !this._connectionId) {
      throw new BusinessException('Exactly one of modelId or connectionId is required');
    }
  }
}
