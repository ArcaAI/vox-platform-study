/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { BaseTenantDataModel } from '../../../common';
import { JsonValue } from '../../../interfaces';
import * as Enums from '../../../enums';
import * as Models from './';

export class AiProviderConnectionAction extends BaseTenantDataModel {
  public connectionId: string;
  public connectionSlug: string;
  public service: string;
  public action: string;
  public reason: string;
  public actorUserId: string;
  public actorName: string;
  public changedFields: string[];

  constructor(data: AiProviderConnectionAction & BaseTenantDataModel) {
    super(data);
    this.connectionId = data.connectionId;
    this.connectionSlug = data.connectionSlug;
    this.service = data.service;
    this.action = data.action;
    this.reason = data.reason;
    this.actorUserId = data.actorUserId;
    this.actorName = data.actorName;
    this.changedFields = data.changedFields;
  }
}
