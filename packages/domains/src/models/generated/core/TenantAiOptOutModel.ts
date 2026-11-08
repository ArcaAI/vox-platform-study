/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { BaseTenantDataModel, VirtualDbProperty } from '../../../common';
import { JsonValue } from '../../../interfaces';
import * as Enums from '../../../enums';
import * as Models from './';

export class TenantAiOptOut extends BaseTenantDataModel {
  public modelId: string | null;
  public connectionId: string | null;
  public optedOut: boolean;
  public resourceStatus: Enums.ResourceStatusType;
  public resourceStatusUpdatedAt: Date | null;
  public resourceStatusUpdatedBy: string | null;
  @VirtualDbProperty()
  public model: Models.AiModel | undefined;
  @VirtualDbProperty()
  public connection: Models.AiProviderConnection | undefined;

  constructor(data: TenantAiOptOut & BaseTenantDataModel) {
    super(data);
    this.modelId = data.modelId;
    this.connectionId = data.connectionId;
    this.optedOut = data.optedOut;
    this.resourceStatus = data.resourceStatus;
    this.resourceStatusUpdatedAt = data.resourceStatusUpdatedAt;
    this.resourceStatusUpdatedBy = data.resourceStatusUpdatedBy;
    this.model = data.model;
    this.connection = data.connection;
  }
}
