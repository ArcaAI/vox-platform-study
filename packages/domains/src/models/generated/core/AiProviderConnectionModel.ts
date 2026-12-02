/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { BaseTenantDataModel, VirtualDbProperty } from '../../../common';
import { JsonValue } from '../../../interfaces';
import * as Enums from '../../../enums';
import * as Models from './';

export class AiProviderConnection extends BaseTenantDataModel {
  public service: string;
  public provider: string;
  public slug: string;
  public name: string | null;
  public defaultForProvider: string | null;
  public baseUrl: string | null;
  public region: string | null;
  public apiVersion: string | null;
  public deploymentName: string | null;
  public encryptedApiKey: Uint8Array | null;
  public keyVersion: number | null;
  public enabled: boolean;
  public extraJson: JsonValue | null;
  public maxConcurrent: number | null;
  public rpmLimit: number | null;
  public tpmLimit: number | null;
  public timeoutS: number | null;
  public providerType: string | null;
  public limitedToTenants: string[];
  public healthStatus: string;
  public healthCheckedAt: Date | null;
  public healthDetail: JsonValue | null;
  public resourceStatus: Enums.ResourceStatusType;
  public resourceStatusUpdatedAt: Date | null;
  public resourceStatusUpdatedBy: string | null;
  @VirtualDbProperty()
  public routingPolicies: Models.AiRoutingPolicy[] | undefined;
  @VirtualDbProperty()
  public models: Models.AiModel[] | undefined;
  @VirtualDbProperty()
  public tenantOptOuts: Models.TenantAiOptOut[] | undefined;
  @VirtualDbProperty()
  public engine: Models.InferenceEngine | undefined;
  @VirtualDbProperty()
  public spendCaps: Models.ProviderSpendCap[] | undefined;

  constructor(data: AiProviderConnection & BaseTenantDataModel) {
    super(data);
    this.service = data.service;
    this.provider = data.provider;
    this.slug = data.slug;
    this.name = data.name;
    this.defaultForProvider = data.defaultForProvider;
    this.baseUrl = data.baseUrl;
    this.region = data.region;
    this.apiVersion = data.apiVersion;
    this.deploymentName = data.deploymentName;
    this.encryptedApiKey = data.encryptedApiKey;
    this.keyVersion = data.keyVersion;
    this.enabled = data.enabled;
    this.extraJson = data.extraJson;
    this.maxConcurrent = data.maxConcurrent;
    this.rpmLimit = data.rpmLimit;
    this.tpmLimit = data.tpmLimit;
    this.timeoutS = data.timeoutS;
    this.providerType = data.providerType;
    this.limitedToTenants = data.limitedToTenants;
    this.healthStatus = data.healthStatus;
    this.healthCheckedAt = data.healthCheckedAt;
    this.healthDetail = data.healthDetail;
    this.resourceStatus = data.resourceStatus;
    this.resourceStatusUpdatedAt = data.resourceStatusUpdatedAt;
    this.resourceStatusUpdatedBy = data.resourceStatusUpdatedBy;
    this.routingPolicies = data.routingPolicies;
    this.models = data.models;
    this.tenantOptOuts = data.tenantOptOuts;
    this.engine = data.engine;
    this.spendCaps = data.spendCaps;
  }
}
