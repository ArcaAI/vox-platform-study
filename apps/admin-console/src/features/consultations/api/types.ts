import type { Paginated } from '@/shared/api';

import {
  CONSULTATION_STATUSES,
  normalizeLegacyConsultationStatus,
  type ConsultationLifecycleFields,
  type ConsultationProcessing,
  type ConsultationStatus,
} from '@arcaai/types';

export { CONSULTATION_STATUSES };
export type { ApprovalSummary, EncounterSummary } from '@arcaai/types';
export type { ActivityEntry, ActivityKind, ActivityRunRecord, ConsultationActivityPage, ConsultationProcessing, ConsultationStatus, EncounterBlock, ItemVersionDetail, ItemVersionSummary, RunSummary } from '@arcaai/types';

/**
 * Normalise a status string from either vocabulary (the seven-value lifecycle or a legacy
 * twelve-value row still in flight) to `{ status, processing }`; null when it is in neither.
 */
export function normalizeConsultationStatus(value: string | undefined | null, processing?: ConsultationProcessing) {
  return value ? normalizeLegacyConsultationStatus(value, processing) : null;
}

/** Embedded doctor info (DoctorInfo on the gateway). */
export interface ConsultationDoctor {
  id: string;
  username: string;
  firstName?: string;
  lastName?: string;
}

/** Embedded department info (DepartmentInfo on the gateway). */
export interface ConsultationDepartment {
  id: string;
  code?: string;
  name?: string;
}

/**
 * Related context item (ContextItemResponse subset) — only on the `GET :id`
 * detail. `type` is the ContextItemType enum (TRANSCRIPT, RAW_SUMMARY,
 * MODIFIED_SUMMARY, PRE_SUMMARY, WORKNOTE, CASE_NOTE, NAMED_ENTITY,
 * AUDIO_RECORDING, ATTACHMENT, SIGNED_NOTE); `source` is USER | AI | SYSTEM.
 */
export interface ConsultationContextItem {
  id: string;
  consultationId: string;
  type: string;
  source: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * The workflow run that governed this consultation, derived by the gateway from
 * `Consultation.metadata.governingEngine` (`GoverningRunSummary` in
 * `@arcaai/types`). Mirrored here rather than imported because the field is
 * always present on `ConsultationResponse` but the console must tolerate a
 * gateway that predates it: `undefined` and `null` both mean "not governed".
 *
 * `status` is the PERSISTED vocabulary only. Degradation is a per-run FLAG, so
 * a run that finished with degraded or skipped-for-cause nodes is
 * `COMPLETED` + `degraded: true` — never a `DEGRADED` status.
 */
export interface GoverningRun {
  workflowDefinitionSlug: string;
  workflowRunId: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELED' | 'TIMED_OUT';
  degraded: boolean;
  decidedAt: string;
  failureReason: string | null;
  /**
   * TASK-1068 — what a RUNNING run is parked on (`GUARDRAIL_HOLD` / `HUMAN_REVIEW`), beside its
   * status. Absent from a gateway that predates it, and once the run has ended.
   */
  waitingOn?: 'HUMAN_REVIEW' | 'GUARDRAIL_HOLD' | null;
  waitingSince?: string;
}

/** GET /admin/consultations rows and :id detail (ConsultationResponse). */
export interface Consultation {
  id: string;
  patientId: string;
  doctorId: string;
  doctor?: ConsultationDoctor;
  departmentId?: string;
  department?: ConsultationDepartment;
  /** yyyy-MM-dd. */
  appointmentDate: string;
  /** Present on re-visits/referrals; absent on initial visits. */
  parentConsultationId?: string;
  /** ConsultationStatus enum value (legacy rows may carry metadata strings). */
  status?: string;
  /** Background work on the consultation (`IDLE`, `SUMMARIZING`, `AWAITING_REVIEW`, …). */
  processing?: string;
  /** Why `processing` is what it is — `NOTE_READY` on `IDLE` means a written note. */
  processingReason?: string | null;
  metadata?: Record<string, unknown>;
  /**
   * Lifecycle DTO fields (C-02). All optional: a gateway that predates a field, or a legacy row,
   * omits it, and the drawer hides every section whose fields are all absent.
   */
  approval?: ConsultationLifecycleFields['approval'];
  closedReason?: ConsultationLifecycleFields['closedReason'];
  closedAt?: ConsultationLifecycleFields['closedAt'];
  reopenCount?: ConsultationLifecycleFields['reopenCount'];
  reopenAllowed?: ConsultationLifecycleFields['reopenAllowed'];
  recordable?: ConsultationLifecycleFields['recordable'];
  currentEncounterSeq?: ConsultationLifecycleFields['currentEncounterSeq'];
  encounters?: ConsultationLifecycleFields['encounters'];
  lastActivityAt?: ConsultationLifecycleFields['lastActivityAt'];
  autoCloseAt?: ConsultationLifecycleFields['autoCloseAt'];
  /** The caller's external reference (visit id) for the consultation, when one was stated at open. */
  externalRef?: string | null;
  /** The SPOKEN (source) language, e.g. `ml-en`. */
  language?: string | null;
  /** `null` = ungoverned; absent = a gateway that predates the field, read the same way. */
  governingRun?: GoverningRun | null;
  /** Only populated by the :id detail (findWithRelations includes them). */
  contextItems?: ConsultationContextItem[];
  createdAt: string;
  updatedAt: string;
}

/** { data, count, page, limit } — page echoes the 1-based request page. */
export type PaginatedConsultations = Paginated<Consultation>;

/**
 * GET /admin/consultations filters. NOTE: unlike the platform-wide 0-based
 * PaginatedQuery, this endpoint is 1-BASED — the controller coerces
 * `Number(page) || 1` and the repository skips `(page - 1) * limit`, so
 * page=0 silently behaves as page=1. There is NO server-side type
 * (new/revisit) param — that attribute is derived per row (visitTypeOf).
 */
export interface ListConsultationsParams {
  /** 1-based page (0 coerces to 1 server-side). */
  page?: number;
  limit?: number;
  patientId?: string;
  doctorId?: string;
  departmentId?: string;
  status?: ConsultationStatus;
  /**
   * "field:asc|desc" (see `serializeSort` in `grid-url-state.ts`). The
   * gateway allow-list is `updatedAt | createdAt | appointmentDate | status`
   * (`CONSULTATION_SORTABLE_FIELDS`) — anything else is a 400.
   */
  sort?: string;
  /** Keeps the params assignable to QueryParams. */
  [key: string]: string | number | boolean | undefined | null;
}

/** GET aggregate — from/to are REQUIRED (400 without both). */
export interface ConsultationAggregateParams {
  /** Range start (ISO-8601 / yyyy-MM-dd). */
  from: string;
  /** Range end (ISO-8601 / yyyy-MM-dd). */
  to: string;
  /** Forced bucket size; omitted = day, or month for >70-day spans. */
  granularity?: 'day' | 'month';
  [key: string]: string | number | boolean | undefined | null;
}

/** One zero-filled date bucket (ConsultationAggregateBucket). */
export interface ConsultationAggregateBucket {
  /** Stable key: yyyy-MM-dd (day) or yyyy-MM (month). */
  key: string;
  /** Axis label: "MMM d" (day) or "MMM" (month). */
  label: string;
  /** Bucket start (ISO-8601, inclusive). */
  start: string;
  /** Bucket end (ISO-8601, inclusive). */
  end: string;
  /** Initial visits (parentConsultationId IS NULL). */
  newVisits: number;
  /** Follow-ups (parentConsultationId IS NOT NULL). */
  revisits: number;
  total: number;
}

/** GET aggregate response (ConsultationAggregateResponse). */
export interface ConsultationAggregate {
  buckets: ConsultationAggregateBucket[];
  totals: {
    total: number;
    newVisits: number;
    revisits: number;
  };
  granularity: 'day' | 'month';
  refreshedAt: string;
}

export const VISIT_TYPES = ['new', 'revisit'] as const;

export type ConsultationVisitType = (typeof VISIT_TYPES)[number];

/**
 * Row attribute mirroring the aggregate DTO semantics: no parent ⇒ initial
 * ("new") visit, parent present ⇒ revisit. The list API exposes no type
 * filter param, so any type filtering is client-side over the loaded page.
 */
export function visitTypeOf(consultation: Pick<Consultation, 'parentConsultationId' | 'metadata'>): ConsultationVisitType {
  // A visit type the caller STATED at open (recorded as `metadata.visitType` by the schema's
  // visit-type marker) wins over the parent-link derivation, exactly as the platform's own
  // prompt and workflow selection read it. Only the two catalogue keys are recognised.
  const stated = consultation.metadata?.visitType;
  if (stated === 'revisit') return 'revisit';
  if (stated === 'new-visit') return 'new';
  return consultation.parentConsultationId ? 'revisit' : 'new';
}

// ---------------------------------------------------------------------------
// Prompt Inspector — `POST admin/consultations/:id/prompt-preview` and the stored, Transit-encrypted
// composed-prompt records. The preview's egress side carries COUNTS only; message text is returned
// only in the two views an authorized reader asked for.
// ---------------------------------------------------------------------------

export const PROMPT_PREVIEW_PHASES = ['live', 'pre-summary', 'finalize'] as const;
export type PromptPreviewPhase = (typeof PROMPT_PREVIEW_PHASES)[number];

export interface PromptPreviewRequest {
  phase: PromptPreviewPhase;
  agentSlug?: string;
}

export type PromptLocality = 'local' | 'cloud';

export interface PromptMessages {
  system: string;
  user: string;
}

export interface PromptFragmentExclusion {
  key: string;
  reason: string;
  detail?: string;
}

export interface PromptPreviewResponse extends PromptMessages {
  locality: PromptLocality;
  /** The pseudonymized text a cloud provider would receive; `null` on a local provider. */
  providerView: PromptMessages | null;
  egressPreview: { detected: Record<string, number>; redacted: number };
  tokenEstimate: { system: number; user: number };
  /** Where the instruction came from (agent / template / version) — rendered as given. */
  resolvedFrom: unknown;
  selected: string[];
  excluded: PromptFragmentExclusion[];
  blocks: { key: string; chars: number; truncated: boolean }[];
}

/** `GET admin/composed-prompts?consultationId=` row — metadata only. */
export interface ComposedPromptRecordSummary {
  id: string;
  consultationId: string | null;
  agentSlug: string | null;
  phase: string;
  provider: string;
  locality: PromptLocality;
  sha256?: string;
  createdAt: string;
}

/** `GET admin/composed-prompts/:id` — the decrypted messages (an audited read server-side). */
export interface ComposedPromptRecord extends ComposedPromptRecordSummary, PromptMessages {}
