import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ATTACHMENT_KINDS,
  ATTACHMENT_STATUSES,
  type AdminCitedSegment,
  type AdminConsultationAttachment,
  type AdminConsultationAttachmentDetail,
  type AdminNoteProvenance,
  type AttachmentKind,
  type AttachmentStatus,
  type ConsultationTranscriptPage,
  type ConsultationTranscriptSegment,
} from '@arcaai/types';

export class ConsultationTranscriptSegmentResponse implements ConsultationTranscriptSegment {
  @ApiProperty({ description: 'The TRANSCRIPT_SEGMENT context item.' }) id!: string;
  @ApiProperty({ description: 'Consultation-wide segment number: the `7` of a note`s `[S7 E1]` label.' }) idx!: number;
  @ApiProperty({ type: Number, nullable: true }) encounterSeq!: number | null;
  @ApiProperty({ description: 'Where the segment plays on the recording timeline (ms); seek to the part containing it.' }) offsetMs!: number;
  @ApiProperty() durationMs!: number;
  @ApiProperty({ type: String, nullable: true }) speaker!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Decrypted text; null when it could not be read.' }) text!: string | null;
  @ApiPropertyOptional({ description: 'True for the suppressed copy of a line another microphone also heard (capture groups).' })
  crossMicDuplicate?: boolean;
}

export class ConsultationTranscriptPageResponse implements ConsultationTranscriptPage {
  @ApiProperty() consultationId!: string;
  @ApiProperty({ type: [ConsultationTranscriptSegmentResponse] }) items!: ConsultationTranscriptSegmentResponse[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

export class AdminConsultationAttachmentResponse implements AdminConsultationAttachment {
  @ApiProperty() attachmentId!: string;
  @ApiProperty({ enum: ATTACHMENT_KINDS }) kind!: AttachmentKind;
  @ApiProperty({ enum: ['attachment', 'feedback'] }) purpose!: 'attachment' | 'feedback';
  @ApiProperty({ enum: ATTACHMENT_STATUSES }) status!: AttachmentStatus;
  @ApiProperty({ type: String, nullable: true, description: 'Why a FAILED attachment failed.' }) failureCode!: string | null;
  @ApiProperty() mime!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty({ type: Number, nullable: true }) encounterSeq!: number | null;
  @ApiProperty({ type: String, nullable: true, description: 'The client`s file name, decrypted; null when none was given or it could not be read.' })
  fileName!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The context item the file became; the Timeline lists that item.' })
  contextItemId!: string | null;
  @ApiProperty({ type: String, nullable: true }) createdBy!: string | null;
  @ApiProperty({ type: String, nullable: true }) createdByName!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ type: String, nullable: true }) completedAt!: string | null;
}

export class AdminConsultationAttachmentDetailResponse extends AdminConsultationAttachmentResponse implements AdminConsultationAttachmentDetail {
  @ApiProperty({ type: String, nullable: true, description: 'Presigned download link. Only a READY file has one.' }) url!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'When `url` stops working (ISO-8601).' }) expiresAt!: string | null;
}

export class AdminCitedSegmentResponse implements AdminCitedSegment {
  @ApiProperty({ description: 'The cited segment id, as `citationsMap` names it.' }) id!: string;
  @ApiProperty({ description: '0-based ordinal within its transcript.' }) idx!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Session-relative start (ms). Seek with `recordingOffsetMs`.' }) t0Ms!: number | null;
  @ApiProperty({ type: Number, nullable: true }) t1Ms!: number | null;
  @ApiProperty({ type: String, nullable: true }) speaker!: string | null;
  @ApiProperty({ type: Number, nullable: true }) charStart!: number | null;
  @ApiProperty({ type: Number, nullable: true }) charEnd!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Where the segment plays on the recording timeline; null when its session has no stored audio.',
  })
  recordingOffsetMs!: number | null;
}

export class AdminNoteProvenanceResponse implements AdminNoteProvenance {
  @ApiProperty() contextItemId!: string;
  @ApiProperty({ type: String, nullable: true }) modelName!: string | null;
  @ApiProperty({ type: Boolean, nullable: true }) redactionApplied!: boolean | null;
  @ApiProperty({ type: Number, nullable: true }) entityFaithfulnessScore!: number | null;
  @ApiProperty({ type: Number, nullable: true }) coverageScore!: number | null;
  @ApiProperty({ type: Number, nullable: true }) ragTriadScore!: number | null;
  @ApiProperty({ type: Object, nullable: true }) sensorScores!: Record<string, unknown> | null;
  @ApiProperty({
    type: Object,
    nullable: true,
    description: 'Per-claim citations (`claims[]`, `segmentCitedIds`). Null when the note has no recorded provenance, which means it has no source.',
  })
  citationsMap!: unknown;
  @ApiProperty({ type: String, nullable: true }) generatedAt!: string | null;
  @ApiProperty({ type: [AdminCitedSegmentResponse] }) citedSegments!: AdminCitedSegmentResponse[];
}
