/**
 * SttInternalService Unit Tests
 *
 * Tests for the SttInternalService that handles internal STT-v2 service communication.
 *
 * TESTING APPROACH:
 * - Uses behavioral mock entities that simulate real entity behavior
 * - Only mocks external boundaries: repositories (I/O) and event emitter (side effects)
 * - Verifies actual state changes through behavioral mocks
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { InvalidStateTransitionException } from '@arcaai/exceptions';
import { SttInternalService } from '../sttInternal.service';

// Enum constants
const TranscriptionJobStatus = {
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  DEAD: 'DEAD',
} as const;

const TranscriptionJobType = {
  BATCH: 'BATCH',
  STREAMING: 'STREAMING',
} as const;

const SysEventType = {
  ResourceCreated: 'SysEvent.ResourceCreated',
  ResourceUpdated: 'SysEvent.ResourceUpdated',
  ResourceViewed: 'SysEvent.ResourceViewed',
  ResourceDeleted: 'SysEvent.ResourceDeleted',
} as const;

// ============================================
// Behavioral Mock Entity Factory
// ============================================

/**
 * Creates a BEHAVIORAL mock TranscriptionJobEntity
 */
function createBehavioralJobEntity(
  overrides: {
    id?: string;
    tenantId?: string;
    jobType?: string;
    consultationId?: string | null;
    contextItemId?: string | null;
    mediaId?: string | null;
    pipelineId?: string;
    status?: string;
    progress?: number;
    workerId?: string | null;
    createdBy?: string | null;
    version?: number;
    /** TASK-861 — set by the AGENT transcriptions route only; absent on the consultation lane. */
    agentVersionId?: string | null;
    /** TASK-992 — crash-reclaim bookkeeping, separate from the retry budget. */
    reclaimCount?: number;
    retryCount?: number;
    maxRetries?: number;
  } = {},
) {
  // Internal mutable state
  let _status = overrides.status ?? TranscriptionJobStatus.QUEUED;
  let _progress = overrides.progress ?? 0;
  let _workerId = overrides.workerId ?? null;
  let _reclaimCount = overrides.reclaimCount ?? 0;
  let _retryCount = overrides.retryCount ?? 0;
  const _maxRetries = overrides.maxRetries ?? 3;
  let _startedAt: Date | null = null;
  let _completedAt: Date | null = null;
  let _resultText: string | null = null;
  let _resultMetadata: any = null;
  let _errorMessage: string | null = null;
  let _errorCode: string | null = null;
  let _contextItemId = 'contextItemId' in overrides ? overrides.contextItemId : null;
  let _mediaId = 'mediaId' in overrides ? overrides.mediaId : 'media-1';
  const _changes: Record<string, any> = {};

  const entity = {
    id: overrides.id ?? 'job-id-1',
    tenantId: overrides.tenantId ?? 'tenant-1',
    jobType: overrides.jobType ?? TranscriptionJobType.BATCH,
    consultationId: 'consultationId' in overrides ? overrides.consultationId : 'consultation-1',
    pipelineId: overrides.pipelineId ?? 'pipeline-1',
    agentVersionId: 'agentVersionId' in overrides ? overrides.agentVersionId : null,
    createdBy: overrides.createdBy ?? 'user-123',
    version: overrides.version ?? 1,

    // Getters for mutable state
    get status() {
      return _status;
    },
    get progress() {
      return _progress;
    },
    get workerId() {
      return _workerId;
    },
    get reclaimCount() {
      return _reclaimCount;
    },
    get retryCount() {
      return _retryCount;
    },
    get maxRetries() {
      return _maxRetries;
    },
    get startedAt() {
      return _startedAt;
    },
    get completedAt() {
      return _completedAt;
    },
    get resultText() {
      return _resultText;
    },
    get resultMetadata() {
      return _resultMetadata;
    },
    get errorMessage() {
      return _errorMessage;
    },
    get errorCode() {
      return _errorCode;
    },
    get contextItemId() {
      return _contextItemId;
    },
    get mediaId() {
      return _mediaId;
    },
    set mediaId(value: string) {
      _mediaId = value;
      _changes.mediaId = value;
    },
    get changes() {
      return _changes;
    },
    get hasChanges() {
      return Object.keys(_changes).length > 0;
    },

    // Status helpers
    get isQueued() {
      return _status === TranscriptionJobStatus.QUEUED;
    },
    get isProcessing() {
      return _status === TranscriptionJobStatus.PROCESSING;
    },
    get isCompleted() {
      return _status === TranscriptionJobStatus.COMPLETED;
    },
    get isFailed() {
      return _status === TranscriptionJobStatus.FAILED;
    },
    get isCancelled() {
      return _status === TranscriptionJobStatus.CANCELLED;
    },
    get isDead() {
      return _status === TranscriptionJobStatus.DEAD;
    },
    get isTerminal() {
      return (
        _status === TranscriptionJobStatus.COMPLETED ||
        _status === TranscriptionJobStatus.FAILED ||
        _status === TranscriptionJobStatus.CANCELLED ||
        _status === TranscriptionJobStatus.DEAD
      );
    },

    // TASK-992 — the double must refuse the way the ENTITY refuses, or the
    // service tests would pass against an error shape production never
    // produces. Mirrors `TranscriptionJobEntity.refuseTransition`.
    refuse(attempted: string, verb: string): never {
      throw new InvalidStateTransitionException(`Cannot ${verb} job in ${_status} status`, {
        entity: 'TranscriptionJob',
        entityId: entity.id,
        currentStatus: _status,
        attempted,
        terminal: entity.isCompleted || entity.isCancelled || entity.isDead,
      });
    },

    // BEHAVIORAL methods
    startProcessing(workerId: string) {
      if (_status !== TranscriptionJobStatus.QUEUED) {
        entity.refuse('startProcessing', 'start');
      }
      _status = TranscriptionJobStatus.PROCESSING;
      _workerId = workerId;
      _startedAt = new Date();
      _progress = 0;
      _changes.status = _status;
      _changes.workerId = _workerId;
    },

    // TASK-992 — mirrors TranscriptionJobEntity.reclaimProcessing. The entity's
    // own suite is the authority on these rules; this double exists so the
    // SERVICE tests can assert WHICH transition the service chooses.
    reclaimProcessing(workerId: string, maxReclaims: number) {
      if (_status !== TranscriptionJobStatus.PROCESSING) {
        entity.refuse('reclaimProcessing', 'reclaim');
      }
      if (_workerId === workerId) {
        entity.refuse('reclaimProcessing', 'reclaim');
      }
      if (_reclaimCount >= maxReclaims) {
        entity.refuse('reclaimProcessing', 'reclaim');
      }
      _reclaimCount += 1;
      _workerId = workerId;
      _startedAt = new Date();
      _progress = 0;
      _changes.reclaimCount = _reclaimCount;
      _changes.workerId = _workerId;
      _changes.progress = _progress;
    },

    // TASK-992 — mirrors TranscriptionJobEntity.reattemptAfterFailure.
    reattemptAfterFailure(workerId: string) {
      if (_status !== TranscriptionJobStatus.FAILED) {
        entity.refuse('reattemptAfterFailure', 'restart');
      }
      if (_retryCount >= _maxRetries) {
        entity.refuse('reattemptAfterFailure', 'restart');
      }
      _retryCount += 1;
      _status = TranscriptionJobStatus.PROCESSING;
      _workerId = workerId;
      _startedAt = new Date();
      _progress = 0;
      _completedAt = null;
      _errorMessage = null;
      _errorCode = null;
      _changes.status = _status;
      _changes.retryCount = _retryCount;
      _changes.workerId = _workerId;
    },

    markAsDead() {
      _status = TranscriptionJobStatus.DEAD;
      _completedAt = new Date();
      _changes.status = _status;
    },

    updateProgress(progress: number) {
      if (progress < 0 || progress > 100) {
        throw new Error('Progress must be between 0 and 100');
      }
      _progress = progress;
      _changes.progress = progress;
    },

    complete(resultText: string, metadata?: any) {
      if (_status !== TranscriptionJobStatus.PROCESSING) {
        entity.refuse('complete', 'complete');
      }
      _status = TranscriptionJobStatus.COMPLETED;
      _completedAt = new Date();
      _progress = 100;
      _resultText = resultText;
      _resultMetadata = metadata ?? null;
      _changes.status = _status;
      _changes.resultText = _resultText;
    },

    fail(errorMessage: string, errorCode?: string) {
      if (entity.isTerminal) {
        entity.refuse('fail', 'fail');
      }
      _status = TranscriptionJobStatus.FAILED;
      _completedAt = new Date();
      _errorMessage = errorMessage;
      _errorCode = errorCode ?? null;
      _changes.status = _status;
      _changes.errorMessage = _errorMessage;
    },

    setContextItem(contextItemId: string) {
      _contextItemId = contextItemId;
      _changes.contextItemId = contextItemId;
    },

    setMediaId(mediaId: string) {
      _mediaId = mediaId;
      _changes.mediaId = mediaId;
    },

    toObject() {
      return {
        id: entity.id,
        tenantId: entity.tenantId,
        status: _status,
        progress: _progress,
      };
    },
  };

  return entity;
}

/**
 * Creates a mock ContextItemEntity
 */
function createMockContextItemEntity(
  overrides: {
    id?: string;
    tenantId?: string;
    consultationId?: string;
    metaData?: Record<string, unknown> | null;
    createdBy?: string | null;
  } = {},
) {
  return {
    id: overrides.id ?? 'context-item-1',
    tenantId: overrides.tenantId ?? 'tenant-1',
    consultationId: overrides.consultationId ?? 'consultation-1',
    metaData: overrides.metaData ?? null,
    createdBy: overrides.createdBy ?? null,
    toObject: vi.fn().mockReturnValue({ id: overrides.id ?? 'context-item-1' }),
  };
}

/**
 * Creates a mock MediaEntity
 */
function createMockMediaEntity(overrides: { id?: string } = {}) {
  return {
    id: overrides.id ?? 'media-1',
    toObject: vi.fn().mockReturnValue({ id: overrides.id ?? 'media-1' }),
  };
}

/**
 * Creates a mock AudioRecordingEntity
 */
function createMockAudioRecordingEntity(overrides: { id?: string } = {}) {
  return {
    id: overrides.id ?? 'audio-recording-1',
    toObject: vi.fn().mockReturnValue({ id: overrides.id ?? 'audio-recording-1' }),
  };
}

// ============================================
// Mock External Boundaries
// ============================================

const mockClsService = {
  get: vi.fn(),
  set: vi.fn(),
};

const mockEventEmitter = {
  emit: vi.fn(),
};

const mockJobRepository = {
  findById: vi.fn(),
  update: vi.fn(),
  updateWithVersion: vi.fn(),
};

// Usage-ledger emission collaborators. A distinguishable
// sentinel `tx` object lets tests assert the SAME transaction client flows
// into both the job persist and the ledger emission (ws-b-contract.md
const FAKE_TX = { __fakeTx: true };
const mockUnitOfWorkService = {
  runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(FAKE_TX)),
};
const mockUsageLedgerService = {
  recordUsage: vi.fn().mockResolvedValue({ outboxIds: ['outbox-1'], events: 1 }),
};

const mockContextItemRepository = {
  findById: vi.fn(),
  create: vi.fn(),
  findAudioRecordings: vi.fn(),
  findTranscripts: vi.fn(),
  // Encrypt-on-write helper (declaration-merged sibling): plaintext `content`
  // has no column, so a create that skips this drops the transcript at rest.
  encryptContentIntoEntity: vi.fn().mockResolvedValue(undefined),
};

const mockMediaRepository = {
  create: vi.fn(),
};

const mockAudioRecordingRepository = {
  create: vi.fn(),
  getNextSequenceNumber: vi.fn(),
};

// segment writer (optional trailing dep on the service).
const mockTranscriptSegmentRepository = {
  create: vi.fn(),
  createMany: vi.fn(),
  findByContextItem: vi.fn(),
};

describe('SttInternalService', () => {
  let service: SttInternalService;

  beforeEach(() => {
    vi.clearAllMocks();

    mockClsService.get.mockImplementation((key: string) => {
      switch (key) {
        case 'user':
          return { id: 'internal-service' };
        case 'tenantId':
          return 'tenant-1';
        case 'correlationId':
          return 'corr-123';
        default:
          return null;
      }
    });

    mockTranscriptSegmentRepository.create.mockImplementation(async (entity: any) => entity);
    mockTranscriptSegmentRepository.createMany.mockImplementation(async (entities: any[]) => ({ count: entities.length }));
    mockJobRepository.updateWithVersion.mockImplementation(async (_id: any, entity: any) => entity);

    service = new SttInternalService(
      mockJobRepository as any,
      mockContextItemRepository as any,
      mockMediaRepository as any,
      mockAudioRecordingRepository as any,
      mockEventEmitter as any,
      mockClsService as any,
      undefined, // secretsService (optional)
      mockTranscriptSegmentRepository as any,
      undefined, // redisCache (optional)
      mockUnitOfWorkService as any,
      mockUsageLedgerService as any,
    );
  });

  describe('createTranscript', () => {
    it('should create transcript and update job', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: 'consultation-1' });
      const contextItem = createMockContextItemEntity({ id: 'new-context-item-id' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      const result = await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'This is the transcription.',
      });

      expect(result.contextItemId).toBe('new-context-item-id');

      // BEHAVIORAL VERIFICATION
      expect(job.contextItemId).toBe('new-context-item-id');
      expect(job.hasChanges).toBe(true);

      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        SysEventType.ResourceCreated,
        expect.objectContaining({
          resourceId: 'new-context-item-id',
        }),
      );
    });

    it('should throw NotFoundException when job not found', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(
        service.createTranscript({
          jobId: 'non-existent',
          transcriptText: 'Test',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException when no consultation ID', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: null });
      mockJobRepository.findById.mockResolvedValue(job);

      await expect(
        service.createTranscript({
          jobId: 'job-123',
          transcriptText: 'Test',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should use consultationId from request if provided', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: null });
      const contextItem = createMockContextItemEntity({ id: 'new-context-item-id' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      const result = await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'Test',
        consultationId: 'override-consultation',
      });

      expect(result.contextItemId).toBe('new-context-item-id');
    });
  });

  // =========================================================================
  // segment-level transcript. STT emits ordered segments (diarized
  // turns) alongside a finalized transcript; the ingest persists them as
  // TranscriptSegment rows with offsets resolved from the segment text (the
  // text itself is NOT persisted — it is a slice of the encrypted transcript).
  // =========================================================================
  describe('createTranscript segment persistence', () => {
    it('persists one TranscriptSegment per segment with offsets resolved from the text', async () => {
      const job = createBehavioralJobEntity({ id: 'job-seg', consultationId: 'c-seg', tenantId: 'tenant-seg' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-seg', tenantId: 'tenant-seg' });
      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, e: any) => e);

      await service.createTranscript({
        jobId: 'job-seg',
        transcriptText: 'Patient reports chest pain. No shortness of breath.',
        segments: [
          { speaker: 'doctor', text: 'Patient reports chest pain.', t0Ms: 0, t1Ms: 1500 },
          { speaker: 'doctor', text: 'No shortness of breath.', t0Ms: 1500, t1Ms: 3000 },
        ],
      } as any);

      // Batched into ONE createMany call (F-14), not one create() per segment.
      expect(mockTranscriptSegmentRepository.createMany).toHaveBeenCalledTimes(1);
      expect(mockTranscriptSegmentRepository.create).not.toHaveBeenCalled();
      const batch = mockTranscriptSegmentRepository.createMany.mock.calls[0][0];
      expect(batch).toHaveLength(2);
      const [first, second] = batch;
      expect(first.contextItemId).toBe('ctx-seg');
      expect(first.idx).toBe(0);
      expect(first.charStart).toBe(0);
      expect(first.charEnd).toBe(27);
      expect(first.speaker).toBe('doctor');
      // The PHI text is NOT persisted on the segment row.
      expect((first as any).text).toBeUndefined();

      expect(second.idx).toBe(1);
      expect(second.charStart).toBe(28);
    });

    it('falls back to metadata.segments (stop dropping metadata)', async () => {
      const job = createBehavioralJobEntity({ id: 'job-md', consultationId: 'c-md', tenantId: 'tenant-md' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-md', tenantId: 'tenant-md' });
      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, e: any) => e);

      await service.createTranscript({
        jobId: 'job-md',
        transcriptText: 'alpha beta',
        metadata: { segments: [{ text: 'alpha' }, { text: 'beta' }] },
      } as any);

      expect(mockTranscriptSegmentRepository.createMany).toHaveBeenCalledTimes(1);
      expect(mockTranscriptSegmentRepository.createMany.mock.calls[0][0]).toHaveLength(2);
    });

    it('persists no segments when none are supplied (regression)', async () => {
      const job = createBehavioralJobEntity({ id: 'job-none', consultationId: 'c-none' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-none' });
      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, e: any) => e);

      await service.createTranscript({ jobId: 'job-none', transcriptText: 'no segments here' });

      expect(mockTranscriptSegmentRepository.createMany).not.toHaveBeenCalled();
    });

    it('does not fail the ingest when segment persistence throws (best-effort)', async () => {
      const job = createBehavioralJobEntity({ id: 'job-err', consultationId: 'c-err' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-err' });
      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, e: any) => e);
      mockTranscriptSegmentRepository.createMany.mockRejectedValueOnce(new Error('db down'));

      const result = await service.createTranscript({
        jobId: 'job-err',
        transcriptText: 'alpha',
        segments: [{ text: 'alpha' }],
      } as any);

      expect(result.contextItemId).toBe('ctx-err');
    });

    it('persists segments on the no-job streaming path too', async () => {
      const contextItem = createMockContextItemEntity({ id: 'ctx-stream-seg', tenantId: 'tenant-stream-seg' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([]);
      mockContextItemRepository.create.mockResolvedValue(contextItem);

      await service.createTranscript({
        consultationId: 'c-stream-seg',
        tenantId: 'tenant-stream-seg',
        transcriptText: 'hello world',
        transcriptionSource: 'streaming',
        segments: [{ text: 'hello' }, { text: 'world' }],
      } as any);

      expect(mockTranscriptSegmentRepository.createMany).toHaveBeenCalledTimes(1);
      expect(mockTranscriptSegmentRepository.createMany.mock.calls[0][0]).toHaveLength(2);
    });
  });

  describe('startJob', () => {
    it('should start job processing and verify state changes', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.QUEUED,
      });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.startJob('job-123', { workerId: 'worker-001' });

      // BEHAVIORAL VERIFICATION
      expect(job.status).toBe(TranscriptionJobStatus.PROCESSING);
      expect(job.isProcessing).toBe(true);
      expect(job.workerId).toBe('worker-001');
      expect(job.startedAt).not.toBeNull();

      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        SysEventType.ResourceUpdated,
        expect.objectContaining({
          resourceId: 'job-123',
        }),
      );
    });

    it('should throw NotFoundException when job not found', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(service.startJob('non-existent', { workerId: 'worker-001' })).rejects.toThrow(NotFoundException);
    });

    /**
     * TASK-992 — `/start` is a CLAIM, not a start.
     *
     * This block used to contain a single test asserting that any non-QUEUED
     * status throws. That assertion PINNED THE BUG: a worker that died
     * mid-flight had its job redelivered by the broker, the new worker's
     * `/start` was refused, and the row sat in PROCESSING forever with
     * `retryCount` at 0 and nothing able to fail it. The refusal is now
     * reserved for statuses that genuinely admit nothing further.
     */
    it('reclaims a PROCESSING job for a NEW worker after the previous one died (AC-2)', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.PROCESSING,
        workerId: 'host-a-59400',
        progress: 75,
      });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.startJob('job-123', { workerId: 'host-b-62315' });

      expect(job.status).toBe(TranscriptionJobStatus.PROCESSING);
      expect(job.workerId).toBe('host-b-62315');
      expect(job.reclaimCount).toBe(1);
      expect(job.retryCount).toBe(0);
      expect(mockJobRepository.update).toHaveBeenCalledTimes(1);
    });

    it('names the worker it took the job FROM on the sys-event, since the row only keeps the current one', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.PROCESSING,
        workerId: 'host-a-59400',
      });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.startJob('job-123', { workerId: 'host-b-62315' });

      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        SysEventType.ResourceUpdated,
        expect.objectContaining({
          resourceId: 'job-123',
          data: expect.objectContaining({ reclaimedFrom: 'host-a-59400', workerId: 'host-b-62315' }),
        }),
      );
    });

    it('is idempotent for the worker that already holds the job — no write, no event (AC-3)', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.PROCESSING,
        workerId: 'host-a-59400',
        progress: 75,
      });
      mockJobRepository.findById.mockResolvedValue(job);

      await service.startJob('job-123', { workerId: 'host-a-59400' });

      // The 75% is the LIVE worker's own progress. Resetting it because the
      // worker retried one HTTP call would throw away real work.
      expect(job.progress).toBe(75);
      expect(job.reclaimCount).toBe(0);
      expect(mockJobRepository.update).not.toHaveBeenCalled();
    });

    it('re-attempts a FAILED job so the broker retry can actually run (AC-5)', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.FAILED,
        workerId: 'host-a-59400',
      });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.startJob('job-123', { workerId: 'host-b-62315' });

      expect(job.status).toBe(TranscriptionJobStatus.PROCESSING);
      expect(job.retryCount).toBe(1);
      expect(job.errorMessage).toBeNull();
    });

    it('marks the job DEAD and PERSISTS that before refusing, once the reclaim budget is spent (AC-4)', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.PROCESSING,
        workerId: 'host-a-59400',
        reclaimCount: 3,
      });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await expect(service.startJob('job-123', { workerId: 'host-b-62315' })).rejects.toThrow(InvalidStateTransitionException);

      // Throwing without persisting would leave the row in the exact stuck
      // state this ticket exists to remove — there is no transaction here to
      // roll the write back, so the write must land BEFORE the throw.
      expect(job.status).toBe(TranscriptionJobStatus.DEAD);
      expect(mockJobRepository.update).toHaveBeenCalledTimes(1);
    });

    it('marks the job DEAD once the retry budget is spent on the FAILED leg', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.FAILED,
        retryCount: 3,
        maxRetries: 3,
      });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await expect(service.startJob('job-123', { workerId: 'host-b-62315' })).rejects.toThrow(InvalidStateTransitionException);

      expect(job.status).toBe(TranscriptionJobStatus.DEAD);
    });

    it.each([[TranscriptionJobStatus.COMPLETED], [TranscriptionJobStatus.CANCELLED], [TranscriptionJobStatus.DEAD]])(
      'refuses a %s job as genuinely terminal, and writes nothing',
      async (status) => {
        const job = createBehavioralJobEntity({ id: 'job-123', status });
        mockJobRepository.findById.mockResolvedValue(job);

        await expect(service.startJob('job-123', { workerId: 'host-b-62315' })).rejects.toThrow(InvalidStateTransitionException);

        expect(mockJobRepository.update).not.toHaveBeenCalled();
      },
    );

    it('tells the caller the refusal is terminal, so the worker ACKs instead of retrying forever', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', status: TranscriptionJobStatus.COMPLETED });
      mockJobRepository.findById.mockResolvedValue(job);

      const error = await service.startJob('job-123', { workerId: 'host-b-62315' }).catch((e) => e);

      expect(error).toBeInstanceOf(InvalidStateTransitionException);
      expect(error.metadata).toMatchObject({
        entity: 'TranscriptionJob',
        entityId: 'job-123',
        currentStatus: TranscriptionJobStatus.COMPLETED,
        terminal: true,
      });
    });
  });

  describe('updateProgress', () => {
    it('should update job progress and verify state change', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', progress: 0 });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.updateProgress('job-123', { progress: 50 });

      // BEHAVIORAL VERIFICATION
      expect(job.progress).toBe(50);
      expect(job.hasChanges).toBe(true);
    });

    it('should throw NotFoundException when job not found', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(service.updateProgress('non-existent', { progress: 50 })).rejects.toThrow(NotFoundException);
    });

    it('should throw for invalid progress value', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123' });
      mockJobRepository.findById.mockResolvedValue(job);

      await expect(service.updateProgress('job-123', { progress: 150 })).rejects.toThrow();
    });
  });

  describe('completeJob', () => {
    it('should complete job and verify state changes', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.PROCESSING,
      });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.completeJob('job-123', {
        resultText: 'Transcription result',
        resultMetadata: { confidence: 0.95 },
      });

      // BEHAVIORAL VERIFICATION
      expect(job.status).toBe(TranscriptionJobStatus.COMPLETED);
      expect(job.isCompleted).toBe(true);
      expect(job.resultText).toBe('Transcription result');
      expect(job.progress).toBe(100);

      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        SysEventType.ResourceUpdated,
        expect.objectContaining({
          data: expect.objectContaining({ status: 'COMPLETED' }),
        }),
      );
    });

    it('should throw NotFoundException when job not found', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(service.completeJob('non-existent', { resultText: 'Test' })).rejects.toThrow(NotFoundException);
    });

    it('should throw when trying to complete a QUEUED job', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.QUEUED,
      });
      mockJobRepository.findById.mockResolvedValue(job);

      await expect(service.completeJob('job-123', { resultText: 'Test' })).rejects.toThrow();
    });

    // =========================================================================
    // transcribe.batch usage emission
    // =========================================================================
    describe('usage emission (transcribe.batch)', () => {
      it('emits one AUDIO_SECOND row via the ledger, in the SAME transaction as the completing update', async () => {
        const job = createBehavioralJobEntity({
          id: 'job-123',
          tenantId: 'tenant-1',
          consultationId: 'consult-1',
          pipelineId: 'pipeline-9',
          status: TranscriptionJobStatus.PROCESSING,
          version: 3,
        });
        mockJobRepository.findById.mockResolvedValue(job);

        await service.completeJob('job-123', {
          resultText: 'Transcription result',
          resultMetadata: { confidence: 0.95, duration_seconds: 42.5 },
          durationSeconds: 42.5,
          processingTimeSeconds: 9.1,
          engine: 'whisper_cpp',
          deployment: 'SELF_HOSTED',
        });

        // Persist went through the transactional, version-guarded path.
        expect(mockUnitOfWorkService.runInTransaction).toHaveBeenCalledTimes(1);
        expect(mockJobRepository.updateWithVersion).toHaveBeenCalledWith('job-123', job, 3, FAKE_TX);
        expect(mockJobRepository.update).not.toHaveBeenCalled();

        // Usage emitted through the SAME tx.
        expect(mockUsageLedgerService.recordUsage).toHaveBeenCalledTimes(1);
        const [input, tx] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(tx).toBe(FAKE_TX);
        expect(input).toMatchObject({
          common: expect.objectContaining({
            tenantId: 'tenant-1',
            idempotencyKey: 'stt:job:job-123',
            capability: 'STT',
            operation: 'transcribe.batch',
            provider: 'whisper_cpp',
            model: null,
            deployment: 'SELF_HOSTED',
            consultationId: 'consult-1',
            requestId: 'job-123',
            attributesJson: expect.objectContaining({
              engine: 'whisper_cpp',
              channelCount: 1,
            }),
          }),
          units: [{ unit: 'AUDIO_SECOND', quantity: 42.5 }],
        });
        expect(input.common.costBasis).toBeUndefined();
        // TASK-1006 — a legacy row still carrying a `pipelineId` never stamps it on the ledger.
        expect(input.common.attributesJson).not.toHaveProperty('pipelineId');
      });

      it('maps a BYOK-deployed engine to costBasis BYOK_NOTIONAL', async () => {
        const job = createBehavioralJobEntity({ id: 'job-byok', status: TranscriptionJobStatus.PROCESSING });
        mockJobRepository.findById.mockResolvedValue(job);

        await service.completeJob('job-byok', {
          resultText: 'text',
          durationSeconds: 10,
          engine: 'azure-speech',
          deployment: 'BYOK',
        });

        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(input.common.provider).toBe('azure-speech');
        expect(input.common.deployment).toBe('BYOK');
        expect(input.common.costBasis).toBe('BYOK_NOTIONAL');
      });

      it('does NOT emit usage when durationSeconds is absent (old/un-upgraded worker)', async () => {
        const job = createBehavioralJobEntity({ id: 'job-old', status: TranscriptionJobStatus.PROCESSING });
        mockJobRepository.findById.mockResolvedValue(job);

        await service.completeJob('job-old', { resultText: 'text' });

        expect(mockUsageLedgerService.recordUsage).not.toHaveBeenCalled();
        expect(mockUnitOfWorkService.runInTransaction).not.toHaveBeenCalled();
        // Falls through to the pre-existing, non-transactional persist.
        expect(mockJobRepository.update).toHaveBeenCalledWith('job-old', job);
      });

      it('does NOT emit usage when durationSeconds is 0 (no audio decoded)', async () => {
        const job = createBehavioralJobEntity({ id: 'job-zero', status: TranscriptionJobStatus.PROCESSING });
        mockJobRepository.findById.mockResolvedValue(job);

        await service.completeJob('job-zero', { resultText: 'text', durationSeconds: 0, engine: 'whisper_cpp' });

        expect(mockUsageLedgerService.recordUsage).not.toHaveBeenCalled();
      });

      it('does NOT emit usage when engine is absent (never guesses a provider)', async () => {
        const job = createBehavioralJobEntity({ id: 'job-no-engine', status: TranscriptionJobStatus.PROCESSING });
        mockJobRepository.findById.mockResolvedValue(job);

        await service.completeJob('job-no-engine', { resultText: 'text', durationSeconds: 10 });

        expect(mockUsageLedgerService.recordUsage).not.toHaveBeenCalled();
        // Job still completes normally.
        expect(job.isCompleted).toBe(true);
      });

      it('still completes the job when the ledger call throws (metering never blocks the request)', async () => {
        const job = createBehavioralJobEntity({ id: 'job-ledger-fails', status: TranscriptionJobStatus.PROCESSING });
        mockJobRepository.findById.mockResolvedValue(job);
        mockUsageLedgerService.recordUsage.mockRejectedValueOnce(new Error('ledger boom'));

        const result = await service.completeJob('job-ledger-fails', { resultText: 'text', durationSeconds: 10, engine: 'whisper_cpp' });

        expect(result.status).toBe(TranscriptionJobStatus.COMPLETED);
        expect(job.isCompleted).toBe(true);
      });

      it('skips emission entirely when the ledger/unit-of-work are not wired (older DI graph)', async () => {
        // Reconstruct without the two new trailing deps — exactly the arity
        // every existing caller (and the encryption test file) still uses.
        const bareService = new SttInternalService(
          mockJobRepository as any,
          mockContextItemRepository as any,
          mockMediaRepository as any,
          mockAudioRecordingRepository as any,
          mockEventEmitter as any,
          mockClsService as any,
          undefined,
          mockTranscriptSegmentRepository as any,
        );
        const job = createBehavioralJobEntity({ id: 'job-bare', status: TranscriptionJobStatus.PROCESSING });
        mockJobRepository.findById.mockResolvedValue(job);

        await bareService.completeJob('job-bare', { resultText: 'text', durationSeconds: 10, engine: 'whisper_cpp' });

        expect(mockUsageLedgerService.recordUsage).not.toHaveBeenCalled();
        expect(mockJobRepository.update).toHaveBeenCalledWith('job-bare', job);
      });
    });

    // =========================================================================
    // TASK-957 F-8 — `trigger`, the one attribution hole on this path
    //
    // Every other column answers what ran and what it cost; none answered WHY.
    // A batch job reaches this callback from exactly two routes, and the job row
    // already distinguishes them: the agent transcriptions route resolves an ASR
    // Agent and writes `agentVersionId` + `resolvedSpec` (TASK-861), while the
    // consultation lane (`createBatchJob` from the realtime service and the
    // harness batch trigger) writes a `pipelineId` and no agent. So the trigger
    // is READ off the row that was already written, never threaded through the
    // worker callback — which is what keeps it true for a job completed after a
    // redeploy, and what stops a worker from being able to assert its own
    // billing dimension.
    // =========================================================================
    describe('trigger attribution (TASK-957 F-8)', () => {
      it('stamps AGENT_INVOCATION when the job was keyed to an ASR agent version', async () => {
        const job = createBehavioralJobEntity({
          id: 'job-agent',
          agentVersionId: 'agent-version-7',
          status: TranscriptionJobStatus.PROCESSING,
        });
        mockJobRepository.findById.mockResolvedValue(job);

        await service.completeJob('job-agent', { resultText: 'text', durationSeconds: 10, engine: 'whisper_cpp' });

        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(input.common.attributesJson.trigger).toBe('AGENT_INVOCATION');
      });

      it('stamps CONSULTATION when the job carries no agent version', async () => {
        const job = createBehavioralJobEntity({ id: 'job-consult', status: TranscriptionJobStatus.PROCESSING });
        mockJobRepository.findById.mockResolvedValue(job);

        await service.completeJob('job-consult', { resultText: 'text', durationSeconds: 10, engine: 'whisper_cpp' });

        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(input.common.attributesJson.trigger).toBe('CONSULTATION');
      });
    });

    // =========================================================================
    // TASK-959 §3.2/§4.2 — compute and network rows on the SAME batch
    //
    // `processingTimeSeconds` has ridden this callback since TASK-874 and been
    // stored ever since; the ledger simply dropped it. What makes it billable is
    // the `device` beside it: `cuda`/`mps` are a GPU_SECOND, `cpu` a CPU_SECOND,
    // and the two are priced an order of magnitude apart — so an absent device
    // emits NO compute row rather than guessing the cheap one.
    // =========================================================================
    describe('compute + network emission (TASK-959)', () => {
      const processingJob = (id: string) => {
        const job = createBehavioralJobEntity({ id, tenantId: 'tenant-1', pipelineId: 'pipeline-9', status: TranscriptionJobStatus.PROCESSING });
        mockJobRepository.findById.mockResolvedValue(job);
        return job;
      };

      it('appends a GPU_SECOND row for a self-hosted `cuda` job, device on the ROW', async () => {
        processingJob('job-gpu');

        await service.completeJob('job-gpu', {
          resultText: 'text',
          durationSeconds: 42.5,
          processingTimeSeconds: 12.5,
          engine: 'faster_whisper',
          deployment: 'SELF_HOSTED',
          device: 'cuda',
        });

        expect(mockUsageLedgerService.recordUsage).toHaveBeenCalledTimes(1);
        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(input.units).toEqual([
          { unit: 'AUDIO_SECOND', quantity: 42.5 },
          // `device` rides the UNIT's own attributes, not `common`: the
          // AUDIO_SECOND row is unchanged by this ticket, byte for byte.
          { unit: 'GPU_SECOND', quantity: '12.500', attributesJson: { device: 'cuda' } },
        ]);
        expect(input.common.attributesJson.device).toBeUndefined();
      });

      // TASK-1188 P3-OD-2 — the vLLM pool's own measured decode time (`engineMs` on `engineDevice`)
      // is the GPU figure; `processingTimeSeconds` on `device` stays this service's own CPU.
      it('appends the vLLM measured decode as a GPU_SECOND row beside the service CPU_SECOND (TASK-1188)', async () => {
        processingJob('job-vllm');

        await service.completeJob('job-vllm', {
          resultText: 'text',
          durationSeconds: 42.5,
          processingTimeSeconds: 3.2,
          engine: 'vllm',
          deployment: 'SELF_HOSTED',
          device: 'cpu',
          engineMs: 1840,
          engineDevice: 'cuda',
        });

        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(input.units).toEqual([
          { unit: 'AUDIO_SECOND', quantity: 42.5 },
          { unit: 'CPU_SECOND', quantity: '3.200', attributesJson: { device: 'cpu' } },
          { unit: 'GPU_SECOND', quantity: '1.840', attributesJson: { device: 'cuda' } },
        ]);
      });

      it('appends a CPU_SECOND row for `cpu`, and `mps` counts as a GPU', async () => {
        processingJob('job-cpu');
        await service.completeJob('job-cpu', {
          resultText: 'text',
          durationSeconds: 10,
          processingTimeSeconds: 3,
          engine: 'sarvam',
          deployment: 'CLOUD',
          device: 'cpu',
        });
        expect(mockUsageLedgerService.recordUsage.mock.calls[0][0].units).toContainEqual({
          unit: 'CPU_SECOND',
          quantity: '3.000',
          attributesJson: { device: 'cpu' },
        });

        vi.clearAllMocks();
        processingJob('job-mps');
        await service.completeJob('job-mps', {
          resultText: 'text',
          durationSeconds: 10,
          processingTimeSeconds: 2,
          engine: 'whisper_cpp',
          deployment: 'SELF_HOSTED',
          device: 'mps',
        });
        expect(mockUsageLedgerService.recordUsage.mock.calls[0][0].units).toContainEqual({
          unit: 'GPU_SECOND',
          quantity: '2.000',
          attributesJson: { device: 'mps' },
        });
      });

      it('emits NO compute row when the worker names no device — the unit would be a guess', async () => {
        processingJob('job-no-device');

        await service.completeJob('job-no-device', {
          resultText: 'text',
          durationSeconds: 42.5,
          processingTimeSeconds: 9.1,
          engine: 'whisper_cpp',
          deployment: 'SELF_HOSTED',
        });

        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(input.units).toEqual([{ unit: 'AUDIO_SECOND', quantity: 42.5 }]);
      });

      it('appends EGRESS_BYTE / INGRESS_BYTE with the byteSource that produced them', async () => {
        processingJob('job-bytes');

        await service.completeJob('job-bytes', {
          resultText: 'text',
          durationSeconds: 42.5,
          processingTimeSeconds: 3,
          engine: 'sarvam',
          deployment: 'CLOUD',
          device: 'cpu',
          requestBytes: 4096,
          responseBytes: 512,
          byteSource: 'wire',
        });

        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(input.units).toContainEqual({ unit: 'EGRESS_BYTE', quantity: '4096', attributesJson: { byteSource: 'wire' } });
        expect(input.units).toContainEqual({ unit: 'INGRESS_BYTE', quantity: '512', attributesJson: { byteSource: 'wire' } });
      });

      it('emits no byte rows for a self-hosted job that made no third-party call', async () => {
        processingJob('job-self-hosted');

        await service.completeJob('job-self-hosted', {
          resultText: 'text',
          durationSeconds: 42.5,
          processingTimeSeconds: 12.5,
          engine: 'faster_whisper',
          deployment: 'SELF_HOSTED',
          device: 'cuda',
        });

        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        expect(input.units.map((u: any) => u.unit)).toEqual(['AUDIO_SECOND', 'GPU_SECOND']);
      });

      it('splits a BYOK job in two: the vendor row stays BYOK_NOTIONAL, its CPU row is INTERNAL', async () => {
        // The one sanctioned mixed-basis case (§10.2). The tenant's own key paid
        // the vendor, but the CPU this service burned CALLING it is the
        // platform's real cost — and `costBasis` lives on `common`, so two bases
        // means two batches. They share the base idempotency key; `expandUsageBatch`
        // appends `:<UNIT>`, so the rows stay distinct without a second key.
        processingJob('job-byok-cpu');

        await service.completeJob('job-byok-cpu', {
          resultText: 'text',
          durationSeconds: 42.5,
          processingTimeSeconds: 3,
          engine: 'sarvam',
          deployment: 'BYOK',
          connectionId: 'conn-1',
          device: 'cpu',
          requestBytes: 4096,
          responseBytes: 512,
          byteSource: 'wire',
        });

        expect(mockUsageLedgerService.recordUsage).toHaveBeenCalledTimes(2);
        const [vendorBatch, vendorTx] = mockUsageLedgerService.recordUsage.mock.calls[0];
        const [platformBatch, platformTx] = mockUsageLedgerService.recordUsage.mock.calls[1];

        expect(vendorBatch.common.costBasis).toBe('BYOK_NOTIONAL');
        expect(vendorBatch.units.map((u: any) => u.unit)).toEqual(['AUDIO_SECOND', 'EGRESS_BYTE', 'INGRESS_BYTE']);

        expect(platformBatch.common.costBasis).toBe('INTERNAL');
        expect(platformBatch.units).toEqual([{ unit: 'CPU_SECOND', quantity: '3.000', attributesJson: { device: 'cpu' } }]);
        // Same key, same attribution, same transaction — one call, two bases.
        expect(platformBatch.common.idempotencyKey).toBe(vendorBatch.common.idempotencyKey);
        expect(platformBatch.common.connectionId).toBe('conn-1');
        expect(platformBatch.common.deployment).toBe('BYOK');
        expect(platformTx).toBe(vendorTx);
        expect(platformTx).toBe(FAKE_TX);
      });

      it('does NOT split a CLOUD job — its batch is already INTERNAL', async () => {
        processingJob('job-cloud');

        await service.completeJob('job-cloud', {
          resultText: 'text',
          durationSeconds: 42.5,
          processingTimeSeconds: 3,
          engine: 'sarvam',
          deployment: 'CLOUD',
          device: 'cpu',
        });

        expect(mockUsageLedgerService.recordUsage).toHaveBeenCalledTimes(1);
      });

      it('rounds occupancy seconds to 3 dp — a float artefact is not a measurement', async () => {
        processingJob('job-round');

        await service.completeJob('job-round', {
          resultText: 'text',
          durationSeconds: 10,
          processingTimeSeconds: 0.1 + 0.2,
          engine: 'whisper_cpp',
          deployment: 'SELF_HOSTED',
          device: 'cpu',
        });

        const [input] = mockUsageLedgerService.recordUsage.mock.calls[0];
        // `0.1 + 0.2` is `0.30000000000000004` as a double; a fixed-3dp STRING is the only form
        // that survives the trip to a price without carrying that artefact with it.
        expect(input.units).toContainEqual({ unit: 'CPU_SECOND', quantity: '0.300', attributesJson: { device: 'cpu' } });
      });

      it('still completes the job when the second (INTERNAL-basis) emission throws', async () => {
        processingJob('job-byok-boom');
        mockUsageLedgerService.recordUsage.mockResolvedValueOnce({ outboxIds: ['o-1'], events: 1 }).mockRejectedValueOnce(new Error('ledger boom'));

        const result = await service.completeJob('job-byok-boom', {
          resultText: 'text',
          durationSeconds: 10,
          processingTimeSeconds: 3,
          engine: 'sarvam',
          deployment: 'BYOK',
          device: 'cpu',
        });

        expect(result.status).toBe(TranscriptionJobStatus.COMPLETED);
      });
    });
  });

  describe('failJob', () => {
    it('should mark job as failed and verify state changes', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.PROCESSING,
      });
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.failJob('job-123', {
        errorMessage: 'Audio file is corrupted',
        errorCode: 'AUDIO_CORRUPT',
      });

      // BEHAVIORAL VERIFICATION
      expect(job.status).toBe(TranscriptionJobStatus.FAILED);
      expect(job.isFailed).toBe(true);
      expect(job.errorMessage).toBe('Audio file is corrupted');
      expect(job.errorCode).toBe('AUDIO_CORRUPT');

      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        SysEventType.ResourceUpdated,
        expect.objectContaining({
          data: expect.objectContaining({ status: 'FAILED' }),
        }),
      );
    });

    it('should throw NotFoundException when job not found', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(service.failJob('non-existent', { errorMessage: 'Error' })).rejects.toThrow(NotFoundException);
    });
  });

  describe('createAudioRecord', () => {
    it('should create audio recording successfully', async () => {
      const contextItem = createMockContextItemEntity({ id: 'context-item-1' });
      const media = createMockMediaEntity({ id: 'new-media-id' });
      const audioRecording = createMockAudioRecordingEntity({ id: 'new-audio-recording-id' });

      mockContextItemRepository.findById.mockResolvedValue(contextItem);
      mockMediaRepository.create.mockResolvedValue(media);
      mockAudioRecordingRepository.getNextSequenceNumber.mockResolvedValue(1);
      mockAudioRecordingRepository.create.mockResolvedValue(audioRecording);

      const result = await service.createAudioRecord({
        contextItemId: 'context-item-1',
        storagePath: 'storage/path/recording.wav',
        filename: 'recording.wav',
        fileSizeBytes: 1048576,
        mimeType: 'audio/wav',
      });

      expect(result.audioRecordingId).toBe('new-audio-recording-id');
      expect(result.mediaId).toBe('new-media-id');
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        SysEventType.ResourceCreated,
        expect.objectContaining({
          resourceId: 'new-audio-recording-id',
        }),
      );
    });

    it('should throw NotFoundException when context item not found', async () => {
      mockContextItemRepository.findById.mockResolvedValue(null);

      await expect(
        service.createAudioRecord({
          contextItemId: 'non-existent',
          storagePath: 'path',
          filename: 'file.wav',
          fileSizeBytes: 1000,
          mimeType: 'audio/wav',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should update job mediaId when jobId provided', async () => {
      const contextItem = createMockContextItemEntity({ id: 'context-item-1' });
      const media = createMockMediaEntity({ id: 'new-media-id' });
      const audioRecording = createMockAudioRecordingEntity({ id: 'new-audio-recording-id' });
      const job = createBehavioralJobEntity({ id: 'job-123', mediaId: null });

      mockContextItemRepository.findById.mockResolvedValue(contextItem);
      mockMediaRepository.create.mockResolvedValue(media);
      mockAudioRecordingRepository.getNextSequenceNumber.mockResolvedValue(1);
      mockAudioRecordingRepository.create.mockResolvedValue(audioRecording);
      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.createAudioRecord({
        contextItemId: 'context-item-1',
        storagePath: 'path',
        filename: 'file.wav',
        fileSizeBytes: 1000,
        mimeType: 'audio/wav',
        jobId: 'job-123',
      });

      // BEHAVIORAL VERIFICATION
      expect(job.mediaId).toBe('new-media-id');
      expect(job.hasChanges).toBe(true);
    });

    it('should use custom sequence number when provided', async () => {
      const contextItem = createMockContextItemEntity({ id: 'context-item-1' });
      const media = createMockMediaEntity({ id: 'new-media-id' });
      const audioRecording = createMockAudioRecordingEntity({ id: 'new-audio-recording-id' });

      mockContextItemRepository.findById.mockResolvedValue(contextItem);
      mockMediaRepository.create.mockResolvedValue(media);
      mockAudioRecordingRepository.create.mockResolvedValue(audioRecording);

      await service.createAudioRecord({
        contextItemId: 'context-item-1',
        storagePath: 'path',
        filename: 'file.wav',
        fileSizeBytes: 1000,
        mimeType: 'audio/wav',
        sequenceNumber: 5,
      });

      expect(mockAudioRecordingRepository.getNextSequenceNumber).not.toHaveBeenCalled();
    });

    // ---------------------------------------------------------------------
    // Dual-capture media ids threaded through the writer
    // ---------------------------------------------------------------------

    it('threads rawMediaId/processedMediaId onto the AudioRecording when provided', async () => {
      const contextItem = createMockContextItemEntity({ id: 'context-item-1' });
      const media = createMockMediaEntity({ id: 'new-media-id' });
      const audioRecording = createMockAudioRecordingEntity({ id: 'new-audio-recording-id' });

      mockContextItemRepository.findById.mockResolvedValue(contextItem);
      mockMediaRepository.create.mockResolvedValue(media);
      mockAudioRecordingRepository.getNextSequenceNumber.mockResolvedValue(1);
      mockAudioRecordingRepository.create.mockResolvedValue(audioRecording);

      await service.createAudioRecord({
        contextItemId: 'context-item-1',
        storagePath: 'path',
        filename: 'file.wav',
        fileSizeBytes: 1000,
        mimeType: 'audio/wav',
        rawMediaId: 'raw-media-123',
        processedMediaId: 'processed-media-456',
      });

      // The AudioRecording entity handed to the repository must carry both ids.
      const createdRecording = mockAudioRecordingRepository.create.mock.calls[0][0];
      expect(createdRecording.rawMediaId).toBe('raw-media-123');
      expect(createdRecording.processedMediaId).toBe('processed-media-456');
    });

    it('leaves rawMediaId/processedMediaId null when not provided (regression)', async () => {
      const contextItem = createMockContextItemEntity({ id: 'context-item-1' });
      const media = createMockMediaEntity({ id: 'new-media-id' });
      const audioRecording = createMockAudioRecordingEntity({ id: 'new-audio-recording-id' });

      mockContextItemRepository.findById.mockResolvedValue(contextItem);
      mockMediaRepository.create.mockResolvedValue(media);
      mockAudioRecordingRepository.getNextSequenceNumber.mockResolvedValue(1);
      mockAudioRecordingRepository.create.mockResolvedValue(audioRecording);

      await service.createAudioRecord({
        contextItemId: 'context-item-1',
        storagePath: 'path',
        filename: 'file.wav',
        fileSizeBytes: 1000,
        mimeType: 'audio/wav',
      });

      const createdRecording = mockAudioRecordingRepository.create.mock.calls[0][0];
      expect(createdRecording.rawMediaId).toBeNull();
      expect(createdRecording.processedMediaId).toBeNull();
    });
  });

  // ---------------------------------------------------------------------
  // Streaming shape: attach by consultationId (resolve the
  // AUDIO_RECORDING container) and use a pre-registered mediaId (the raw /
  // processed Media were already created via createMedia), so NO third Media
  // row is created. This is the parity with the local path's container model.
  // ---------------------------------------------------------------------

  describe('createAudioRecord (streaming consultationId shape)', () => {
    it('resolves/creates the AUDIO_RECORDING container from consultationId and uses the pre-registered mediaId', async () => {
      const container = createMockContextItemEntity({ id: 'audio-container-1', tenantId: 'tenant-1' });
      const audioRecording = createMockAudioRecordingEntity({ id: 'ar-stream-1' });

      mockContextItemRepository.findAudioRecordings.mockResolvedValue([]); // none yet → create
      mockContextItemRepository.create.mockResolvedValue(container);
      mockAudioRecordingRepository.getNextSequenceNumber.mockResolvedValue(1);
      mockAudioRecordingRepository.create.mockResolvedValue(audioRecording);

      const result = await service.createAudioRecord({
        consultationId: 'consultation-1',
        tenantId: 'tenant-1',
        mediaId: 'processed-media-1',
        rawMediaId: 'raw-media-1',
        processedMediaId: 'processed-media-1',
        sampleRate: 16000,
      } as any);

      expect(result.audioRecordingId).toBe('ar-stream-1');
      // Primary = the pre-registered mediaId; NO third Media row created.
      expect(result.mediaId).toBe('processed-media-1');
      expect(mockMediaRepository.create).not.toHaveBeenCalled();

      expect(mockContextItemRepository.findAudioRecordings).toHaveBeenCalledWith('consultation-1');
      const created = mockAudioRecordingRepository.create.mock.calls[0][0];
      expect(created.contextItemId).toBe('audio-container-1');
      expect(created.rawMediaId).toBe('raw-media-1');
      expect(created.processedMediaId).toBe('processed-media-1');
    });

    it('reuses an existing AUDIO_RECORDING container instead of creating a new one', async () => {
      const existing = createMockContextItemEntity({ id: 'existing-container', tenantId: 'tenant-1' });
      const audioRecording = createMockAudioRecordingEntity({ id: 'ar-stream-2' });

      mockContextItemRepository.findAudioRecordings.mockResolvedValue([existing]);
      mockAudioRecordingRepository.getNextSequenceNumber.mockResolvedValue(2);
      mockAudioRecordingRepository.create.mockResolvedValue(audioRecording);

      await service.createAudioRecord({
        consultationId: 'consultation-1',
        tenantId: 'tenant-1',
        mediaId: 'media-x',
      } as any);

      expect(mockContextItemRepository.create).not.toHaveBeenCalled();
      expect(mockAudioRecordingRepository.create.mock.calls[0][0].contextItemId).toBe('existing-container');
    });

    it('throws BadRequestException when neither contextItemId nor consultationId is provided', async () => {
      await expect(service.createAudioRecord({ mediaId: 'media-x', tenantId: 'tenant-1' } as any)).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when no mediaId and the storage fields are incomplete', async () => {
      await expect(service.createAudioRecord({ consultationId: 'consultation-1', tenantId: 'tenant-1' } as any)).rejects.toThrow(BadRequestException);
      // No container should be created for an invalid request (validate before side effects).
      expect(mockContextItemRepository.create).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Standalone Media registration (POST /internal/stt/media).
  // The streaming dual-capture path uploads raw/processed WAVs to storage and
  // needs to turn each storage object into a Media row (to obtain rawMediaId /
  // processedMediaId) BEFORE creating the AudioRecording.
  // =========================================================================

  describe('createMedia', () => {
    it('registers a storage object as a Media row and returns its id', async () => {
      const media = createMockMediaEntity({ id: 'media-xyz' });
      mockMediaRepository.create.mockResolvedValue(media);

      const result = await service.createMedia({
        tenantId: 'tenant-1',
        name: 'session-1-raw.wav',
        uri: 's3://bucket/tenant-1/session-1-raw.wav',
        extension: 'wav',
        mimeType: 'audio/wav',
        size: 2048,
        hash: '',
        createdBy: 'user-123',
      });

      expect(result.id).toBe('media-xyz');

      // The Media handed to the repository carries the storage uri, tenant, and creator.
      const created = mockMediaRepository.create.mock.calls[0][0];
      expect(created.uri).toBe('s3://bucket/tenant-1/session-1-raw.wav');
      expect(created.tenantId).toBe('tenant-1');
      expect(created.createdBy).toBe('user-123');
      expect(created.hash).toBe('');
    });

    it('defaults a missing hash to empty string', async () => {
      const media = createMockMediaEntity({ id: 'media-2' });
      mockMediaRepository.create.mockResolvedValue(media);

      const result = await service.createMedia({
        tenantId: 'tenant-1',
        name: 'x.wav',
        uri: 's3://b/x.wav',
        extension: 'wav',
        mimeType: 'audio/wav',
        size: 1,
      } as any);

      expect(result.id).toBe('media-2');
      expect(mockMediaRepository.create.mock.calls[0][0].hash).toBe('');
    });
  });

  // =========================================================================
  // TranscriptionCreated Pipeline Event Emission
  // =========================================================================

  describe('TranscriptionCreated pipeline event', () => {
    it('should emit TranscriptionCreated event after creating transcript', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: 'consultation-1', tenantId: 'tenant-abc' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-item-001' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'Patient reports headache and fever.',
      });

      // Should emit BOTH SysEvent AND pipeline event
      expect(mockEventEmitter.emit).toHaveBeenCalledTimes(2);

      // Verify pipeline event is emitted with correct event name
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'consultation.transcription.created',
        expect.objectContaining({
          consultationId: 'consultation-1',
          tenantId: 'tenant-abc',
          contextItemId: 'ctx-item-001',
          jobId: 'job-123',
        }),
      );
    });

    it('should include word count in TranscriptionCreated payload', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: 'consultation-1' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-item-001' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'one two three four five',
      });

      const pipelineCall = mockEventEmitter.emit.mock.calls.find((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCall).toBeDefined();
      expect(pipelineCall![1].wordCount).toBe(5);
    });

    it('should default transcriptionSource to "batch" when not provided', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: 'consultation-1' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-item-001' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'Test transcript',
      });

      const pipelineCall = mockEventEmitter.emit.mock.calls.find((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCall![1].transcriptionSource).toBe('batch');
    });

    it('should pass transcriptionSource "streaming" when specified', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: 'consultation-1' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-item-001' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'Test transcript',
        transcriptionSource: 'streaming',
      });

      const pipelineCall = mockEventEmitter.emit.mock.calls.find((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCall![1].transcriptionSource).toBe('streaming');
    });

    it('should include userId from job.createdBy in pipeline event', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: 'consultation-1', createdBy: 'doctor-42' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-item-001' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'Test transcript',
      });

      const pipelineCall = mockEventEmitter.emit.mock.calls.find((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCall![1].userId).toBe('doctor-42');
    });

    it('should include ISO timestamp in pipeline event', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: 'consultation-1' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-item-001' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'Test transcript',
      });

      const pipelineCall = mockEventEmitter.emit.mock.calls.find((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCall![1].timestamp).toBeDefined();
      // Verify it's a valid ISO string
      expect(new Date(pipelineCall![1].timestamp).toISOString()).toBe(pipelineCall![1].timestamp);
    });

    it('should NOT emit pipeline event when job not found (throws before reaching emit)', async () => {
      mockJobRepository.findById.mockResolvedValue(null);

      await expect(service.createTranscript({ jobId: 'non-existent', transcriptText: 'Test' })).rejects.toThrow(NotFoundException);

      // No events emitted at all
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('should handle empty tenantId gracefully', async () => {
      const job = createBehavioralJobEntity({ id: 'job-123', consultationId: 'consultation-1', tenantId: '' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-item-001' });

      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'Test transcript',
      });

      const pipelineCall = mockEventEmitter.emit.mock.calls.find((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCall![1].tenantId).toBe('');
    });
  });

  describe('internal service workflow integration', () => {
    it('should handle complete transcription workflow', async () => {
      const job = createBehavioralJobEntity({
        id: 'job-123',
        status: TranscriptionJobStatus.QUEUED,
        consultationId: 'consultation-1',
      });

      mockJobRepository.findById.mockResolvedValue(job);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      // Step 1: Start job
      await service.startJob('job-123', { workerId: 'worker-001' });
      expect(job.isProcessing).toBe(true);

      // Step 2: Update progress
      await service.updateProgress('job-123', { progress: 50 });
      expect(job.progress).toBe(50);

      // Step 3: Complete job
      await service.completeJob('job-123', {
        resultText: 'Final transcription',
        resultMetadata: { confidence: 0.92 },
      });
      expect(job.isCompleted).toBe(true);
      expect(job.progress).toBe(100);

      // Step 4: Create transcript
      const contextItem = createMockContextItemEntity({ id: 'context-item-123' });
      mockContextItemRepository.create.mockResolvedValue(contextItem);

      await service.createTranscript({
        jobId: 'job-123',
        transcriptText: 'Final transcription',
      });
      expect(job.contextItemId).toBe('context-item-123');
    });
  });

  // =========================================================================
  // Streaming finalize persists a TRANSCRIPT with NO jobId.
  // The transcript is keyed directly to the consultation (+ tenant) so the
  // harness auto-draft pipeline triggers after a live consultation.
  // =========================================================================
  describe('transcript content encryption-at-rest', () => {
    // The plaintext `content` column was dropped in the PHI field-encryption
    // migration; the mapper persists only `encryptedContent`. A transcript
    // create that skips `encryptContentIntoEntity` therefore silently drops
    // the clinical text at rest in EVERY environment. These tests pin the
    // cipher call on both transcript writers (mirrors context.service.ts).
    const secretsStub = { encrypt: vi.fn(), decrypt: vi.fn() };

    const buildServiceWithSecrets = () =>
      new SttInternalService(
        mockJobRepository as any,
        mockContextItemRepository as any,
        mockMediaRepository as any,
        mockAudioRecordingRepository as any,
        mockEventEmitter as any,
        mockClsService as any,
        secretsStub as any,
        mockTranscriptSegmentRepository as any,
      );

    it('encrypts the batch-path transcript content before persisting', async () => {
      const svc = buildServiceWithSecrets();
      const job = createBehavioralJobEntity({ id: 'job-enc-1', consultationId: 'consultation-enc-1' });
      const contextItem = createMockContextItemEntity({ id: 'ctx-enc-1' });
      mockJobRepository.findById.mockResolvedValue(job);
      mockContextItemRepository.create.mockResolvedValue(contextItem);
      mockJobRepository.update.mockImplementation(async (_id: any, entity: any) => entity);

      await svc.createTranscript({ jobId: 'job-enc-1', transcriptText: 'Encrypted at rest.' });

      expect(mockContextItemRepository.encryptContentIntoEntity).toHaveBeenCalledTimes(1);
      const [entityArg, secretsArg] = mockContextItemRepository.encryptContentIntoEntity.mock.calls[0];
      expect(entityArg.content).toBe('Encrypted at rest.');
      expect(secretsArg).toBe(secretsStub);
      // Cipher must run BEFORE the row is written.
      const encOrder = mockContextItemRepository.encryptContentIntoEntity.mock.invocationCallOrder[0];
      const createOrder = mockContextItemRepository.create.mock.invocationCallOrder[0];
      expect(encOrder).toBeLessThan(createOrder);
      // And the exact entity that was encrypted is the one persisted.
      expect(mockContextItemRepository.create.mock.calls[0][0]).toBe(entityArg);
    });

    it('encrypts the streaming-path transcript content before persisting', async () => {
      const svc = buildServiceWithSecrets();
      const contextItem = createMockContextItemEntity({ id: 'ctx-enc-2' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([]);
      mockContextItemRepository.create.mockResolvedValue(contextItem);

      await svc.createTranscript({
        consultationId: 'consultation-enc-2',
        tenantId: 'tenant-enc-2',
        transcriptText: 'Streamed and encrypted.',
        transcriptionSource: 'streaming',
      });

      expect(mockContextItemRepository.encryptContentIntoEntity).toHaveBeenCalledTimes(1);
      const [entityArg, secretsArg] = mockContextItemRepository.encryptContentIntoEntity.mock.calls[0];
      expect(entityArg.content).toBe('Streamed and encrypted.');
      expect(secretsArg).toBe(secretsStub);
      const encOrder = mockContextItemRepository.encryptContentIntoEntity.mock.invocationCallOrder[0];
      const createOrder = mockContextItemRepository.create.mock.invocationCallOrder[0];
      expect(encOrder).toBeLessThan(createOrder);
      expect(mockContextItemRepository.create.mock.calls[0][0]).toBe(entityArg);
    });

    it('still persists (without ciphertext) when no SecretsService is wired, preserving dev soft-degrade', async () => {
      // `service` from the outer beforeEach is built WITHOUT secrets.
      const contextItem = createMockContextItemEntity({ id: 'ctx-enc-3' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([]);
      mockContextItemRepository.create.mockResolvedValue(contextItem);

      const result = await service.createTranscript({
        consultationId: 'consultation-enc-3',
        tenantId: 'tenant-enc-3',
        transcriptText: 'No cipher wired.',
        transcriptionSource: 'streaming',
      });

      expect(result.contextItemId).toBe('ctx-enc-3');
      expect(mockContextItemRepository.encryptContentIntoEntity).not.toHaveBeenCalled();
    });
  });

  describe('createTranscript (no-job streaming path)', () => {
    it('persists a TRANSCRIPT keyed to the consultation without touching the job repo', async () => {
      const contextItem = createMockContextItemEntity({ id: 'stream-ctx-1' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([]);
      mockContextItemRepository.create.mockResolvedValue(contextItem);

      const result = await service.createTranscript({
        consultationId: 'consultation-stream-1',
        tenantId: 'tenant-stream-1',
        transcriptText: 'Live consultation transcript.',
        transcriptionSource: 'streaming',
      });

      expect(result.contextItemId).toBe('stream-ctx-1');
      // No job lookup / update on the streaming path
      expect(mockJobRepository.findById).not.toHaveBeenCalled();
      expect(mockJobRepository.update).not.toHaveBeenCalled();

      const created = mockContextItemRepository.create.mock.calls[0][0];
      expect(created.type).toBe('TRANSCRIPT');
      expect(created.consultationId).toBe('consultation-stream-1');
      expect(created.tenantId).toBe('tenant-stream-1');
    });

    it('emits TranscriptionCreated once with the streaming source and no jobId', async () => {
      const contextItem = createMockContextItemEntity({ id: 'stream-ctx-2' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([]);
      mockContextItemRepository.create.mockResolvedValue(contextItem);

      await service.createTranscript({
        consultationId: 'consultation-stream-2',
        tenantId: 'tenant-stream-2',
        transcriptText: 'one two three',
        transcriptionSource: 'streaming',
      });

      const pipelineCalls = mockEventEmitter.emit.mock.calls.filter((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCalls).toHaveLength(1);
      const payload = pipelineCalls[0][1];
      expect(payload.consultationId).toBe('consultation-stream-2');
      expect(payload.tenantId).toBe('tenant-stream-2');
      expect(payload.contextItemId).toBe('stream-ctx-2');
      expect(payload.transcriptionSource).toBe('streaming');
      expect(payload.jobId).toBeUndefined();
    });

    it('throws BadRequestException when neither jobId nor consultationId is provided', async () => {
      await expect(
        service.createTranscript({
          tenantId: 'tenant-stream-3',
          transcriptText: 'orphan transcript',
        } as any),
      ).rejects.toThrow(BadRequestException);
      expect(mockContextItemRepository.create).not.toHaveBeenCalled();
    });

    it('is idempotent — skips create + emit when a transcript already exists for the consultation', async () => {
      const existing = createMockContextItemEntity({ id: 'existing-transcript' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([existing]);

      const result = await service.createTranscript({
        consultationId: 'consultation-stream-4',
        tenantId: 'tenant-stream-4',
        transcriptText: 'duplicate finalize',
        transcriptionSource: 'streaming',
      });

      expect(result.contextItemId).toBe('existing-transcript');
      expect(mockContextItemRepository.create).not.toHaveBeenCalled();
      const pipelineCalls = mockEventEmitter.emit.mock.calls.filter((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCalls).toHaveLength(0);
    });

    // The guard must key on the STT AGGREGATE, not on
    // `type: TRANSCRIPT` alone. The SDK writes one TRANSCRIPT row per final
    // utterance; when a type-only guard saw the first of those it skipped the
    // aggregate AND `TranscriptionCreated` — the sole trigger for harness note
    // generation — so no clinical note was ever produced, silently.
    it('still writes the aggregate (and emits) when only per-segment SDK transcripts exist', async () => {
      const segmentA = createMockContextItemEntity({ id: 'segment-a', metaData: { subType: 'TRANSCRIPT_SEGMENT' }, createdBy: 'doctor-1' });
      const segmentB = createMockContextItemEntity({ id: 'segment-b', metaData: { subType: 'TRANSCRIPT_SEGMENT' }, createdBy: 'doctor-1' });
      const aggregate = createMockContextItemEntity({ id: 'aggregate-ctx' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([segmentA, segmentB]);
      mockContextItemRepository.create.mockResolvedValue(aggregate);

      const result = await service.createTranscript({
        consultationId: 'consultation-seg-1',
        tenantId: 'tenant-seg-1',
        transcriptText: 'full consultation transcript',
        transcriptionSource: 'streaming',
      });

      expect(result.contextItemId).toBe('aggregate-ctx');
      expect(mockContextItemRepository.create).toHaveBeenCalledTimes(1);
      expect(mockContextItemRepository.create.mock.calls[0][0].metaData).toEqual({ subType: 'STT_AGGREGATE' });
      const pipelineCalls = mockEventEmitter.emit.mock.calls.filter((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCalls).toHaveLength(1);
    });

    it('is still idempotent against a previously written aggregate that sits among segment rows', async () => {
      const segment = createMockContextItemEntity({ id: 'segment-a', metaData: { subType: 'TRANSCRIPT_SEGMENT' }, createdBy: 'doctor-1' });
      const aggregate = createMockContextItemEntity({ id: 'aggregate-existing', metaData: { subType: 'STT_AGGREGATE' } });
      mockContextItemRepository.findTranscripts.mockResolvedValue([segment, aggregate]);

      const result = await service.createTranscript({
        consultationId: 'consultation-seg-2',
        tenantId: 'tenant-seg-2',
        transcriptText: 'duplicate finalize',
        transcriptionSource: 'streaming',
      });

      expect(result.contextItemId).toBe('aggregate-existing');
      expect(mockContextItemRepository.create).not.toHaveBeenCalled();
      const pipelineCalls = mockEventEmitter.emit.mock.calls.filter((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCalls).toHaveLength(0);
    });

    // TASK-1001 wave 4 (OD-14) — a RESUMED recording is a new STT session on the same consultation.
    // The second layer used to be keyed on the CONSULTATION, so the resumed session's transcript was
    // never persisted and its `TranscriptionCreated` never fired: the final note could not see it.
    it('persists a RESUMED session’s aggregate beside the first one, stamped with its session, and emits', async () => {
      const first = createMockContextItemEntity({ id: 'aggregate-s1', metaData: { subType: 'STT_AGGREGATE', sttSessionId: 'stt-1' } });
      const second = createMockContextItemEntity({ id: 'aggregate-s2' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([first]);
      mockContextItemRepository.create.mockResolvedValue(second);

      const result = await service.createTranscript({
        consultationId: 'consultation-resume-1',
        tenantId: 'tenant-resume-1',
        transcriptText: 'what was said after the resume',
        transcriptionSource: 'streaming',
        metadata: { sessionId: 'stt-2' },
      } as any);

      expect(result.contextItemId).toBe('aggregate-s2');
      expect(mockContextItemRepository.create.mock.calls[0][0].metaData).toEqual({ subType: 'STT_AGGREGATE', sttSessionId: 'stt-2' });
      const pipelineCalls = mockEventEmitter.emit.mock.calls.filter((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCalls).toHaveLength(1);
    });

    it('a legacy aggregate with no session stamp does not swallow a later session’s transcript', async () => {
      const legacy = createMockContextItemEntity({ id: 'aggregate-legacy', metaData: { subType: 'STT_AGGREGATE' } });
      mockContextItemRepository.findTranscripts.mockResolvedValue([legacy]);
      mockContextItemRepository.create.mockResolvedValue(createMockContextItemEntity({ id: 'aggregate-new' }));

      const result = await service.createTranscript({
        consultationId: 'consultation-resume-2',
        tenantId: 'tenant-resume-2',
        transcriptText: 'resumed speech',
        transcriptionSource: 'streaming',
        metadata: { sessionId: 'stt-9' },
      } as any);

      expect(result.contextItemId).toBe('aggregate-new');
    });

    it('is still idempotent for the SAME session — replays its aggregate, no create, no emit', async () => {
      const mine = createMockContextItemEntity({ id: 'aggregate-mine', metaData: { subType: 'STT_AGGREGATE', sttSessionId: 'stt-3' } });
      mockContextItemRepository.findTranscripts.mockResolvedValue([mine]);

      const result = await service.createTranscript({
        consultationId: 'consultation-resume-3',
        tenantId: 'tenant-resume-3',
        transcriptText: 'duplicate finalize of the same session',
        transcriptionSource: 'streaming',
        metadata: { sessionId: 'stt-3' },
      } as any);

      expect(result.contextItemId).toBe('aggregate-mine');
      expect(mockContextItemRepository.create).not.toHaveBeenCalled();
      const pipelineCalls = mockEventEmitter.emit.mock.calls.filter((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCalls).toHaveLength(0);
    });
  });

  // F-09: streaming-transcript create TOCTOU. Two duplicate calls for the
  // same session — via the caller-supplied `Idempotency-Key` or (absent that)
  // the derived `tenantId:consultationId:sessionId` key — must produce
  // exactly one TRANSCRIPT ContextItem, with the second call replaying the
  // first response instead of creating a duplicate.
  describe('createTranscript idempotency (F-09)', () => {
    const buildRedisCacheMock = () => {
      const store = new Map<string, string>();
      return {
        get: vi.fn(async (key: string) => store.get(key) ?? null),
        setex: vi.fn(async (key: string, _ttl: number, value: string) => {
          store.set(key, value);
        }),
        eval: vi.fn(async (_script: string, _numKeys: number, key: string, value: string) => {
          if (store.has(key)) return null;
          store.set(key, value);
          return 'OK';
        }),
        __store: store,
      };
    };

    const buildServiceWithRedis = (redisCache: ReturnType<typeof buildRedisCacheMock>) =>
      new SttInternalService(
        mockJobRepository as any,
        mockContextItemRepository as any,
        mockMediaRepository as any,
        mockAudioRecordingRepository as any,
        mockEventEmitter as any,
        mockClsService as any,
        undefined, // secretsService (optional)
        mockTranscriptSegmentRepository as any,
        redisCache as any,
      );

    it('dedups two duplicate calls sharing an Idempotency-Key — one ContextItem, second replays the first response', async () => {
      const redisCache = buildRedisCacheMock();
      const svc = buildServiceWithRedis(redisCache);

      const contextItem = createMockContextItemEntity({ id: 'idem-ctx-1' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([]);
      mockContextItemRepository.create.mockResolvedValueOnce(contextItem);

      const dto = {
        consultationId: 'consultation-idem-1',
        tenantId: 'tenant-idem-1',
        transcriptText: 'idempotent finalize',
        transcriptionSource: 'streaming' as const,
      };

      const first = await svc.createTranscript(dto, 'consultation-idem-1:session-1');
      expect(first.contextItemId).toBe('idem-ctx-1');
      expect(mockContextItemRepository.create).toHaveBeenCalledTimes(1);

      const second = await svc.createTranscript(dto, 'consultation-idem-1:session-1');
      expect(second.contextItemId).toBe('idem-ctx-1');
      // No second create — the idempotency cache hit replayed the first
      // response without re-running createStreamingTranscriptInner at all.
      expect(mockContextItemRepository.create).toHaveBeenCalledTimes(1);

      const pipelineCalls = mockEventEmitter.emit.mock.calls.filter((c: any[]) => c[0] === 'consultation.transcription.created');
      expect(pipelineCalls).toHaveLength(1);
    });

    it('falls back to a derived tenantId:consultationId:sessionId key when no Idempotency-Key header is supplied', async () => {
      const redisCache = buildRedisCacheMock();
      const svc = buildServiceWithRedis(redisCache);

      const contextItem = createMockContextItemEntity({ id: 'idem-ctx-2' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([]);
      mockContextItemRepository.create.mockResolvedValueOnce(contextItem);

      const dto = {
        consultationId: 'consultation-idem-2',
        tenantId: 'tenant-idem-2',
        transcriptText: 'no header finalize',
        transcriptionSource: 'streaming' as const,
        metadata: { sessionId: 'session-2' },
      };

      const first = await svc.createTranscript(dto as any);
      expect(first.contextItemId).toBe('idem-ctx-2');

      const second = await svc.createTranscript(dto as any);
      expect(second.contextItemId).toBe('idem-ctx-2');
      expect(mockContextItemRepository.create).toHaveBeenCalledTimes(1);
    });

    it('falls through to work() when Redis is unwired (pre-existing findTranscripts guard only)', async () => {
      // No redisCache injected — matches the pre-existing constructor arity.
      const existing = createMockContextItemEntity({ id: 'no-redis-existing' });
      mockContextItemRepository.findTranscripts.mockResolvedValue([existing]);

      const result = await service.createTranscript(
        {
          consultationId: 'consultation-no-redis',
          tenantId: 'tenant-no-redis',
          transcriptText: 'no redis wired',
          transcriptionSource: 'streaming',
        },
        'some-idempotency-key',
      );

      expect(result.contextItemId).toBe('no-redis-existing');
      expect(mockContextItemRepository.create).not.toHaveBeenCalled();
    });
  });
});
