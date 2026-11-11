import type { CapacityWindow, ModelResidencyCapacityResponse } from './dto/capacity.dto';

export const IModelResidencyCapacityService = Symbol('IModelResidencyCapacityService');

/** TASK-1178 C-1 — GPU and host capacity per node over a window. PLATFORM ADMIN ONLY (SUPER_ADMIN, tenant-less). */
export interface IModelResidencyCapacityService {
  getCapacity(window?: CapacityWindow): Promise<ModelResidencyCapacityResponse>;
}
