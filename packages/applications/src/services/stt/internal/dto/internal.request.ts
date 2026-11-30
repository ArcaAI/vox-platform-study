import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsObject,
  IsNumber,
  IsUUID,
  IsIn,
  Min,
  Max,
  IsArray,
  ValidateNested,
  IsInt,
  Matches,
  ArrayMaxSize,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JsonValue } from '@arcaai/domains';
// TASK-959 — the wire vocabulary IS the ledger vocabulary. Importing the two
// closed sets rather than retyping them is what stops a fourth device spelling
// from being accepted here and rejected at emission (where the row is already
// lost), and `usage-attributes.ts` imports nothing, so there is no cycle.
import { BYTE_SOURCES, COMPUTE_DEVICES, type ByteSource, type ComputeDevice } from '../../../usageLedger/usage-attributes';

/** Upper bound of one segment batch. The STT outbox sends at most 25; the bound only refuses a runaway body. */
export const INTERNAL_SEGMENT_BATCH_MAX = 100;

/**
 * one ordered transcript segment (a diarized turn / VAD segment) as
 * emitted by STT alongside a finalized transcript. `text` is used ONLY to
 * resolve the segment's character offsets into the transcript and is NOT
 * persisted (it is a slice of the already-encrypted transcript content); the
 * durable row keeps only the ordinal, timings, speaker label, and offsets.
 */
/**
 * TASK-1124 — one suspect span of a final, as `apps/stt` raises it. Positions are code points into
 * the segment's text. It carries no span text: this lands in a plaintext JSON column.
 */
export class CriticalTermFlagInput {
  @ApiProperty({ description: 'The rule that raised the flag', example: 'quantity_out_of_band' })
  @IsString()
  @IsNotEmpty()
  kind: string;

  @ApiProperty({ description: 'Why it was raised (a band id, for example). Never transcript text', example: 'weight_kg' })
  @IsString()
  reason: string;

  @ApiProperty({ description: 'Code-point offset of the span start in the segment text', minimum: 0 })
  @IsInt()
  @Min(0)
  start: number;

  @ApiProperty({ description: 'Code-point offset of the span end in the segment text', minimum: 0 })
  @IsInt()
  @Min(0)
  end: number;
}

export class TranscriptSegmentInput {
  @ApiPropertyOptional({ description: '0-based ordinal within the transcript (defaults to array position)' })
  @IsInt()
  @IsOptional()
  @Min(0)
  idx?: number;

  @ApiPropertyOptional({ description: 'Segment start time in milliseconds from the recording start' })
  @IsInt()
  @IsOptional()
  @Min(0)
  t0Ms?: number;

  @ApiPropertyOptional({ description: 'Segment end time in milliseconds from the recording start' })
  @IsInt()
  @IsOptional()
  @Min(0)
  t1Ms?: number;

  @ApiPropertyOptional({ description: 'Diarization / speaker label (e.g. "SPEAKER_00", "doctor")' })
  @IsString()
  @IsOptional()
  speaker?: string;

  @ApiPropertyOptional({ description: 'Segment text slice — used only to resolve offsets; NOT persisted' })
  @IsString()
  @IsOptional()
  text?: string;

  @ApiPropertyOptional({ description: 'Explicit character offset start into the transcript (wins over text-search)' })
  @IsInt()
  @IsOptional()
  @Min(0)
  charStart?: number;

  @ApiPropertyOptional({ description: 'Explicit character offset end into the transcript' })
  @IsInt()
  @IsOptional()
  @Min(0)
  charEnd?: number;

  @ApiPropertyOptional({
    description: 'Spans of this segment that look wrong. They describe the text and never change it',
    type: [CriticalTermFlagInput],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CriticalTermFlagInput)
  @IsOptional()
  criticalTermFlags?: CriticalTermFlagInput[];
}

/**
 * Request from STT-v2 service to create a transcript context item
 */
export class CreateTranscriptRequest {
  // Streaming sessions have NO TranscriptionJob, so `jobId`
  // is optional. When absent the caller MUST supply `consultationId` (+
  // `tenantId`) and the transcript is keyed directly to the consultation.
  @ApiPropertyOptional({
    description: 'Transcription job ID (batch path). Omit for streaming sessions, which have no job.',
    example: '01234567-89ab-cdef-0123-456789abcdef',
  })
  @IsString()
  @IsOptional()
  @IsUUID(7)
  jobId?: string;

  @ApiProperty({
    description: 'Transcription text',
  })
  @IsString()
  @IsNotEmpty()
  transcriptText: string;

  @ApiPropertyOptional({
    description: 'Transcription metadata (word timestamps, confidence, etc.)',
  })
  @IsObject()
  @IsOptional()
  metadata?: JsonValue;

  // segment-level structure of the transcript. STT sends ordered
  // segments (diarized turns / VAD segments) with timings + text; the ingest
  // persists them as TranscriptSegment rows (offsets resolved from the text).
  // Falls back to `metadata.segments` (D8: stop dropping metadata) when this
  // typed field is absent, so an STT payload that embeds segments in metadata
  // is still captured.
  @ApiPropertyOptional({
    description: 'Ordered transcript segments (diarized turns) with timings; persisted as TranscriptSegment rows.',
    type: [TranscriptSegmentInput],
  })
  @IsArray()
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => TranscriptSegmentInput)
  segments?: TranscriptSegmentInput[];

  @ApiPropertyOptional({
    description: 'Consultation ID to add the transcript to. Required when jobId is absent.',
  })
  @IsString()
  @IsOptional()
  @IsUUID(7)
  consultationId?: string;

  @ApiPropertyOptional({
    description: 'Owning tenant ID. Required when jobId is absent (no job to derive it from).',
  })
  @IsString()
  @IsOptional()
  tenantId?: string;

  @ApiPropertyOptional({
    description: 'Source of the transcription: streaming (WebSocket) or batch (file upload)',
    enum: ['streaming', 'batch'],
    default: 'batch',
  })
  @IsString()
  @IsOptional()
  @IsIn(['streaming', 'batch'])
  transcriptionSource?: 'streaming' | 'batch';
}

/**
 * Request from STT-v2 service to update job progress
 */
export class InternalUpdateProgressRequest {
  @ApiProperty({
    description: 'Job progress (0-100)',
    example: 50,
    minimum: 0,
    maximum: 100,
  })
  @IsNumber()
  @Min(0)
  @Max(100)
  progress: number;
}

/**
 * Request from STT-v2 service to mark job as started
 */
export class InternalStartJobRequest {
  @ApiProperty({
    description: 'Worker ID processing this job',
    example: 'worker-001',
  })
  @IsString()
  @IsNotEmpty()
  workerId: string;
}

/**
 * Request from STT-v2 service to complete a job
 */
export class InternalCompleteJobRequest {
  // BUG-090 — `""` is a real outcome (the engine heard no speech) and completes the job; the read
  // side answers it as `noSpeech: true`. Refusing it used to fail the job with an opaque 400.
  @ApiProperty({
    description: 'Transcription result text. An empty string means the engine detected no speech; the job completes and reads back `noSpeech: true`.',
  })
  @IsString()
  resultText: string;

  @ApiPropertyOptional({
    description: 'Result metadata (word timestamps, confidence scores, etc.)',
  })
  @IsObject()
  @IsOptional()
  resultMetadata?: JsonValue;

  // Typed top-level fields lifted out of `resultMetadata`.
  // The blob above is encrypted into ciphertext columns on the completing
  // persist (`SttInternalService.completeJob`), so anything trapped only
  // inside it is unqueryable afterwards — including the two fields the usage
  // ledger's `transcribe.batch` emission needs. These typed fields carry the
  // SAME values `resultMetadata` still also carries (`result.to_dict()` is
  // unchanged for compatibility); this is a second, typed channel, not a move.
  @ApiPropertyOptional({
    description: 'Decoded audio duration in seconds (typed; also present inside resultMetadata). Feeds the AUDIO_SECOND usage row.',
    example: 42.5,
  })
  @IsNumber()
  @IsOptional()
  @Min(0)
  durationSeconds?: number;

  @ApiPropertyOptional({
    description: 'Wall-clock transcription processing time in seconds (typed; also present inside resultMetadata).',
    example: 12.8,
  })
  @IsNumber()
  @IsOptional()
  @Min(0)
  processingTimeSeconds?: number;

  @ApiPropertyOptional({
    description:
      'ASR engine/provider id that produced this result, in usage-ledger vocabulary (e.g. "whisper_cpp", "faster_whisper", "azure-speech"). Required to emit the AUDIO_SECOND usage row — absent skips emission rather than guessing.',
    example: 'whisper_cpp',
  })
  @IsString()
  @IsOptional()
  @Matches(/^[a-z0-9][a-z0-9._-]{0,63}$/, { message: 'engine must be a lowercase provider id (see usage ledger vocabulary.ts)' })
  engine?: string;

  @ApiPropertyOptional({
    description: 'Economic deployment kind of the engine that produced this result.',
    enum: ['SELF_HOSTED', 'CLOUD', 'BYOK'],
  })
  @IsString()
  @IsOptional()
  @IsIn(['SELF_HOSTED', 'CLOUD', 'BYOK'])
  deployment?: 'SELF_HOSTED' | 'CLOUD' | 'BYOK';

  @ApiPropertyOptional({
    description:
      'TASK-958 D-7 — the `AiProviderConnection` whose credential this transcription actually spent. `engine` names the VENDOR and a tenant may hold ' +
      'several accounts of one, so this is the only field that separates their spend on a cost surface. Absent for a platform/self-hosted engine, ' +
      'and from a worker that predates the field. DECLARED because the global pipe runs `forbidNonWhitelisted`: an undeclared field 400s the callback.',
    example: '0199a861-0000-7000-8000-000000000042',
  })
  @IsString()
  @IsOptional()
  connectionId?: string;

  // TASK-959 §3.2/§4.2 — compute and network, four TYPED top-level siblings.
  // Same reason as the two above: `resultMetadata` is ciphertext after the
  // completing persist, so a number that only lives there can never be metered.
  // The worker OMITS each when it has no value (never `null`), so an older
  // worker's body is unchanged and this whole block stays optional.
  @ApiPropertyOptional({
    description:
      'Which device the transcription occupied. DECIDES THE UNIT: cuda/mps make `processingTimeSeconds` a GPU_SECOND row, cpu a CPU_SECOND row, ' +
      'and the two are priced an order of magnitude apart. Reported by the worker from `LoadedModel.device`; a cloud engine reports `cpu` (what it ' +
      'occupied HERE is this service waiting on the vendor). Absent from a worker that predates the field — which emits no compute row rather than ' +
      'guessing a device.',
    enum: COMPUTE_DEVICES,
    example: 'cuda',
  })
  @IsString()
  @IsOptional()
  @IsIn([...COMPUTE_DEVICES])
  device?: ComputeDevice;

  @ApiPropertyOptional({
    description:
      'Bytes sent to the third-party ASR vendor for this job (EGRESS_BYTE). Absent — never 0 — when no third-party call was made: "no such call" and ' +
      '"a call that moved no bytes" are different facts, and 0 IS sent when it is the real measurement.',
    example: 4096,
  })
  @IsInt()
  @IsOptional()
  @Min(0)
  requestBytes?: number;

  @ApiPropertyOptional({
    description: 'Bytes received from the third-party ASR vendor for this job (INGRESS_BYTE). Same absent-vs-zero rule as `requestBytes`.',
    example: 512,
  })
  @IsInt()
  @IsOptional()
  @Min(0)
  responseBytes?: number;

  @ApiPropertyOptional({
    description:
      'How honest the byte counts are: `wire` = counted at the HTTP transport (what the vendor saw, framing included), `app` = an application-level ' +
      'proxy because the vendor SDK owns its own websocket (Azure Speech). Recorded on the row so a later exact figure cannot silently change the ' +
      'meaning of the rows already written — the difference is a compression ratio, not a rounding error.',
    enum: BYTE_SOURCES,
    example: 'wire',
  })
  @IsString()
  @IsOptional()
  @IsIn([...BYTE_SOURCES])
  byteSource?: ByteSource;

  // TASK-1188 P3-OD-2 — a REMOTE engine's own measured decode time (the vLLM ASR pool's
  // `x_hope.decode_ms`) and its device. Sent only when measured; `processingTimeSeconds` on `device`
  // stays this service's own occupancy. Declared because `forbidNonWhitelisted` would 400 the callback.
  @ApiPropertyOptional({
    description:
      "TASK-1188 — the remote engine's own MEASURED busy time for this job in milliseconds (vLLM `x_hope.decode_ms`, summed over windows). " +
      'Becomes a GPU_SECOND (cuda/mps) or CPU_SECOND row on `engineDevice`, beside the row `processingTimeSeconds` makes on `device`. ' +
      'Absent when the engine measured none.',
    example: 1840,
  })
  @IsNumber()
  @IsOptional()
  @Min(0)
  engineMs?: number;

  @ApiPropertyOptional({
    description: 'TASK-1188 — the device `engineMs` was spent on. Absent alongside `engineMs`.',
    enum: COMPUTE_DEVICES,
    example: 'cuda',
  })
  @IsString()
  @IsOptional()
  @IsIn([...COMPUTE_DEVICES])
  engineDevice?: ComputeDevice;

  @ApiPropertyOptional({
    description:
      'TASK-1004 — the language RECEIPT for this job: the mode requested and who declared it, and what the serving engine applied (`requested_mode`, `source`, `applied_mode`, `engine`, `provider`, `params`, `degraded`, `reason` — inner keys snake_case, as `apps/stt` builds it). Persisted camelCase and answered as `languageResolution` on every job read. Absent from a worker that predates it; a malformed one is dropped, never fails the completion.',
    type: 'object',
    additionalProperties: true,
  })
  @IsObject()
  @IsOptional()
  languageResolution?: Record<string, unknown>;
}

/**
 * Request from STT-v2 service to fail a job
 */
export class InternalFailJobRequest {
  @ApiProperty({
    description: 'Error message',
    example: 'Audio file is corrupted',
  })
  @IsString()
  @IsNotEmpty()
  errorMessage: string;

  @ApiPropertyOptional({
    description:
      'Error code (free-form). TASK-1004: `LANGUAGE_MODE_UNSUPPORTED` = no engine in the job’s chain can serve its spoken-language mode (not retried).',
    example: 'AUDIO_CORRUPT',
  })
  @IsString()
  @IsOptional()
  errorCode?: string;
}

/**
 * Request from STT-v2 service to create an audio recording record
 * Called after STT-v2 stores audio blob to MinIO
 */
export class CreateAudioRecordRequest {
  // The writer serves two callers:
  //  • batch/local: `contextItemId` + the storage quartet (creates the Media here)
  //  • streaming dual-capture: `consultationId` (+ `tenantId`) + a pre-registered
  //    `mediaId` (raw/processed Media already created via /internal/stt/media)
  // Hence the previously-required fields are optional; the service enforces
  // "contextItemId OR consultationId" and "mediaId OR storage quartet".
  @ApiPropertyOptional({
    description: 'Context item ID to associate the audio with. Provide this OR consultationId.',
    example: '01234567-89ab-cdef-0123-456789abcdef',
  })
  @IsString()
  @IsOptional()
  @IsUUID()
  contextItemId?: string;

  @ApiPropertyOptional({
    description:
      'Consultation ID to attach the recording to (streaming path). Resolves/creates the AUDIO_RECORDING container. Provide this OR contextItemId.',
    example: '01234567-89ab-cdef-0123-456789abcdef',
  })
  @IsString()
  @IsOptional()
  @IsUUID()
  consultationId?: string;

  @ApiPropertyOptional({
    description: 'Owning tenant ID (required when attaching by consultationId).',
  })
  @IsString()
  @IsOptional()
  tenantId?: string;

  @ApiPropertyOptional({
    description: 'Pre-registered primary Media id (streaming dual-capture). Provide this OR the storage quartet.',
    example: '01234567-89ab-cdef-0123-456789abcdef',
  })
  @IsString()
  @IsOptional()
  @IsUUID()
  mediaId?: string;

  @ApiPropertyOptional({
    description: 'MinIO storage path/URI where audio is stored (required when mediaId is absent)',
    example: 'hope-audio/tenant-123/2026/02/consultations/consult-456/audio-789.wav',
  })
  @IsString()
  @IsOptional()
  storagePath?: string;

  @ApiPropertyOptional({
    description: 'Original filename (required when mediaId is absent)',
    example: 'recording.wav',
  })
  @IsString()
  @IsOptional()
  filename?: string;

  @ApiPropertyOptional({
    description: 'File size in bytes (required when mediaId is absent)',
    example: 1048576,
  })
  @IsNumber()
  @IsOptional()
  @Min(1)
  fileSizeBytes?: number;

  @ApiPropertyOptional({
    description: 'MIME type of the audio file (required when mediaId is absent)',
    example: 'audio/wav',
  })
  @IsString()
  @IsOptional()
  mimeType?: string;

  @ApiPropertyOptional({
    description: 'Audio duration in milliseconds',
    example: 60000,
  })
  @IsNumber()
  @IsOptional()
  @Min(0)
  durationMs?: number;

  @ApiPropertyOptional({
    description: 'Sample rate in Hz',
    example: 16000,
  })
  @IsNumber()
  @IsOptional()
  sampleRate?: number;

  @ApiPropertyOptional({
    description: 'Number of audio channels',
    example: 1,
  })
  @IsNumber()
  @IsOptional()
  channels?: number;

  @ApiPropertyOptional({
    description: 'Audio bitrate in kbps',
    example: 128,
  })
  @IsNumber()
  @IsOptional()
  bitrate?: number;

  @ApiPropertyOptional({
    description: 'File hash (SHA256) for verification',
    example: 'a1b2c3d4e5f6...',
  })
  @IsString()
  @IsOptional()
  hash?: string;

  @ApiPropertyOptional({
    description: 'Detected or specified language',
    example: 'en-US',
  })
  @IsString()
  @IsOptional()
  language?: string;

  @ApiPropertyOptional({
    description: 'Sequence number for multi-part recordings',
    example: 1,
    default: 1,
  })
  @IsNumber()
  @IsOptional()
  @Min(1)
  sequenceNumber?: number;

  @ApiPropertyOptional({
    description: 'When the audio was recorded',
    example: '2026-02-02T10:30:00Z',
  })
  @IsOptional()
  recordedAt?: Date;

  @ApiPropertyOptional({
    description: 'Associated transcription job ID',
    example: '01234567-89ab-cdef-0123-456789abcdef',
  })
  @IsString()
  @IsOptional()
  @IsUUID()
  jobId?: string;

  @ApiPropertyOptional({
    description: 'Media ID for the raw (unprocessed) capture (dual-capture path)',
    example: '01234567-89ab-cdef-0123-456789abcdef',
  })
  @IsString()
  @IsOptional()
  @IsUUID()
  rawMediaId?: string;

  @ApiPropertyOptional({
    description: 'Media ID for the processed (noise-filtered) capture (dual-capture path)',
    example: '01234567-89ab-cdef-0123-456789abcdef',
  })
  @IsString()
  @IsOptional()
  @IsUUID()
  processedMediaId?: string;

  @ApiPropertyOptional({
    description: 'STT streaming session that captured this audio (recording manifest part)',
  })
  @IsString()
  @IsOptional()
  sttSessionId?: string;

  @ApiPropertyOptional({
    description: 'Stored audio codec (e.g. "opus", "pcm_s16le")',
    example: 'opus',
  })
  @IsString()
  @IsOptional()
  codec?: string;
}

/**
 * Response for created audio record
 */
export class AudioRecordResponse {
  @ApiProperty({ description: 'Audio recording ID' })
  audioRecordingId: string;

  @ApiProperty({ description: 'Media ID' })
  mediaId: string;
}

/**
 * Request from STT-v2 to register a stored object as a `Media`
 * row. The streaming dual-capture path uploads raw/processed WAVs to object
 * storage, then calls this to obtain each `Media` id (`rawMediaId` /
 * `processedMediaId`) before creating the `AudioRecording`.
 */
export class InternalCreateMediaRequest {
  @ApiProperty({ description: 'Owning tenant ID' })
  @IsString()
  @IsNotEmpty()
  tenantId: string;

  @ApiProperty({ description: 'Media display name / filename', example: 'session-1-raw.wav' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ description: 'Storage URI/key where the object is stored' })
  @IsString()
  @IsNotEmpty()
  uri: string;

  @ApiProperty({ description: 'File extension', example: 'wav' })
  @IsString()
  @IsNotEmpty()
  extension: string;

  @ApiProperty({ description: 'MIME type', example: 'audio/wav' })
  @IsString()
  @IsNotEmpty()
  mimeType: string;

  @ApiProperty({ description: 'File size in bytes', example: 2048 })
  @IsNumber()
  @Min(0)
  size: number;

  @ApiPropertyOptional({ description: 'Content hash (SHA256); empty when unknown', default: '' })
  @IsString()
  @IsOptional()
  hash?: string;

  @ApiPropertyOptional({ description: 'User id that created the capture' })
  @IsString()
  @IsOptional()
  createdBy?: string;
}

/**
 * Response for a created Media row. `id` matches what the STT-v2 client reads
 * back as `rawMediaId`/`processedMediaId`.
 */
export class InternalCreateMediaResponse {
  @ApiProperty({ description: 'Created Media ID' })
  id: string;
}

/**
 * One FINAL utterance as posted by the STT segment outbox. Times are milliseconds relative to
 * the STT session; the gateway places them on the consultation timeline.
 */
export class InternalIngestSegment {
  @ApiProperty({ description: 'Utterance ordinal within the STT session (idempotency key with sttSessionId)', minimum: 0 })
  @IsInt()
  @Min(0)
  utteranceIndex: number;

  @ApiProperty({ description: 'Final utterance text' })
  @IsString()
  @IsNotEmpty()
  text: string;

  @ApiPropertyOptional({ description: 'Diarization / speaker label' })
  @IsString()
  @IsOptional()
  speaker?: string;

  @ApiProperty({ description: 'Start, ms from the STT session start', minimum: 0 })
  @IsInt()
  @Min(0)
  startMs: number;

  @ApiProperty({ description: 'End, ms from the STT session start', minimum: 0 })
  @IsInt()
  @Min(0)
  endMs: number;

  @ApiProperty({ description: 'ISO-8601 wall-clock time the final was produced' })
  @IsString()
  @IsNotEmpty()
  capturedAt: string;

  @ApiPropertyOptional({ description: 'Detected language code' })
  @IsString()
  @IsOptional()
  language?: string;

  /**
   * TASK-1100 (AC-9) — the utterance's raw level, measured by `apps/stt` before normalization.
   * The transcript record keeps the louder copy of a cross-microphone duplicate (AC-8).
   */
  @ApiPropertyOptional({
    description: 'Raw utterance RMS level before normalization, in dBFS (0.1 resolution; silence is clamped to -120)',
    minimum: -120,
    maximum: 0,
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-120)
  @Max(0)
  @IsOptional()
  levelDbfs?: number;

  @ApiPropertyOptional({
    description: 'Spans of this segment that look wrong. They describe the text and never change it',
    type: [CriticalTermFlagInput],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CriticalTermFlagInput)
  @IsOptional()
  criticalTermFlags?: CriticalTermFlagInput[];
}

/**
 * Body of `POST internal/stt/segments`. An empty `segments` array is a heartbeat: it only
 * records activity on the consultation.
 */
export class InternalIngestSegmentsRequest {
  @ApiProperty({ description: 'Owning tenant ID' })
  @IsString()
  @IsNotEmpty()
  tenantId: string;

  @ApiProperty({ description: 'Consultation the session is bound to' })
  @IsString()
  @IsUUID(7)
  consultationId: string;

  @ApiProperty({ description: 'STT streaming session ID' })
  @IsString()
  @IsNotEmpty()
  sttSessionId: string;

  @ApiProperty({ description: "The STT session's audio clock (ms) when the batch was sent", minimum: 0 })
  @IsInt()
  @Min(0)
  audioOffsetMs: number;

  @ApiProperty({ description: 'Final utterances (the STT outbox sends at most 25 per batch)', type: [InternalIngestSegment] })
  @IsArray()
  @ArrayMaxSize(INTERNAL_SEGMENT_BATCH_MAX)
  @ValidateNested({ each: true })
  @Type(() => InternalIngestSegment)
  segments: InternalIngestSegment[];
}

/** Response of `POST internal/stt/segments`. */
export class InternalIngestSegmentsResponse {
  @ApiProperty({ description: 'Segments written by this call' })
  accepted: number;

  @ApiProperty({ description: 'Segments already stored (redelivery) or repeated within the batch' })
  duplicates: number;

  @ApiProperty({ description: 'Highest segment sequence number allocated on the consultation' })
  lastSegmentSeq: number;
}
