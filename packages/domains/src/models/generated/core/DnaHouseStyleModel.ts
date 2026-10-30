/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { BaseTenantDataModel } from '../../../common';
import { JsonValue } from '../../../interfaces';
import * as Enums from '../../../enums';
import * as Models from './';

export class DnaHouseStyle extends BaseTenantDataModel {
  public scope: Enums.PipelinePolicyScope;
  public departmentId: string | null;
  public name: string;
  public encryptedStyleText: Uint8Array | null;
  public encryptedRedactionRules: Uint8Array | null;
  public keyVersion: number | null;
  public isActive: boolean;
  public resourceStatus: Enums.ResourceStatusType;
  public resourceStatusUpdatedAt: Date | null;
  public resourceStatusUpdatedBy: string | null;

  constructor(data: DnaHouseStyle & BaseTenantDataModel) {
    super(data);
    this.scope = data.scope;
    this.departmentId = data.departmentId;
    this.name = data.name;
    this.encryptedStyleText = data.encryptedStyleText;
    this.encryptedRedactionRules = data.encryptedRedactionRules;
    this.keyVersion = data.keyVersion;
    this.isActive = data.isActive;
    this.resourceStatus = data.resourceStatus;
    this.resourceStatusUpdatedAt = data.resourceStatusUpdatedAt;
    this.resourceStatusUpdatedBy = data.resourceStatusUpdatedBy;
  }
}
