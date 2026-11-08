import type { VllmPlacementApplyResponse, VllmPlacementUpdateRequest, VllmPlacementViewResponse } from './dto/vllm-placement.dto';

export const IVllmPlacementService = Symbol('IVllmPlacementService');

/**
 * TASK-1165 AC-3 (C-4, OD-1, OD-2) — console-driven vLLM placement, written to the deployment repo
 * through GitLab (one commit + an auto-merged MR); nothing edits the live cluster. PLATFORM ADMIN
 * ONLY (SUPER_ADMIN, tenant-less), run first.
 */
export interface IVllmPlacementService {
  /** The desired placement, the Service pools, the deployment-repo connection's state (never its token), and the last request (status refreshed). */
  getView(): Promise<VllmPlacementViewResponse>;

  /** Validate, capacity-check, then commit the placement and open the auto-merged MR. */
  apply(request: VllmPlacementUpdateRequest): Promise<VllmPlacementApplyResponse>;
}
