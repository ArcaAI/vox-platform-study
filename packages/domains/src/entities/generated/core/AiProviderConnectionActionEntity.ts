/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BusinessException } from '@arcaai/exceptions';
import { BaseTenantEntity, IBaseTenantEntity } from '../../../common';
import * as Enums from '../../../enums';

/**
 * One platform action on a TENANT's own endpoint: suspend, restore, edit or
 * delete (TASK-1166, D-2). `tenantId` is the endpoint's tenant. Append-only:
 * no `resourceStatus`, no sys-events of its own, and `connectionId` is a soft
 * reference so the record survives the endpoint being deleted.
 */
export interface IAiProviderConnectionActionEntity extends IBaseTenantEntity {
  connectionId: string;
  connectionSlug: string;
  service: string;
  action: string;
  reason: string;
  actorUserId: string;
  actorName: string;
  changedFields: string[];
}

export class AiProviderConnectionActionEntity extends BaseTenantEntity {
  private _metaData?: IAiProviderConnectionActionEntity['metaData'];
  private _connectionId: IAiProviderConnectionActionEntity['connectionId'];
  private _connectionSlug: IAiProviderConnectionActionEntity['connectionSlug'];
  private _service: IAiProviderConnectionActionEntity['service'];
  private _action: IAiProviderConnectionActionEntity['action'];
  private _reason: IAiProviderConnectionActionEntity['reason'];
  private _actorUserId: IAiProviderConnectionActionEntity['actorUserId'];
  private _actorName: IAiProviderConnectionActionEntity['actorName'];
  private _changedFields: IAiProviderConnectionActionEntity['changedFields'];

  constructor(init: IAiProviderConnectionActionEntity) {
    super(init);
    this._metaData = init.metaData;
    this._connectionId = init.connectionId;
    this._connectionSlug = init.connectionSlug;
    this._service = init.service;
    this._action = init.action;
    this._reason = init.reason;
    this._actorUserId = init.actorUserId;
    this._actorName = init.actorName;
    this._changedFields = init.changedFields ?? [];
  }

  get metaData(): IAiProviderConnectionActionEntity['metaData'] {
    return this._metaData;
  }

  get connectionId(): IAiProviderConnectionActionEntity['connectionId'] {
    return this._connectionId;
  }

  get connectionSlug(): IAiProviderConnectionActionEntity['connectionSlug'] {
    return this._connectionSlug;
  }

  get service(): IAiProviderConnectionActionEntity['service'] {
    return this._service;
  }

  get action(): IAiProviderConnectionActionEntity['action'] {
    return this._action;
  }

  get reason(): IAiProviderConnectionActionEntity['reason'] {
    return this._reason;
  }

  get actorUserId(): IAiProviderConnectionActionEntity['actorUserId'] {
    return this._actorUserId;
  }

  get actorName(): IAiProviderConnectionActionEntity['actorName'] {
    return this._actorName;
  }

  get changedFields(): IAiProviderConnectionActionEntity['changedFields'] {
    return this._changedFields;
  }

  public override validate(): void {
    super.validate();
    for (const [name, value] of [
      ['connectionId', this._connectionId],
      ['connectionSlug', this._connectionSlug],
      ['service', this._service],
      ['action', this._action],
      ['actorUserId', this._actorUserId],
      ['actorName', this._actorName],
    ] as const) {
      if (!value) throw new BusinessException(`${name} is required`);
    }
    // The reason is shown to the tenant and kept in the audit trail (D-2).
    const reason = (this._reason ?? '').trim();
    if (reason.length < 10 || reason.length > 500) {
      throw new BusinessException('reason must be 10 to 500 characters');
    }
  }
}
