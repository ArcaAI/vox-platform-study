import { BadRequestException, Controller, Get, Inject, Param, ParseIntPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  ActivityItemGuardrailNoticeResponse,
  ActivityRunRecordResponse,
  AdminConsultationActivityQuery,
  AdminConsultationAttachmentDetailResponse,
  AdminConsultationAttachmentResponse,
  AdminConsultationRecordingQuery,
  AdminConsultationTranscriptQuery,
  AdminNoteProvenanceResponse,
  ConsultationActivityPageResponse,
  ConsultationTranscriptPageResponse,
  EncounterRecapResponse,
  IConsultationHistoryServiceToken,
  ItemRunsQuery,
  ItemVersionDetailResponse,
  ItemVersionDiffQuery,
  ItemVersionSummaryResponse,
  NoteCoverageGapsResponse,
  RunSummaryResponse,
  VersionDiffResponse,
  type IConsultationHistoryService,
} from '@arcaai/applications';
import { CanRead, ForbidApiKey, ForbidServiceAccount, RequiredSvcScopes } from '../../decorators';
import { ConsultationRecordingResponse } from '../consultation/dto/lifecycle.response';

const ADMIN = { admin: true } as const;

function assertVersion(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) throw new BadRequestException(`${name} must be a positive integer`);
}

/**
 * The admin read plane over a consultation's history: the oldest-first activity feed, an item's
 * version history, one decrypted version, a diff and the AI runs behind a version.
 *
 * Every route acts on the caller's CLS tenant; a consultation or item of another tenant is 404,
 * never 403. Reads are audited — the content is PHI.
 */
@ApiBearerAuth()
// TASK-1078 — the shapes `items[]` carries (`run`, `guardrailNotices`), named in the document.
@ApiExtraModels(RunSummaryResponse, ActivityItemGuardrailNoticeResponse)
@ApiTags('admin-consultations')
@ForbidApiKey()
@RequiredSvcScopes('svc:admin:consultation-admin:manage')
@Controller('admin/consultations')
@CanRead('Consultation')
export class AdminConsultationHistoryController {
  constructor(@Inject(IConsultationHistoryServiceToken) private readonly history: IConsultationHistoryService) {}

  // AUTH-NOTE: the class decorator UNDERSTATES this route's gate — ConsultationHistoryService admits
  // only a SUPER_ADMIN, a TENANT_ADMIN of the working tenant or a service account on the admin plane
  // (assertPromptInspectorAccess, 403 `CONSULTATION_HISTORY_FORBIDDEN`; a doctor holding
  // read:Consultation is refused). Row-independent, so it runs before the consultation is resolved;
  // another tenant's consultation is still 404 for an admin. The same holds for every handler below.
  @Get(':id/activity')
  @ApiOperation({
    summary: 'Read a consultation`s activity feed',
    description:
      'The consultation`s items, feedback and lifecycle moments as one oldest-first, keyset-paged series, with run summaries and first-page aggregates. ' +
      'Consecutive transcript segments collapse into runs unless `grouping=none`. ' +
      'Admin filters: `agent` / `node` / `outcome` / `stopReason` keep the items an AI run with those properties produced; ' +
      '`guardrail` keeps `warned` / `blocked` items by their guardrail marker, or `open` items an OPEN notice marks. Audited.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({ status: 200, type: ConsultationActivityPageResponse })
  @ApiResponse({ status: 400, description: 'Invalid query or cursor.' })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation in this tenant.' })
  async getActivity(@Param('id') id: string, @Query() query: AdminConsultationActivityQuery): Promise<ConsultationActivityPageResponse> {
    return (await this.history.getActivity(id, query, ADMIN)) as ConsultationActivityPageResponse;
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/items/:itemId/versions')
  @ApiOperation({ summary: 'List an item`s versions', description: 'Newest first, metadata only — no content. Audited.' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'itemId', description: 'Context item ID' })
  @ApiResponse({ status: 200, type: ItemVersionSummaryResponse, isArray: true })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation or item in this tenant.' })
  async listVersions(@Param('id') id: string, @Param('itemId') itemId: string): Promise<ItemVersionSummaryResponse[]> {
    return (await this.history.listItemVersions(id, itemId, ADMIN)) as ItemVersionSummaryResponse[];
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/items/:itemId/versions/:n')
  @ApiOperation({
    summary: 'Read one version of an item, decrypted',
    description: 'The version`s content, decrypted from Vault-Transit ciphertext. Audited.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'itemId', description: 'Context item ID' })
  @ApiParam({ name: 'n', description: 'Version number', type: Number })
  @ApiResponse({ status: 200, type: ItemVersionDetailResponse })
  @ApiResponse({ status: 400, description: 'Invalid version number.' })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation, item or version in this tenant.' })
  async getVersion(
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Param('n', ParseIntPipe) n: number,
  ): Promise<ItemVersionDetailResponse> {
    assertVersion(n, 'n');
    return (await this.history.getItemVersion(id, itemId, n, ADMIN)) as ItemVersionDetailResponse;
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/items/:itemId/versions/:n/diff')
  @ApiOperation({ summary: 'Diff two versions of an item', description: 'Version `n` (`to`) against `against` (`from`), both decrypted. Audited.' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'itemId', description: 'Context item ID' })
  @ApiParam({ name: 'n', description: 'Version number (the `to` side)', type: Number })
  @ApiResponse({ status: 200, type: VersionDiffResponse })
  @ApiResponse({ status: 400, description: 'Invalid version number or `against`.' })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation, item or version in this tenant.' })
  async diff(
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Param('n', ParseIntPipe) n: number,
    @Query() query: ItemVersionDiffQuery,
  ): Promise<VersionDiffResponse> {
    assertVersion(n, 'n');
    return this.history.diffItemVersions(id, itemId, n, query.against, ADMIN);
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/items/:itemId/runs')
  @ApiOperation({
    summary: 'List the AI runs behind an item version',
    description: 'The run that produced `version` (the current one when absent); empty when none is recorded. Audited.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'itemId', description: 'Context item ID' })
  @ApiResponse({ status: 200, type: ActivityRunRecordResponse, isArray: true })
  @ApiResponse({ status: 400, description: 'Invalid `version`.' })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation or item in this tenant.' })
  async listRuns(@Param('id') id: string, @Param('itemId') itemId: string, @Query() query: ItemRunsQuery): Promise<ActivityRunRecordResponse[]> {
    return (await this.history.listItemRuns(id, itemId, query.version, ADMIN)) as ActivityRunRecordResponse[];
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one. The gaps quote the note's clinical
  // content, so they sit behind the same audience as the decrypted versions above.
  @Get(':id/notes/:noteId/coverage-gaps')
  @ApiOperation({
    summary: 'Read a note`s coverage gaps',
    description:
      'The gaps the coverage check left in a generated note (`:noteId` = the NOTE context item), decrypted and ranked for review: allergy, ' +
      'medication and vital gaps are `safetyCritical` and come first, then the rest in the note`s section order. A note with no stored ' +
      'coverage report answers `available: false` with no gaps. Audited with counts only.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'noteId', description: 'NOTE (RAW_SUMMARY) context item ID' })
  @ApiResponse({ status: 200, type: NoteCoverageGapsResponse })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation, or no such note in it, in this tenant.' })
  async getNoteCoverageGaps(@Param('id') id: string, @Param('noteId') noteId: string): Promise<NoteCoverageGapsResponse> {
    return (await this.history.getNoteCoverageGaps(id, noteId, ADMIN)) as NoteCoverageGapsResponse;
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one. This route and the five below it
  // also refuse a service account outright, whatever scope it holds: OD-4 limits the session-detail
  // screens to people, and these answer with presigned audio and decrypted text.
  @Get(':id/recording')
  @ForbidServiceAccount()
  @ApiOperation({
    summary: 'Read a consultation`s recording, part by part',
    description:
      'The same answer as `GET consultations/:id/recording`: each part sits on the consultation-wide timeline at `startMs`, with a presigned URL valid until `expiresAt`, and a part ' +
      'that cannot be signed carries `url: null`. Read it again for fresh links when one expires, with `resign=true`. Audited with the parts, never the links.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({ status: 200, type: ConsultationRecordingResponse })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation in this tenant; `RECORDING_NOT_READY` when no audio was stored.' })
  @ApiResponse({ status: 410, description: '`RECORDING_EXPIRED` — retention removed the audio. The transcript and notes stay.' })
  async getRecording(@Param('id') id: string, @Query() query: AdminConsultationRecordingQuery): Promise<ConsultationRecordingResponse> {
    return this.history.getRecording(id, query) as Promise<ConsultationRecordingResponse>;
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/transcript')
  @ForbidServiceAccount()
  @ApiOperation({
    summary: 'Read a consultation`s transcript for playback',
    description:
      'Finalized segments, decrypted, in capture order, a page at a time. `offsetMs` places each one on the recording timeline, and `seqs` resolves a note`s `[S7 E1]` labels to their time. ' +
      'The text is encrypted at rest, so search runs in the client over the pages it has read. Audited with counts only.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({ status: 200, type: ConsultationTranscriptPageResponse })
  @ApiResponse({ status: 400, description: 'Invalid query or cursor.' })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation in this tenant.' })
  async getTranscript(@Param('id') id: string, @Query() query: AdminConsultationTranscriptQuery): Promise<ConsultationTranscriptPageResponse> {
    return this.history.getTranscript(id, query) as Promise<ConsultationTranscriptPageResponse>;
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/attachments')
  @ForbidServiceAccount()
  @ApiOperation({
    summary: 'List a consultation`s attachments',
    description:
      'Every file handed to the consultation, whatever its status: kind, encounter, status, failure reason, size and decrypted file name. No links; read one attachment for its link. Audited with counts only.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({ status: 200, type: AdminConsultationAttachmentResponse, isArray: true })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation in this tenant.' })
  async listAttachments(@Param('id') id: string): Promise<AdminConsultationAttachmentResponse[]> {
    return this.history.listAttachments(id) as Promise<AdminConsultationAttachmentResponse[]>;
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/attachments/:attachmentId')
  @ForbidServiceAccount()
  @ApiOperation({
    summary: 'Open one attachment',
    description:
      'The attachment with a presigned link when it is READY; anything else carries `url: null`. Opening it is audited, with its id and never its name.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'attachmentId', description: 'Attachment ID' })
  @ApiResponse({ status: 200, type: AdminConsultationAttachmentDetailResponse })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation, or no such attachment in it, in this tenant.' })
  async getAttachment(@Param('id') id: string, @Param('attachmentId') attachmentId: string): Promise<AdminConsultationAttachmentDetailResponse> {
    return this.history.getAttachment(id, attachmentId) as Promise<AdminConsultationAttachmentDetailResponse>;
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/encounters/:seq/recap')
  @ForbidServiceAccount()
  @ApiOperation({
    summary: 'Read the live recap of one encounter',
    description: 'Display-only: the recap the note composer was handed for that encounter, with each line`s citations. Audited.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'seq', description: 'Encounter sequence', type: Number })
  @ApiResponse({ status: 200, type: EncounterRecapResponse })
  @ApiResponse({ status: 400, description: 'Invalid encounter sequence.' })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation in this tenant, or no recap for that encounter.' })
  async getRecap(@Param('id') id: string, @Param('seq', ParseIntPipe) seq: number): Promise<EncounterRecapResponse> {
    assertVersion(seq, 'seq');
    return (await this.history.getRecap(id, seq, ADMIN)) as EncounterRecapResponse;
  }

  // AUTH-NOTE: see getActivity — the service gate is the real one.
  @Get(':id/notes/:noteId/provenance')
  @ForbidServiceAccount()
  @ApiOperation({
    summary: 'Read a note`s provenance',
    description:
      'The note`s citations and sensor scores, with each cited segment`s `recordingOffsetMs`. A note with no recorded provenance, a signed copy for one, answers `citationsMap: null` and no cited ' +
      'segments: it has no source. A note`s inline `[S7 E1]` labels resolve through `GET .../transcript?seqs=7`. Audited with counts only.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'noteId', description: 'NOTE context item ID' })
  @ApiResponse({ status: 200, type: AdminNoteProvenanceResponse })
  @ApiResponse({ status: 403, description: 'Not a super administrator or a tenant administrator of this tenant (`CONSULTATION_HISTORY_FORBIDDEN`).' })
  @ApiResponse({ status: 404, description: 'No such consultation, or no such note in it, in this tenant.' })
  async getNoteProvenance(@Param('id') id: string, @Param('noteId') noteId: string): Promise<AdminNoteProvenanceResponse> {
    return this.history.getNoteProvenance(id, noteId) as Promise<AdminNoteProvenanceResponse>;
  }
}
