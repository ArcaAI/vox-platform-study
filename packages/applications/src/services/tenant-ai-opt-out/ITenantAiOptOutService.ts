import type { SetTenantAiOptOutRequest, TenantAiOptOutResponse } from './dto';

export const ITenantAiOptOutService = Symbol('ITenantAiOptOutService');

/**
 * TASK-1166 (D-3, OD-11) — a tenant's switch-off of a built-in model or a built-in self-hosted
 * provider. Configuration that REFERENCES a SYSTEM row, never a copy of it.
 */
export interface ITenantAiOptOutService {
  /** The caller tenant's switch-off rows (on and off). */
  list(): Promise<TenantAiOptOutResponse[]>;
  /** Switch one built-in model or provider off (`optedOut: true`) or back on, for the caller's OWN tenant. */
  set(dto: SetTenantAiOptOutRequest): Promise<TenantAiOptOutResponse>;
}
