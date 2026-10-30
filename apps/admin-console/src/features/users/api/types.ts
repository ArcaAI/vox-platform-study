import type { BaseResource, ListParams, ResourceStatus } from '@/shared/api';

/** GET /admin/users rows (UserResponse; ISO timestamps). */
export interface User extends BaseResource {
  username: string;
  lastLoginAt?: string;
  lastActiveAt?: string;
  externalId?: string;
  isServiceAccount: boolean;
  UserRoleAssignments?: UserRoleAssignment[];
  /** e.g. `['auto-provisioned']` on a user HOPE created from a context-schema identity field (TASK-950). */
  tags?: string[];
}

export interface CreateUserRequest {
  username: string;
  password: string;
  email?: string;
  externalId?: string;
  isServiceAccount?: boolean;
  roleId?: string;
  departmentId?: string;
  isPrimaryDepartment?: boolean;
}

export interface UpdateUserRequest {
  username?: string;
  resourceStatus?: 'ENABLED' | 'DISABLED';
  password?: string;
  externalId?: string;
  isServiceAccount?: boolean;
}

export type UserExportFormat = 'csv' | 'xlsx' | 'pdf';

export interface ExportUsersParams extends ListParams {
  format: UserExportFormat;
  /** Membership-based tenant scope (in-page tenant filter). */
  tenantId?: string;
  /**
   * Comma-separated user ids — the grid selection (same shape as `filters` /
   * `sort` / `searchFields`, because `ListParams` is scalar-valued and the
   * gateway query string carries scalars only). OMIT it to export the whole
   * filtered view; never send an empty string, which would read as "export the
   * empty set". The gateway treats the set as a NARROWING filter on the
   * caller's tenant-scoped query, never as a by-id fetch.
   */
  ids?: string;
}

export interface BulkUserActionRequest {
  action: 'enable' | 'disable' | 'delete' | 'assign-departments' | 'assign-role';
  ids: string[];
  departmentIds?: string[];
  primaryDepartmentId?: string;
  roleId?: string;
}

export interface BulkUserActionResult {
  action: string;
  total: number;
  succeeded: number;
  failed: number;
  results: { id: string; success: boolean; error?: string }[];
}

export interface UserSetting extends BaseResource {
  name: string;
  key: string;
  value: string;
  dataType: string;
  namespace?: string;
  userId: string;
}

export interface UpdateUserSettingRequest {
  value: string;
  dataType?: string;
  name?: string;
}

export interface ResetPasswordRequest {
  mode?: 'temporary' | 'link';
  temporaryPassword?: string;
}

export interface ResetPasswordResult {
  mode: 'temporary' | 'link';
  temporaryPassword?: string;
  token?: string;
  resetPath?: string;
  expiresInSeconds?: number;
  emailSent?: boolean;
}

/** TASK-1102 (D-W0-1 c) — the only writable part of an assignment's `scopeOverrides`. */
export interface RoleAssignmentScopeOverrides {
  /** Departments of the assignment's tenant a `DEPARTMENT_ADMIN` assignment administers. */
  departmentIds?: string[];
}

export interface UserRoleAssignment extends BaseResource {
  userId: string;
  roleId: string;
  roleName?: string;
  tenantId: string | null;
  /**
   * TASK-1102 — the departments a DEPARTMENT_ADMIN assignment administers. The gateway accepts this
   * on write; the roles LIST does not return it yet (reported as a backend gap), so the roles tab
   * shows it only when present.
   */
  scopeOverrides?: RoleAssignmentScopeOverrides | null;
}

export interface AssignRoleRequest {
  roleId: string;
  tenantId?: string;
  /** TASK-1102 — required in practice for DEPARTMENT_ADMIN; 400 when an id is not a live department of the tenant. */
  scopeOverrides?: RoleAssignmentScopeOverrides;
}

export interface UserProfile extends BaseResource {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  avatarId?: string;
  preferredPromptTemplateId?: string;
  /** Tenant staff identifier (TASK-950) — unique per tenant; `null` means cleared. */
  staffId?: string | null;
  userId: string;
}

export interface UpdateUserProfileRequest {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  avatarId?: string;
  preferredPromptTemplateId?: string | null;
  /** `null` clears it. Omit to leave the current value untouched. */
  staffId?: string | null;
}

export interface VoiceProfile {
  id: string;
  userId: string;
  isActive: boolean;
  label: string | null;
  modelId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** GET/POST/PATCH /admin/users/:id/departments rows. */
export interface UserDepartment {
  id: string;
  userId: string;
  departmentId: string;
  departmentName?: string;
  departmentCode?: string;
  isPrimary: boolean;
  tenantId: string;
  resourceStatus?: ResourceStatus;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface AssignDepartmentRequest {
  departmentId: string;
  isPrimary?: boolean;
}

/** PATCH :id/departments/:assignmentId body — If-Match route, version added by client. */
export interface UpdateDepartmentRequest {
  isPrimary?: boolean;
}

/** PATCH :id/departments (bulk reconcile to the given set). */
export interface SetUserDepartmentsRequest {
  departmentIds: string[];
  primaryDepartmentId?: string;
}

/** POST /api/auth/impersonate (BFF route, not the proxy). */
export interface ImpersonateRequest {
  userId: string;
  targetTenantId?: string;
  reason?: string;
}

/** SafeSession projection + impersonation summary returned by the BFF. */
export interface ImpersonationState {
  impersonation: { targetUserId: string; targetUsername: string; expiresAt: string };
  [key: string]: unknown;
}
