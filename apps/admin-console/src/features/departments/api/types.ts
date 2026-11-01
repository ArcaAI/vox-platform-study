import type { BaseResource } from '@/shared/api';

/** TASK-1101 — wire vocabulary of the note-generation trigger. */
export type SummaryTriggerMode = 'MANUAL' | 'AUTO_ON_STOP';

/**
 * GET /admin/departments rows (DepartmentResponse — a bespoke DTO, NOT a
 * BaseResponse: only the fields below exist on the wire; timestamps are ISO
 * strings and `resourceStatus` is restricted to ENABLED/DISABLED).
 */
export interface Department {
  id: string;
  code?: string;
  name?: string;
  description?: string;
  parentDepartmentId?: string;
  isRootDepartment: boolean;
  createdAt: string;
  updatedAt: string;
  defaultSummaryTemplate?: string;
  preSummaryPromptId?: string;
  newPatientPromptId?: string;
  revisitPromptId?: string;
  dnaWritingStylePromptId?: string;
  promptConfig?: Record<string, unknown>;
  resourceStatus?: 'ENABLED' | 'DISABLED';
  /** TASK-1101 — the department's note-generation trigger opinion; absent = inherit tenant/system. */
  summaryTrigger?: SummaryTriggerMode;
  /** OCC row version — echoed back as If-Match/`expectedVersion` on PATCH. */
  version: number;
}

/** GET /admin/departments accepts ONLY this flag (no pagination/search). */
export interface ListDepartmentsParams {
  includeDisabled?: boolean;
  [key: string]: string | number | boolean | undefined | null;
}

/** Role assignment nested on a member row (UserRoleAssignmentResponse). */
export interface DepartmentMemberRole extends BaseResource {
  userId: string;
  roleId: string;
  roleName?: string;
  tenantId: string | null;
}

/** GET /admin/departments/:id/users rows (UserResponse; `isLead` marks the department lead). */
export interface DepartmentMember extends BaseResource {
  username: string;
  lastLoginAt?: string;
  lastActiveAt?: string;
  externalId?: string;
  isServiceAccount: boolean;
  /** True for the department's lead member (server-side membership flag). */
  isLead?: boolean;
  UserRoleAssignments?: DepartmentMemberRole[];
}

/** Minimal prompt-template shape for the prompt-config Select catalog (id + name). */
export interface PromptTemplateOption {
  id: string;
  name: string;
}

export interface CreateDepartmentRequest {
  code?: string;
  name?: string;
  description?: string;
  parentDepartmentId?: string;
  defaultSummaryTemplate?: string;
}

/** PATCH :id body — If-Match route; `expectedVersion` is added by the client. */
export interface UpdateDepartmentRequest {
  code?: string;
  name?: string;
  description?: string;
  /** null re-roots the department (removes its parent). */
  parentDepartmentId?: string | null;
  defaultSummaryTemplate?: string;
  preSummaryPromptId?: string;
  newPatientPromptId?: string;
  revisitPromptId?: string;
  promptConfig?: Record<string, unknown>;
  resourceStatus?: 'ENABLED' | 'DISABLED';
}

/** PATCH :id/prompt-config body — If-Match route, version added by the client. */
export interface UpdateDepartmentPromptConfigRequest {
  preSummaryPromptId?: string;
  newPatientPromptId?: string;
  revisitPromptId?: string;
  dnaWritingStylePromptId?: string;
}

/**
 * TASK-1102 — READ-ONLY projections used by the department summary. The writes live elsewhere
 * (Workflow assignments, DNA writing styles › House styles); these mirror the wire shapes
 * field-for-field for the subset shown here (features never import each other — rule 13).
 */
export interface DepartmentWorkflowAssignment {
  id: string;
  scope: 'TENANT' | 'DEPARTMENT';
  scopeId: string | null;
  workflowDefinitionSlug: string;
  /** Empty = the tier's "any visit type" slot. */
  selectorTags: string[];
  /** The one row of its set that the cascade serves. */
  isDefault: boolean;
}

export interface DepartmentHouseStyleSummary {
  id: string;
  scope: 'TENANT' | 'DEPARTMENT';
  departmentId: string | null;
  name: string;
  isActive: boolean;
}

/** PATCH :id/summary-trigger body — If-Match route; `null` clears the opinion (inherit). Version added by the client. */
export interface UpdateDepartmentSummaryTriggerRequest {
  summaryTrigger: SummaryTriggerMode | null;
}
