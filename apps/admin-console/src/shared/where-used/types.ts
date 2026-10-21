/**
 * TASK-1081 — the wire shapes `GET admin/{prompt,document}-templates/:id/{where-used,usage}`
 * answer with, shared by every feature that shows a "Used by" block. Features stay isolated from
 * each other (rule 13), so the common vocabulary lives here.
 */

/** One agent VERSION row that references the template. */
export interface UsageAgentRef {
  slug: string;
  versionNumber: number;
  status: string;
}

/** One workflow definition VERSION row that references the template; `id` is what the Studio addresses. */
export interface UsageWorkflowRef {
  id: string;
  slug: string;
  versionNumber: number;
}

/** One department whose prompt slots point at the template. */
export interface UsageDepartmentRef {
  id: string;
  name: string;
  slots: string[];
}
