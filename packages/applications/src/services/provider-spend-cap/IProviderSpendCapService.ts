import type { CreateProviderSpendCapRequest, ProviderSpendCapResponse, UpdateProviderSpendCapRequest } from './dto';

/**
 * TASK-1188 C-4 (P3-OD-3) — platform-governed monthly caps on a tenant's platform-funded spend at a
 * provider (or one SYSTEM connection of it).
 *
 * Admin plane (`admin/tenants/:tenantId/spend-caps`): platform administrators write (403 otherwise,
 * row-independent) and read any tenant. Tenant plane (`tenants/me/spend-caps`): the capped tenant reads
 * its own. Another tenant's cap is 404.
 */
export interface IProviderSpendCapService {
  listForTenant(tenantId: string): Promise<ProviderSpendCapResponse[]>;
  getForTenant(tenantId: string, capId: string): Promise<ProviderSpendCapResponse>;
  create(tenantId: string, dto: CreateProviderSpendCapRequest): Promise<ProviderSpendCapResponse>;
  update(tenantId: string, capId: string, dto: UpdateProviderSpendCapRequest): Promise<ProviderSpendCapResponse>;
  remove(tenantId: string, capId: string): Promise<void>;
  /** The caller's own tenant (CLS). */
  listMine(): Promise<ProviderSpendCapResponse[]>;
}

export const IProviderSpendCapService = Symbol('IProviderSpendCapService');
