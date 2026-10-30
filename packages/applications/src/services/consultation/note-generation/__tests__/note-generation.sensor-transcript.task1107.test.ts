/**
 * TASK-1107 F5 — the harness sensors (groundedness) judge the note against the consultation's
 * transcript, so a harness start whose caller supplied no `transcriptText` (the async summary,
 * `SUMMARY_REGENERATE`) gathers it at the seam: the transcript segments when the consultation has
 * any, else the legacy TRANSCRIPT items. A WITHHELD item, or a BLOCKED one its hold excluded, never
 * reaches the harness.
 */
import { describe, it, expect, vi } from 'vitest';
import { NoteGenerationService } from '../note-generation.service';
import { GenerationTrigger } from '../types';

const CID = 'consultation-001';
const TENANT = 'tenant-abc';

type Item = {
  id: string;
  type: string;
  content: string | null;
  encryptedContent?: string | null;
  encounterSeq?: number | null;
  segmentSeq?: number | null;
  guardrailStatus?: string | null;
  metaData?: Record<string, unknown> | null;
  createdAt: Date;
};

function seg(id: string, encounterSeq: number, segmentSeq: number, content: string, guardrailStatus = 'CLEAN'): Item {
  return {
    id,
    type: 'TRANSCRIPT_SEGMENT',
    content,
    encounterSeq,
    segmentSeq,
    guardrailStatus,
    createdAt: new Date(2026, 9, 30, 0, encounterSeq, segmentSeq),
  };
}

function world(opts: { segments?: Item[]; transcripts?: Item[]; excludedIds?: string[] }) {
  const gateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  const contextItems = {
    findSegments: vi.fn(async () => opts.segments ?? []),
    findTranscripts: vi.fn(async () => opts.transcripts ?? []),
    decryptContentFromEntity: vi.fn(async () => 'decrypted'),
  };
  const notices = { findAll: vi.fn(async () => [{ itemIds: opts.excludedIds ?? [] }]) };
  const service = new NoteGenerationService(
    { findById: vi.fn(async () => ({ id: CID, tenantId: TENANT, patientId: 'p', metadata: null })) } as never,
    gateway as never,
    { emit: vi.fn() } as never,
    { get: vi.fn(), set: vi.fn(), run: vi.fn() } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    contextItems as never,
    notices as never,
  );
  return { service, gateway, contextItems, notices };
}

const sentText = (gateway: { start: ReturnType<typeof vi.fn> }): unknown =>
  (gateway.start.mock.calls[0]?.[1] as { transcriptText?: unknown }).transcriptText;

describe('NoteGenerationService — sensor transcript (TASK-1107 F5)', () => {
  it('SUMMARY_REGENERATE without transcriptText sends the segments in encounter/segment order, guardrail-excluded items absent', async () => {
    const { service, gateway, notices } = world({
      segments: [
        seg('s3', 2, 1, 'Second visit: BP is better.'),
        seg('s2', 1, 2, 'Started metformin 500 mg.'),
        seg('s1', 1, 1, 'Patient has had a cough for two weeks.'),
        seg('s-withheld', 1, 3, 'WITHHELD TEXT', 'WITHHELD'),
        seg('s-blocked', 1, 4, 'BLOCKED AND EXCLUDED', 'BLOCKED'),
        seg('s-blocked-kept', 1, 5, 'Blocked but not excluded.', 'BLOCKED'),
      ],
      excludedIds: ['s-blocked'],
    });

    await service.generate(GenerationTrigger.SUMMARY_REGENERATE, { consultationId: CID, tenantId: TENANT, userId: 'u' });

    expect(notices.findAll).toHaveBeenCalled();
    expect(sentText(gateway)).toBe(
      ['Patient has had a cough for two weeks.', 'Started metformin 500 mg.', 'Blocked but not excluded.', 'Second visit: BP is better.'].join('\n'),
    );
  });

  it('falls back to the legacy TRANSCRIPT items (attachment-audio and excluded items absent) when the consultation has no segments', async () => {
    const { service, gateway } = world({
      transcripts: [
        { id: 't2', type: 'TRANSCRIPT', content: 'Later legacy text.', createdAt: new Date(2026, 9, 30, 2) },
        { id: 't1', type: 'TRANSCRIPT', content: 'Earlier legacy text.', createdAt: new Date(2026, 9, 30, 1) },
        { id: 'ta', type: 'TRANSCRIPT', content: 'Uploaded audio.', metaData: { origin: 'attachment_audio' }, createdAt: new Date(2026, 9, 30, 3) },
        { id: 'tw', type: 'TRANSCRIPT', content: 'Withheld.', guardrailStatus: 'WITHHELD', createdAt: new Date(2026, 9, 30, 4) },
      ],
    });

    await service.generate(GenerationTrigger.SUMMARY_REGENERATE, { consultationId: CID, tenantId: TENANT });

    expect(sentText(gateway)).toBe('Earlier legacy text.\n\nLater legacy text.');
  });

  it('keeps the transcript the caller supplied and reads nothing', async () => {
    const { service, gateway, contextItems } = world({ segments: [seg('s1', 1, 1, 'ignored')] });

    await service.generate(GenerationTrigger.TRANSCRIPTION_CREATED, { consultationId: CID, tenantId: TENANT, transcriptText: 'From the caller.' });

    expect(sentText(gateway)).toBe('From the caller.');
    expect(contextItems.findSegments).not.toHaveBeenCalled();
  });

  it('a transcript read failure never blocks the start (sent without a transcript)', async () => {
    const { service, gateway, contextItems } = world({});
    contextItems.findSegments.mockRejectedValueOnce(new Error('db down'));

    const decision = await service.generate(GenerationTrigger.SUMMARY_REGENERATE, { consultationId: CID, tenantId: TENANT });

    expect(decision.generator).toBe('harness');
    expect(sentText(gateway)).toBeUndefined();
  });
});
