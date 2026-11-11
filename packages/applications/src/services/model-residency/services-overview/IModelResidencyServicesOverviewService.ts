import type { ModelResidencyServicesResponse } from './dto/services-overview.dto';

export const IModelResidencyServicesOverviewService = Symbol('IModelResidencyServicesOverviewService');

/** TASK-1178 C-2 — one row per built-in inference service. PLATFORM ADMIN ONLY (SUPER_ADMIN, tenant-less). */
export interface IModelResidencyServicesOverviewService {
  getOverview(): Promise<ModelResidencyServicesResponse>;
}
