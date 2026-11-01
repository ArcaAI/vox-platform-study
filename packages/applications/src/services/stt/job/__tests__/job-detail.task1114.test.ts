/**
 * TASK-1114 OD-10 / AC-14 — the admin ASR test detail (`GET admin/audio/transcription-jobs/:id/detail`).
 *
 * The segments and words live in the Transit-encrypted `encryptedResultMetadata` (apps/stt
 * `TranscriptionResult.to_dict()`: `transcript_segments`, `word_timestamps`, `language`,
 * `language_probability`, `duration_seconds`). Masked by default (text null, no words); `reveal`
 * unmasks and is audited. The role gate runs BEFORE the row is read; a foreign row is a 404.
 */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { TranscriptionJobDetailService } from '../transcriptionJob-detail.service';

const TENANT = 'tenant-1';

const METADATA = {
  text: 'Hello there. How are you?',
  language: 'en',
  language_probability: 0.97,
  duration_seconds: 4.2,
  word_timestamps: [
    { word: 'Hello', start_time: 0.1, end_time: 0.5, confidence: 0.99 },
    { word: 'there.', start_time: 0.5, end_time: 0.9, confidence: 0.95 },
    { word: 'How', start_time: 2.0, end_time: 2.2, confidence: 0.9 },
    { word: 'are', start_time: 2.2, end_time: 2.4 },
    { word: 'you?', start_time: 2.4, end_time: 2.8, confidence: 0.88 },
  ],
  transcript_segments: [
    { idx: 0, t0Ms: 0, t1Ms: 1000, speaker: 'SPEAKER_0', text: 'Hello there.' },
    { idx: 1, t0Ms: 2000, t1Ms: 3000, speaker: null, text: 'How are you?' },
  ],
};

const SPEC = {
  agent: { slug: 'asr-en', versionId: 'agent-v1', versionNumber: 1, tenantId: TENANT, source: 'explicit' },
  audioFrontEnd: { vad: { enabled: true }, denoise: { enabled: false, level: 'off' }, diarization: { enabled: true, backend: 'embedding' } },
};

function job(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    tenantId: TENANT,
    status: 'COMPLETED',
    agentVersionId: 'agent-v1',
    resolvedSpec: SPEC,
    servedBy: { chainIndex: -1, source: 'primary', agentSlug: 'asr-en', modelSlug: 'whisper-small', provider: null, engine: 'faster_whisper' },
    queuedAt: new Date('2026-10-31T10:00:00.000Z'),
    startedAt: new Date('2026-10-31T10:00:02.000Z'),
    completedAt: new Date('2026-10-31T10:00:07.500Z'),
    resultWordCount: 5,
    resultCharCount: 25,
    retryCount: 0,
    maxRetries: 3,
    encryptedResultMetadata: Buffer.from('cipher'),
    ...overrides,
  };
}

function build(options: { roles?: string[]; superAdmin?: boolean; row?: unknown; secrets?: boolean; metadata?: unknown; serviceAccount?: boolean } = {}) {
  const row = options.row === undefined ? job() : options.row;
  const repo = {
    findByIdOrNull: vi.fn(async () => row),
    decryptFieldsFromEntity: vi.fn(async () => ({ resultText: METADATA.text, resultMetadata: options.metadata ?? METADATA })),
  };
  const emitter = { emit: vi.fn() };
  const user = { id: 'user-1', roles: options.superAdmin ? ['SUPER_ADMIN'] : ['TENANT_ADMIN'] };
  const serviceAccount = options.serviceAccount ? { id: 'sa-1', tenantId: TENANT } : null;
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? user : key === 'serviceAccount' ? serviceAccount : null)) };
  const roleAssignments = {
    findAll: vi.fn(async () => [{ Roles: (options.roles ?? ['TENANT_ADMIN']).map((name) => ({ name })) }]),
  };
  const secrets = { decrypt: vi.fn() };
  const service = new TranscriptionJobDetailService(
    repo as never,
    emitter as never,
    cls as never,
    roleAssignments as never,
    options.secrets === false ? undefined : (secrets as never),
  );
  return { service, repo, emitter, roleAssignments };
}

describe('TranscriptionJobDetailService.getDetail (TASK-1114 AC-14)', () => {
  it('returns timing, audio flags, language, servedBy and MASKED segments by default (text null, no words)', async () => {
    const { service, emitter } = build();
    const detail = await service.getDetail('job-1', false);

    expect(detail).toMatchObject({
      jobId: 'job-1',
      status: 'COMPLETED',
      agentSlug: 'asr-en',
      agentVersionId: 'agent-v1',
      queueWaitMs: 2000,
      processingMs: 5500,
      audio: { durationSeconds: 4.2, vadApplied: true, denoiseApplied: false, diarizationApplied: true },
      language: { code: 'en', probability: 0.97 },
      wordCount: 5,
      charCount: 25,
      servedBy: { chainIndex: -1, source: 'primary', modelSlug: 'whisper-small', provider: null, engine: 'faster_whisper' },
      retryCount: 0,
      maxRetries: 3,
      masked: true,
      payload: 'present',
    });
    expect(detail.segments).toEqual([
      { start: 0, end: 1, speakerId: 'SPEAKER_0', text: null },
      { start: 2, end: 3, text: null },
    ]);
    // A masked read is not a PHI read: nothing is audited.
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('reveal=true returns the text and per-segment words with confidence, and audits the read', async () => {
    const { service, emitter } = build();
    const detail = await service.getDetail('job-1', true);

    expect(detail.masked).toBe(false);
    expect(detail.segments).toEqual([
      {
        start: 0,
        end: 1,
        speakerId: 'SPEAKER_0',
        text: 'Hello there.',
        words: [
          { word: 'Hello', start: 0.1, end: 0.5, confidence: 0.99 },
          { word: 'there.', start: 0.5, end: 0.9, confidence: 0.95 },
        ],
      },
      {
        start: 2,
        end: 3,
        text: 'How are you?',
        words: [
          { word: 'How', start: 2.0, end: 2.2, confidence: 0.9 },
          { word: 'are', start: 2.2, end: 2.4 },
          { word: 'you?', start: 2.4, end: 2.8, confidence: 0.88 },
        ],
      },
    ]);
    expect(emitter.emit).toHaveBeenCalledTimes(1);
    const [, event] = emitter.emit.mock.calls[0] as [string, Record<string, unknown>];
    expect(event).toMatchObject({ resourceId: 'job-1', forceAuditLog: true, data: { action: 'reveal', jobId: 'job-1' } });
  });

  it('refuses a caller without SUPER_ADMIN / TENANT_ADMIN BEFORE reading the row (403, no row read)', async () => {
    const { service, repo } = build({ roles: ['DOCTOR'] });
    await expect(service.getDetail('job-1', false)).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.findByIdOrNull).not.toHaveBeenCalled();
  });

  it('refuses a service account BEFORE reading the row: the read scope is not the transcript audience (review PHI-1)', async () => {
    const { service, repo } = build({ serviceAccount: true });
    await expect(service.getDetail('job-1', true)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.getDetail('job-1', false)).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.findByIdOrNull).not.toHaveBeenCalled();
  });

  it('admits a SUPER_ADMIN without a tenant role assignment', async () => {
    const { service, roleAssignments } = build({ superAdmin: true, roles: [] });
    await expect(service.getDetail('job-1', false)).resolves.toMatchObject({ jobId: 'job-1' });
    expect(roleAssignments.findAll).not.toHaveBeenCalled();
  });

  it('answers 404 for another tenant’s job and for an unknown one — one answer', async () => {
    await expect(build({ row: job({ tenantId: 'tenant-2' }) }).service.getDetail('job-1', true)).rejects.toBeInstanceOf(NotFoundException);
    await expect(build({ row: null }).service.getDetail('job-1', true)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a job with no result metadata answers segments null and payload absent, and audits nothing on reveal', async () => {
    const { service, repo, emitter } = build({ row: job({ status: 'PROCESSING', completedAt: null, encryptedResultMetadata: null }) });
    const detail = await service.getDetail('job-1', true);
    expect(detail).toMatchObject({ segments: null, payload: 'absent', processingMs: undefined });
    expect(repo.decryptFieldsFromEntity).not.toHaveBeenCalled();
    expect(emitter.emit).not.toHaveBeenCalled();
  });
});
