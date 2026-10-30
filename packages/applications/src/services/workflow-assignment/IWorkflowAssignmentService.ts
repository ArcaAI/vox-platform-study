import { PipelinePolicyScope } from '@arcaai/domains';
import { UpsertWorkflowAssignmentRequest, WorkflowAssignmentResponse } from './dto';

export const IWorkflowAssignmentService = Symbol('IWorkflowAssignmentService');

/** Which tier supplied the resolved slug. `platform-default` means NO tier had an
 *  opinion — the dispatcher keeps its own platform-default resolution. */
export type WorkflowAssignmentSource = 'department' | 'tenant' | 'platform-default';

export interface ResolvedWorkflowAssignment {
  /** `null` ⇒ no tier assigned anything resolvable; the caller uses the platform default.
   *  TASK-1102 — only a key's DEFAULT row is ever resolved; `source` is the tier it came from. */
  workflowDefinitionSlug: string | null;
  source: WorkflowAssignmentSource;
  /**
   * TASK-891 — the selector of the row that actually matched, canonical and sorted; `[]`
   * when the unqualified row won (or when the platform default applied). A caller that
   * must know whether TAG SELECTION happened — e.g. that the consultation's visit type
   * picked a more specific workflow than the tier's plain default — reads this rather
   * than re-deriving it.
   */
  selector: string[];
}

/** TASK-1102 (OD-12) — one slug of a tier's workflow set. */
export interface WorkflowSetEntry {
  slug: string;
  /** The tier's UNQUALIFIED (`''` selector) default — what `resolve()` serves without a visit-type match. */
  isDefault: boolean;
}

/** TASK-1102 (OD-12) — the department's and the tenant's workflow sets for one palette. */
export interface WorkflowSets {
  /** Empty when no department was given, or the department assigns nothing. */
  department: WorkflowSetEntry[];
  tenant: WorkflowSetEntry[];
}

/** TASK-1102 — the 409 codes of the set invariants (lane-local; not part of the stage-C contract). */
export const WorkflowAssignmentErrorCode = {
  /** 409 — the slug is already a row of this key's set. */
  WORKFLOW_ASSIGNMENT_DUPLICATE: 'WORKFLOW_ASSIGNMENT_DUPLICATE',
  /** 409 — the default row of a set that still has other rows cannot be removed. */
  WORKFLOW_DEFAULT_IN_USE: 'WORKFLOW_DEFAULT_IN_USE',
} as const;

export interface IWorkflowAssignmentService {
  /**
   * `department override → tenant default → platform default`. WITHIN each of the two
   * real tiers, a row whose selector is a SUBSET of `selectorTags` is a candidate, most
   * specific first, and the unqualified row last (TASK-891, mirrors
   * `IAgentAssignmentService.resolve`'s TASK-884 selector walk) — so a caller that
   * supplies none resolves exactly what it always did. The TIER order is untouched: a
   * tenant-tier tag match still loses to a department-tier one. Falls through to the
   * platform default only when NEITHER tier has a resolvable candidate (matched or not).
   *
   * Returns the slug AND its source so the dispatcher (and the runs tab) can say WHY a
   * workflow was chosen.
   */
  resolve(tenantId: string, paletteKey: string, departmentId?: string | null, selectorTags?: readonly string[]): Promise<ResolvedWorkflowAssignment>;

  listForPalette(paletteKey: string): Promise<WorkflowAssignmentResponse[]>;
  getById(id: string): Promise<WorkflowAssignmentResponse>;
  /** POST adds a workflow to a key's set (the first row is the default); PATCH (If-Match) re-points the default row. */
  upsert(dto: UpsertWorkflowAssignmentRequest, expectedVersion?: number): Promise<WorkflowAssignmentResponse>;
  /** TASK-1102 — make this row its key's default; the previous default is demoted in the same transaction. */
  setDefault(id: string, expectedVersion?: number, reason?: string | null): Promise<WorkflowAssignmentResponse>;
  /** TASK-1102 — the department and tenant workflow sets (picker + the `WORKFLOW_NOT_IN_DEPARTMENT` gate). */
  listWorkflowSets(tenantId: string, paletteKey: string, departmentId: string | null): Promise<WorkflowSets>;
  remove(id: string, expectedVersion?: number, reason?: string | null): Promise<WorkflowAssignmentResponse>;
}

export { PipelinePolicyScope };
