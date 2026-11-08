import type { VllmPoolChangeResponse, VllmPoolUpsertRequest } from './dto/vllm-pools.dto';

export const IVllmPoolsService = Symbol('IVllmPoolsService');

/** The engine sizing facts of a model row (`_metadata.serving`), as a reservation save sees them. */
export interface VllmServingFacts {
  vramGiB?: number;
  maxNumSeqs?: number;
  enforceEager?: boolean;
}

/**
 * TASK-1165 — the structured `vllm.pools` routes (PLATFORM ADMIN ONLY: SUPER_ADMIN, tenant-less)
 * and the reservation save checks a model's `serving` edit runs (AC-4).
 */
export interface IVllmPoolsService {
  /** Create or update one pool's `{acceptedKinds, vramBudgetGiB, maxResidentEngines}`; 409 on capacity (AC-2). */
  putPool(pool: string, request: VllmPoolUpsertRequest): Promise<VllmPoolChangeResponse>;

  /** Remove a pool; 409 `POOL_IN_USE` while it is placed or pins a model. */
  deletePool(pool: string): Promise<VllmPoolChangeResponse>;

  /**
   * AC-4 — refuse a SYSTEM row's new `serving` when it exceeds the budget of a pool that pins the slug
   * (`VRAM_BUDGET_EXCEEDED`) or the card such a pool is placed on (`GPU_CAPACITY_EXCEEDED`). The
   * caller has already enforced the platform-admin gate.
   */
  assertServingFits(slug: string, serving: VllmServingFacts): Promise<void>;
}
