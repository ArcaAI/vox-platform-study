/** Tenant checkpoints — wire types for `admin/tenants/:tenantId/checkpoints`. */

export type CheckpointStatus = 'PENDING' | 'UPLOADING' | 'RUNNING' | 'READY' | 'FAILED' | 'CANCELLED';

export type CheckpointKind = 'MANUAL' | 'SAFETY' | 'SCHEDULED';

export const CHECKPOINT_KIND_LABELS: Record<CheckpointKind, string> = { MANUAL: 'Manual', SAFETY: 'Safety', SCHEDULED: 'Scheduled' };

export interface TenantCheckpoint {
  id: string;
  tenantId: string;
  label: string;
  kind: CheckpointKind;
  origin: 'CREATED' | 'UPLOADED';
  status: CheckpointStatus;
  includesMedia: boolean;
  passphraseProtected: boolean;
  sizeBytes: number | null;
  progress: { phase: string; tablesDone: number; tablesTotal: number; bytesWritten: number } | null;
  createdAt: string;
  createdBy: string | null;
  expiresAt: string | null;
  heartbeatAt: string | null;
  failureReason: string | null;
  failureDetail: string | null;
  version: number;
}

export type RestoreStatus =
  | 'PENDING'
  | 'LOCKING'
  | 'SAFETY_CHECKPOINT'
  | 'VERIFYING'
  | 'RECONCILING'
  | 'POST_COMMIT'
  | 'COMPLETED'
  | 'COMPLETED_WITH_WARNINGS'
  | 'FAILED';

export type RestoreCategory = 'CONFIG_CONTENT' | 'USERS_ACCESS' | 'CLINICAL' | 'LOGS';

export interface TenantCheckpointRestore {
  id: string;
  checkpointId: string;
  categories: RestoreCategory[];
  reason: string;
  status: RestoreStatus;
  safetyCheckpointId: string | null;
  counts: { model: string; inserted: number; updated: number; retired: number }[] | null;
  warnings: { code: string; message: string; detail?: Record<string, unknown> }[];
  requestedBy: string;
  createdAt: string;
  lockAcquiredAt: string | null;
  lockReleasedAt: string | null;
  failureReason: string | null;
  failureDetail: string | null;
  version: number;
}

export interface CreateCheckpointRequest {
  label: string;
  includesMedia: boolean;
  passphrase?: string;
}

export interface DownloadUrl {
  url: string;
  expiresAt: string;
  filename: string;
}

export interface UploadPartTarget {
  partNumber: number;
  url: string;
}

export interface InitUploadResult {
  checkpoint: TenantCheckpoint;
  uploadId: string;
  partSizeBytes: number;
  parts: UploadPartTarget[];
  expiresAt: string;
}

export interface CompletedPart {
  partNumber: number;
  etag: string;
}

export interface RestoreRequest {
  categories: RestoreCategory[];
  reason?: string;
  password: string;
  confirmationName: string;
}

export const RESTORE_CATEGORY_LABELS: Record<RestoreCategory, { label: string; description: string }> = {
  CONFIG_CONTENT: { label: 'Configuration and content', description: 'Agents, prompts, workflows, schemas, settings and other tenant configuration.' },
  USERS_ACCESS: { label: 'Users and access', description: 'Users, roles and assignments.' },
  CLINICAL: { label: 'Clinical data', description: 'Consultations, transcripts, summaries and reports.' },
  LOGS: {
    label: 'Audit history',
    description: 'Adds back the audit log and the harness audit chain. It never changes existing rows. Billing and telemetry are not restored.',
  },
};

const TERMINAL_CHECKPOINT: readonly CheckpointStatus[] = ['READY', 'FAILED', 'CANCELLED'];
const TERMINAL_RESTORE: readonly RestoreStatus[] = ['COMPLETED', 'COMPLETED_WITH_WARNINGS', 'FAILED'];

export const isCheckpointActive = (status: CheckpointStatus): boolean => !TERMINAL_CHECKPOINT.includes(status);
export const isRestoreActive = (status: RestoreStatus): boolean => !TERMINAL_RESTORE.includes(status);

/** Said wherever a restore or a recovery is explained: these never come back from a checkpoint. */
export const RESTORE_GAPS_NOTICE =
  'Restored users must reset their password. API keys, service accounts and provider secrets do not return.';

/** A skipped tenant is recorded as cancelled with this reason; it is not an error. */
export const BULK_SKIPPED_REASON = 'TENANT_BUSY';

export type BulkRunStatus = 'RUNNING' | 'COMPLETED' | 'COMPLETED_WITH_FAILURES';

export interface BulkRunItem {
  tenantId: string;
  tenantName: string | null;
  checkpointId: string;
  status: string;
  failureReason: string | null;
  sizeBytes: string | null;
}

export interface BulkRun {
  bulkRunId: string;
  status: BulkRunStatus;
  kind: 'MANUAL' | 'SCHEDULED';
  includesMedia: boolean;
  startedAt: string;
  items: BulkRunItem[];
}

export interface BulkRunStarted {
  bulkRunId: string;
  queued: number;
  skipped: number;
  failed: number;
}

export interface RecoverableArchive {
  objectKey: string;
  sizeBytes: number;
  tenantId: string;
  checkpointId: string;
  readable: boolean;
  tenantKey?: string;
  createdAt?: string;
  includesMedia?: boolean;
  tenantExists: boolean;
  /** Null while no checkpoint record holds the archive. */
  checkpointStatus: CheckpointStatus | null;
  failureReason: string | null;
}

export interface RecoverTenantRequest {
  password: string;
  confirmationName: string;
}

export interface RecoveredTenant {
  tenantId: string;
  tenantKey: string;
  tenantName: string;
  checkpointId: string;
  notRestored: string[];
}

export const isBulkRunActive = (status: BulkRunStatus): boolean => status === 'RUNNING';
export const isBulkItemSkipped = (item: BulkRunItem): boolean => item.failureReason === BULK_SKIPPED_REASON;
