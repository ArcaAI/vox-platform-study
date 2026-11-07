import type {
  VllmResidencyChangeResponse,
  VllmResidencyLoadRequest,
  VllmResidencyPinRequest,
  VllmResidencyUnloadRequest,
  VllmResidencyViewResponse,
} from './dto/vllm-residency.dto';

export const IVllmResidencyService = Symbol('IVllmResidencyService');

/**
 * TASK-1164 lane A — declarative residency for the shared vLLM pools (OD-2). PLATFORM ADMIN ONLY
 * (SUPER_ADMIN, tenant-less — the same row-independent gate as `IModelResidencyService`, run first).
 */
export interface IVllmResidencyService {
  /** Every pool: its config, each live replica's report, and each known model's per-replica status. */
  getView(): Promise<VllmResidencyViewResponse>;

  /** Pin the model on its pool (lifting any eviction). 409 `VRAM_BUDGET_EXCEEDED` before anything is written. */
  load(request: VllmResidencyLoadRequest): Promise<VllmResidencyChangeResponse>;

  /** Evict the model from its pool (removing any pin). 409 `ENGINE_PINNED` for a pinned model unless `force`. */
  unload(request: VllmResidencyUnloadRequest): Promise<VllmResidencyChangeResponse>;

  /** `pinned: true` = load; `pinned: false` = drop the pin only. */
  pin(request: VllmResidencyPinRequest): Promise<VllmResidencyChangeResponse>;
}
