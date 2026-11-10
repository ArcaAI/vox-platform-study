/** TASK-1171 AC-4 — the attachment audio processor forwards the resolver's PLATFORM_DEFAULTS_OFF to the dispatch. */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { AudioAttachmentProcessor } from '../processors/audio.processor';
import { CONSULTATION, DOCTOR, FakeBlobStorage, makeCls } from './attachment-fakes.task1045';

const SPEC = { agent: { slug: 'asr-default', versionId: 'agent-v-1' } };
const input = {
  consultationId: CONSULTATION,
  attachmentId: 'att-1',
  mediaId: 'media-1',
  bucket: 'b',
  key: 'k.wav',
  mime: 'audio/wav',
  doctorId: DOCTOR,
};

async function run(resolved: Record<string, unknown>) {
  const realtime = { dispatchDramatiqJob: vi.fn(async () => undefined) };
  const processor = new AudioAttachmentProcessor(
    { resolve: vi.fn(async () => ({ spec: SPEC, ...resolved })) } as never,
    { createBatchJob: vi.fn(async () => ({ id: 'job-1' })), failJob: vi.fn() } as never,
    realtime as never,
    new FakeBlobStorage() as never,
    makeCls() as never,
    { assertSpendLimit: vi.fn() } as never,
  );
  await processor.process(input);
  return realtime.dispatchDramatiqJob.mock.calls[0]![0] as Record<string, unknown>;
}

describe('AudioAttachmentProcessor — PLATFORM_DEFAULTS_OFF (TASK-1171)', () => {
  it('forwards platformDefaultsOff: true', async () => {
    expect(await run({ platformDefaultsOff: true })).toMatchObject({ platformDefaultsOff: true });
  });
  it('omits it when the resolver does', async () => {
    expect(await run({})).not.toHaveProperty('platformDefaultsOff');
  });
});
