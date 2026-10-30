/**
 * Self-service surfaces every authenticated console user can reach:
 * tenants/me, tenants/me/entitlements, user/me settings + preferences.
 */

import type { BaseResource, ResourceStatus } from '@/shared/api';

export type WorkflowMode = 'local' | 'remote';

/** GET /users/me/preferences (UserPreferencesResponse). */
export interface UserPreferences {
  workflowMode?: WorkflowMode;
  language?: string;
  dnaStyleId?: string;
  localConfig?: LocalWorkflowConfig;
  /** Read-only: the active voice enrollment. */
  activeVoiceProfile?: { id: string; label?: string; modelId?: string; createdAt: string };
  custom?: Record<string, unknown>;
  transcriptionMode: 'LOCAL' | 'BACKEND';
  transcriptionModeLocked: boolean;
  updatedAt: string;
}

export interface LocalWorkflowConfig {
  noiseCancellation?: { modelId?: string; level?: 'low' | 'medium' | 'high' };
  stt?: { modelId?: string };
  vad?: { modelId?: string; sensitivity?: number };
  ner?: { modelId?: string; autoExtract?: boolean };
  diarization?: { enabled?: boolean; autoEnroll?: boolean };
  voiceProfile?: { autoActivateLatest?: boolean; similarityThreshold?: number; useBackendAnchor?: boolean };
}

/** PATCH /users/me/preferences body. */
export interface UpdateUserPreferencesRequest {
  workflowMode?: WorkflowMode;
  language?: string;
  dnaStyleId?: string;
  localConfig?: LocalWorkflowConfig;
  custom?: Record<string, unknown>;
}

// ─── TASK-1102 — the clinician's own note-template bindings (AC-13, OD-4 a) ───

/** `''` = the binding applies to every visit type. */
export type NoteTemplateVisitType = '' | 'new-visit' | 'revisit';

/** MyDocumentTemplateAssignmentResponse — one DOCTOR-tier binding. `version` is the If-Match value. */
export interface MyNoteTemplateBinding {
  id: string;
  clinicianUserId: string;
  /** null = the doctor's general binding (every department without its own). */
  departmentId: string | null;
  visitTypeKey: string;
  documentTemplateSlug: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Where an entry of the allowed set comes from; `catalog` = servable but bound by no tier. */
export type SelectableDocumentTemplateTier = 'department' | 'tenant' | 'catalog' | 'default';

/** SelectableDocumentTemplateResponse. */
export interface SelectableDocumentTemplate {
  slug: string;
  name: string | null;
  tier: SelectableDocumentTemplateTier;
  visitTypeKeys: string[];
  isTenantDefault: boolean;
}

/** `GET tenants/me/document-templates`. */
export interface SelectableDocumentTemplateList {
  data: SelectableDocumentTemplate[];
  departmentId: string | null;
  overrideSlug: string | null;
}

/** GET /users/me/settings row (UserSettingResponse) — the account feature's own copy of the shape. */
export interface UserSetting extends BaseResource {
  name: string;
  key: string;
  value: string;
  dataType: string;
  namespace?: string;
  userId: string;
}

/** PUT /users/me/settings/:namespace/:key body. */
export interface UpdateUserSettingRequest {
  value: string;
  dataType?: string;
  name?: string;
}

/** GET /users/me/departments row. */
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
