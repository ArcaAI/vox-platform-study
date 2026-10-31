import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

/** `?reveal=true` — return the transcript unmasked. Every reveal is written to the audit log. */
export class GetTranscriptionJobDetailQuery {
  @ApiPropertyOptional({ type: Boolean, default: false, description: 'Return the transcript unmasked. Every reveal is written to the audit log.' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  reveal?: boolean;
}

/** TASK-1114 OD-10 — one recognised word, with the engine's confidence when it reported one. */
export class TranscriptionJobDetailWordResponse {
  @ApiProperty() word: string;
  @ApiProperty({ description: 'Seconds from the start of the audio' }) start: number;
  @ApiProperty({ description: 'Seconds from the start of the audio' }) end: number;
  @ApiPropertyOptional() confidence?: number;
}

/** TASK-1114 OD-10 — one transcript segment. `text` is null and `words` absent while masked. */
export class TranscriptionJobDetailSegmentResponse {
  @ApiProperty({ description: 'Seconds from the start of the audio' }) start: number;
  @ApiProperty({ description: 'Seconds from the start of the audio' }) end: number;
  @ApiPropertyOptional({ description: 'Diarization speaker label; absent when the segment has none' }) speakerId?: string;
  @ApiProperty({ type: String, nullable: true, description: 'The segment text; null while masked' }) text: string | null;
  @ApiPropertyOptional({ type: [TranscriptionJobDetailWordResponse], description: 'Omitted while masked' })
  words?: TranscriptionJobDetailWordResponse[];
}

export class TranscriptionJobDetailAudioResponse {
  @ApiPropertyOptional() durationSeconds?: number;
  @ApiPropertyOptional() sampleRate?: number;
  @ApiPropertyOptional({ description: 'The VAD stage was enabled in the job’s resolved spec' }) vadApplied?: boolean;
  @ApiPropertyOptional({ description: 'The denoise stage was enabled in the job’s resolved spec' }) denoiseApplied?: boolean;
  @ApiPropertyOptional({ description: 'The diarization stage was enabled in the job’s resolved spec' }) diarizationApplied?: boolean;
}

export class TranscriptionJobDetailLanguageResponse {
  @ApiProperty() code: string;
  @ApiPropertyOptional() probability?: number;
}

export class TranscriptionJobDetailServedByResponse {
  @ApiProperty() chainIndex: number;
  @ApiProperty({ enum: ['primary', 'fallback'] }) source: 'primary' | 'fallback';
  @ApiPropertyOptional({ type: String, nullable: true }) modelSlug?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) provider?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) engine?: string | null;
}

/**
 * TASK-1114 OD-10 / AC-14 — the admin-plane detail of ONE transcription job (frozen W1 shape).
 *
 * The transcript is PHI: by default `segments[].text` is null and `words` are omitted
 * (`masked: true`); `reveal=true` unmasks and is written to the audit log. `payload` says whether
 * the encrypted result metadata the segments come from is `present`, `expired` or `absent`.
 */
export class TranscriptionJobDetailResponse {
  @ApiProperty() jobId: string;
  @ApiProperty() status: string;
  @ApiPropertyOptional() agentSlug?: string;
  @ApiPropertyOptional() agentVersionId?: string;
  @ApiProperty() queuedAt: Date;
  @ApiProperty({ type: Date, nullable: true }) startedAt: Date | null;
  @ApiProperty({ type: Date, nullable: true }) completedAt: Date | null;
  @ApiPropertyOptional() queueWaitMs?: number;
  @ApiPropertyOptional() processingMs?: number;
  @ApiProperty({ type: TranscriptionJobDetailAudioResponse }) audio: TranscriptionJobDetailAudioResponse;
  @ApiPropertyOptional({ type: TranscriptionJobDetailLanguageResponse }) language?: TranscriptionJobDetailLanguageResponse;
  @ApiPropertyOptional() wordCount?: number;
  @ApiPropertyOptional() charCount?: number;
  @ApiPropertyOptional({ type: TranscriptionJobDetailServedByResponse }) servedBy?: TranscriptionJobDetailServedByResponse;
  @ApiProperty() retryCount: number;
  @ApiProperty() maxRetries: number;
  @ApiProperty({ type: [TranscriptionJobDetailSegmentResponse], nullable: true })
  segments: TranscriptionJobDetailSegmentResponse[] | null;
  @ApiProperty() masked: boolean;
  @ApiProperty({ enum: ['present', 'expired', 'absent'] }) payload: 'present' | 'expired' | 'absent';
}
