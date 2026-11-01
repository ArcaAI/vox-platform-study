import {
  AddContextRequest,
  AddAudioRecordingRequest,
  AddRawSummaryRequest,
  AddNamedEntitiesRequest,
  UpdateContextRequest,
  ContextItemResponse,
  ContextItemVersionResponse,
  AudioRecordingResponse,
  SummaryMetaResponse,
  NamedEntityResponse,
  ContextFiltersDto,
  PaginatedContextItemResponse,
  AggregateNerResponse,
  VersionDiffResponse,
} from './dto';
import type { ConsultationNoteSyncResponse } from '../external-sync/dto/external-sync.dto';

export type ContextVersionChangeSource = 'segment_edit' | 'feedback' | 'manual' | 'ai' | 'ai_section_regen';

export interface AppendContextVersionInput {
  contextItemId: string;
  content: string;
  expectedVersion?: number;
  changeSource: ContextVersionChangeSource;
  changeReason?: string;
  changedBy: string;
  metaData?: Record<string, unknown>;
}

export abstract class IContextService {
  // Context Item CRUD
  // `contextSchemaVersionId` — threaded from the
  // `X-Context-Schema-Version` request header; ignored when `request.kindKey`
  // is absent.
  abstract addContext(consultationId: string, request: AddContextRequest, contextSchemaVersionId?: string): Promise<ContextItemResponse>;
  abstract updateContext(contextItemId: string, request: UpdateContextRequest): Promise<ContextItemResponse>;
  // Soft-delete a context item (notes / case-notes / files).
  abstract deleteContext(contextItemId: string): Promise<void>;

  // Audio Recording
  abstract addAudioRecording(consultationId: string, request: AddAudioRecordingRequest): Promise<ContextItemResponse>;
  abstract getAudioRecordings(consultationId: string): Promise<AudioRecordingResponse[]>;

  // Summary
  abstract addRawSummary(consultationId: string, request: AddRawSummaryRequest): Promise<ContextItemResponse>;
  abstract getSummaryMeta(contextItemId: string): Promise<SummaryMetaResponse | null>;

  // Named Entities
  abstract addNamedEntities(contextItemId: string, request: AddNamedEntitiesRequest): Promise<NamedEntityResponse[]>;
  abstract getNamedEntities(contextItemId: string): Promise<NamedEntityResponse[]>;
  abstract getNamedEntitiesByClass(contextItemId: string, className: string): Promise<NamedEntityResponse[]>;
  abstract getAggregateNamedEntities(consultationId: string, scope: 'single' | 'chain'): Promise<AggregateNerResponse>;

  // Version History
  // TASK-1103 (F-3): every version read names the consultation the item must belong to — an item
  // of ANOTHER consultation (or tenant) is a 404. Each version carries its `externalSync[]` (OD-5).
  abstract getVersionHistory(contextItemId: string, consultationId: string): Promise<ContextItemVersionResponse[]>;
  abstract getVersion(contextItemId: string, versionNumber: number, consultationId: string): Promise<ContextItemVersionResponse | null>;
  /** TASK-1103 (W2 review) — 404 unless the item belongs to `consultationId` (same check as the version reads). */
  abstract assertContextItemOfConsultation(contextItemId: string, consultationId: string): Promise<void>;
  abstract diffVersions(contextItemId: string, fromVersion: number, toVersion: number, consultationId: string): Promise<VersionDiffResponse>;
  /**
   * TASK-1103 (OD-5) — for a list page: each consultation's current note at its newest version, with
   * that version's EMR-sync entries. A consultation without a note is absent from the map.
   */
  abstract noteSyncForConsultations(consultationIds: string[]): Promise<Map<string, ConsultationNoteSyncResponse>>;
  /**
   * Append a new version to an item (the only write path for edits). Refused with 409 when the
   * consultation's content is locked (approved / closed). `expectedVersion` is the item's
   * `currentVersionNumber` the caller saw (412 on drift).
   */
  abstract appendVersion(input: AppendContextVersionInput): Promise<{ versionNumber: number }>;

  // Query Methods
  abstract getContextItems(consultationId: string, filters?: ContextFiltersDto): Promise<ContextItemResponse[]>;
  abstract getContextItemsPaginated(consultationId: string, filters?: ContextFiltersDto): Promise<PaginatedContextItemResponse>;
  abstract getSharedContext(consultationId: string): Promise<ContextItemResponse[]>;
  abstract getSharedCaseNotes(consultationId: string): Promise<ContextItemResponse[]>;
  abstract getTranscripts(consultationId: string): Promise<ContextItemResponse[]>;
  abstract getCaseNotes(consultationId: string): Promise<ContextItemResponse[]>;
  abstract getWorknotes(consultationId: string): Promise<ContextItemResponse[]>;
  abstract getSummaries(consultationId: string): Promise<ContextItemResponse[]>;
  abstract getPreSummaries(consultationId: string): Promise<ContextItemResponse[]>;
  abstract getContextItemWithRelations(contextItemId: string): Promise<ContextItemResponse | null>;

  // Convenience Methods
  abstract addTranscript(consultationId: string, content: string): Promise<ContextItemResponse>;
  abstract addTranscription(consultationId: string, content: string, structuredData?: Record<string, unknown>): Promise<ContextItemResponse>;
  abstract addCaseNote(consultationId: string, content: string): Promise<ContextItemResponse>;
  abstract addWorknote(consultationId: string, content: string): Promise<ContextItemResponse>;
  abstract addPreSummary(consultationId: string, content: string, dnaWritingStyleId?: string): Promise<ContextItemResponse>;
  abstract getTranscriptions(consultationId: string): Promise<ContextItemResponse[]>;
}

export const IContextServiceToken = Symbol('IContextService');
