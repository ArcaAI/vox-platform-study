/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { BaseTenantDataModel, VirtualDbProperty } from '../../../common';
import { JsonValue } from '../../../interfaces';
import * as Enums from '../../../enums';
import * as Models from './';

export class ProviderSpendCap extends BaseTenantDataModel {
  public service: string;
  public provider: string;
  public connectionId: string | null;
  public monthlyCapMicros: bigint;
  public notifyAtPct: number[];
  public lastNotifiedPct: number | null;
  public lastNotifiedPeriod: string | null;
  public resourceStatus: Enums.ResourceStatusType;
  public resourceStatusUpdatedAt: Date | null;
  public resourceStatusUpdatedBy: string | null;
  @VirtualDbProperty()
  public connection: Models.AiProviderConnection | undefined;

  constructor(data: ProviderSpendCap & BaseTenantDataModel) {
    super(data);
    this.service = data.service;
    this.provider = data.provider;
    this.connectionId = data.connectionId;
    this.monthlyCapMicros = data.monthlyCapMicros;
    this.notifyAtPct = data.notifyAtPct;
    this.lastNotifiedPct = data.lastNotifiedPct;
    this.lastNotifiedPeriod = data.lastNotifiedPeriod;
    this.resourceStatus = data.resourceStatus;
    this.resourceStatusUpdatedAt = data.resourceStatusUpdatedAt;
    this.resourceStatusUpdatedBy = data.resourceStatusUpdatedBy;
    this.connection = data.connection;
  }
}
