import type { ModelResidencyHistoryQuery, ModelResidencyHistoryResponse } from './dto';

export const IModelResidencyHistoryService = Symbol('IModelResidencyHistoryService');

/**
 * TASK-1084 — the read side of the residency audit trail. PLATFORM ADMIN ONLY, imperatively, exactly like
 * `IModelResidencyService`: SUPER_ADMIN in a tenant-LESS context (403 otherwise, row-independent so it runs first).
 * Read-only: it writes nothing, not even a view event (the audit log is never itself audited).
 */
export interface IModelResidencyHistoryService {
  /** Newest-first keyset page of what was done to model residency, optionally narrowed to a model / service / time window. */
  history(query: ModelResidencyHistoryQuery): Promise<ModelResidencyHistoryResponse>;
}
