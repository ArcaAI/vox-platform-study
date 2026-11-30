/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { BaseTenantDataModel, VirtualDbProperty } from '../../../common';
import { JsonValue } from '../../../interfaces';
import * as Enums from '../../../enums';
import * as Models from './';

export class InferenceEngine extends BaseTenantDataModel {
  public slug: string;
  public name: string | null;
  public engineType: string;
  public servedTasks: string[];
  public acceptedFormats: Enums.AiModelFormat[];
  public mode: string;
  public healthProbe: JsonValue | null;
  public status: string;
  public statusChangedAt: Date | null;
  public statusDetail: JsonValue | null;
  public connectionId: string;
  public resourceStatus: Enums.ResourceStatusType;
  public resourceStatusUpdatedAt: Date | null;
  public resourceStatusUpdatedBy: string | null;
  @VirtualDbProperty()
  public connection: Models.AiProviderConnection | undefined;

  constructor(data: InferenceEngine & BaseTenantDataModel) {
    super(data);
    this.slug = data.slug;
    this.name = data.name;
    this.engineType = data.engineType;
    this.servedTasks = data.servedTasks;
    this.acceptedFormats = data.acceptedFormats;
    this.mode = data.mode;
    this.healthProbe = data.healthProbe;
    this.status = data.status;
    this.statusChangedAt = data.statusChangedAt;
    this.statusDetail = data.statusDetail;
    this.connectionId = data.connectionId;
    this.resourceStatus = data.resourceStatus;
    this.resourceStatusUpdatedAt = data.resourceStatusUpdatedAt;
    this.resourceStatusUpdatedBy = data.resourceStatusUpdatedBy;
    this.connection = data.connection;
  }
}
