import type { HopeServicesResponse } from './dto/hope-services.response';

export const IHopeServicesService = Symbol('IHopeServicesService');

/** TASK-1168: the platform admin's view of HOPE's own services, assembled from the stored readiness snapshot. */
export interface IHopeServicesService {
  get(): Promise<HopeServicesResponse>;
}
