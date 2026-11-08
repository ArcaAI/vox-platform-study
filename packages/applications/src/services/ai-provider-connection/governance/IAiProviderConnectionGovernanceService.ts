import type { AiProviderConnectionActionEntity, AiProviderConnectionEntity } from '@arcaai/domains';
import type { AiConnectionAction } from './constants';
import type { AiProviderConnectionActionResponse, AiProviderConnectionGovernanceResponse, ConnectionGovernanceResponse } from './dto';
import type { ProviderService } from '../constants';

/** Who is acting, as far as the reason rule cares. `UserSession` satisfies it. */
export interface GovernanceActor {
  tenantId?: string | null;
  roles?: string[] | null;
}

/** One platform write on a tenant row that must be recorded (AC-E2 / AC-E3). */
export interface RecordGovernedChangeInput {
  /** The row as it was BEFORE a delete, or as written after an edit. Only identity fields are read. */
  connection: Pick<AiProviderConnectionEntity, 'id' | 'tenantId' | 'service' | 'slug' | 'provider'>;
  action: AiConnectionAction;
  /** The reason `assertGovernanceReason` returned. */
  reason: string;
  /** For EDIT: the columns that changed (never values). */
  changedFields?: string[];
}

export interface IAiProviderConnectionGovernanceService {
  /** AC-E1 — platform only (403 otherwise, row-independent). SUSPENDED; the resolver no longer serves it. */
  suspend(service: ProviderService, slug: string, tenantId: string, reason: string | undefined): Promise<AiProviderConnectionGovernanceResponse>;
  /** AC-E1 — platform only. Back to ENABLED. */
  restore(service: ProviderService, slug: string, tenantId: string, reason: string | undefined): Promise<AiProviderConnectionGovernanceResponse>;
  /** AC-E5 — newest first; platform any tenant, a tenant its own (another tenant → 404). Survives deletion. */
  listActions(service: ProviderService, slug: string, tenantId: string): Promise<AiProviderConnectionActionResponse[]>;
  /** AC-E5 — the block for the tenant's single-row GET, or `null` when the platform never acted. */
  governanceFor(connection: AiProviderConnectionEntity): Promise<ConnectionGovernanceResponse | null>;
  /**
   * AC-E2 — the trimmed reason when the actor acts outside their own tenant (400
   * `GOVERNANCE_REASON_REQUIRED` when it is missing or not 10–500 characters); `null` when no
   * reason is required (the tenant's own edit, or the platform's own SYSTEM rows).
   */
  assertGovernanceReason(actor: GovernanceActor | null | undefined, targetTenantId: string, reason: string | null | undefined): string | null;
  /** AC-E3 / AC-E4 — action row + audit sys-event (reason in metadata) + tenant notification. Call AFTER the write commits. */
  recordGovernedChange(input: RecordGovernedChangeInput): Promise<AiProviderConnectionActionEntity>;
  /** OD-10 — 409 `CONNECTION_SUSPENDED` when a non-platform caller would enable a suspended row. */
  assertTenantMayEnable(connection: Pick<AiProviderConnectionEntity, 'resourceStatus'>): void;
}

export const IAiProviderConnectionGovernanceService = Symbol('IAiProviderConnectionGovernanceService');
