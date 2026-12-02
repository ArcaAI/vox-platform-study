/**
 * TASK-1100 AC-5 / PB-1 / PB-3 — speaker precedence on the bridge (caption) path.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { firstValueFrom, take } from 'rxjs';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';

const mockXadd = vi.fn().mockResolvedValue('1234567890-0');
const mockXreadgroup = vi.fn().mockResolvedValue(null);
const mockXack = vi.fn().mockResolvedValue(1);
const mockXgroup = vi.fn().mockResolvedValue('OK');
const mockXautoclaim = vi.fn().mockResolvedValue(['0-0', [], []]);
const mockQuit = vi.fn().mockResolvedValue('OK');

function MockRedis() {
  return {
    xadd: vi.fn((...args: unknown[]) => mockXadd(...args)),
    xreadgroup: vi.fn((...args: unknown[]) => mockXreadgroup(...args)),
    xack: vi.fn((...args: unknown[]) => mockXack(...args)),
    xgroup: vi.fn((...args: unknown[]) => mockXgroup(...args)),
    xautoclaim: vi.fn((...args: unknown[]) => mockXautoclaim(...args)),
    quit: vi.fn((...args: unknown[]) => mockQuit(...args)),
    disconnect: vi.fn(),
    on: vi.fn(),
  };
}

vi.mock('ioredis', () => ({ default: MockRedis }));

/* eslint-disable @typescript-eslint/no-explicit-any */
const configService = () =>
  ({
    isRedisConfigured: vi.fn().mockReturnValue(true),
    getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: undefined })),
  }) as any;

/** One `stt:result` entry as the STT worker publishes it: a flat field array. */
const resultEntry = (fields: string[]) => [['stt:result:s-echo', [['1-0', fields]]]];

const FINAL_SEGMENT = ['text', 'good morning', 'start_time', '0.5', 'end_time', '1.2', 'is_final', '1'];

const DIARIZED_FINAL = [...FINAL_SEGMENT, 'speaker_id', 'Speaker 1'];
const spansOf = (value: Record<string, unknown>) => (startTime: number, endTime: number) => [{ from: startTime, to: endTime, value }];

describe('TASK-1100 AC-5 — the caption path: declared role > declared label > diarizer > none', () => {
  let service: StreamingAudioBridgeService;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockXreadgroup.mockReset().mockResolvedValue(null);
    mockXautoclaim.mockReset().mockResolvedValue(['0-0', [], []]);
    mockXgroup.mockReset().mockResolvedValue('OK');
    mockXack.mockReset().mockResolvedValue(1);
    mockQuit.mockReset().mockResolvedValue('OK');
    service = new StreamingAudioBridgeService(configService());
    await service.connect();
  });

  afterEach(async () => {
    await service.disconnect();
  });

  const first = async (options: Parameters<StreamingAudioBridgeService['subscribeToResults']>[1], fields = DIARIZED_FINAL) => {
    mockXreadgroup.mockResolvedValueOnce(resultEntry(fields)).mockResolvedValue(null);
    return (await firstValueFrom(service.subscribeToResults('s-1100', options).pipe(take(1)))) as Record<string, unknown>;
  };

  it('an UNGROUPED session: a declared speaker_label beats the diarizer’s "Speaker 1" (PB-3); the raw id stays', async () => {
    const result = await first({ sessionEcho: { metadataSpans: spansOf({ mic_id: 'm0', speaker_label: 'Doctor' }) } });
    expect(result.speakerLabel).toBe('Doctor');
    expect(result.speakerId).toBe('Speaker 1');
    expect(result).not.toHaveProperty('speakerRole');
  });

  it('a declared speaker_role (PB-1) beats the label and rides the wire as speakerRole', async () => {
    const result = await first({ sessionEcho: { metadataSpans: spansOf({ speaker_role: 'ATTENDANT', speaker_label: 'Mic B' }) } });
    expect(result.speakerLabel).toBe('Attendant');
    expect(result.speakerRole).toBe('ATTENDANT');
  });

  it('a member session’s declared speakerRole applies, with the tenant display labels the subscriber supplies', async () => {
    const result = await first({
      sessionEcho: { speakerRole: 'CLINICIAN' },
      speakerRoleDisplayLabels: { CLINICIAN: 'Dr', PATIENT: 'Patient', ATTENDANT: 'Nurse', OTHER: 'Speaker' },
    });
    expect(result.speakerLabel).toBe('Dr');
    expect(result.speakerRole).toBe('CLINICIAN');
  });

  it('an unknown declared role is ignored: the diarizer label stands', async () => {
    const result = await first({ sessionEcho: { metadataSpans: spansOf({ speaker_role: 'NURSE' }) } });
    expect(result.speakerLabel).toBe('Speaker 1');
    expect(result).not.toHaveProperty('speakerRole');
  });

  it('no declaration: the diarizer label, byte-identical to before', async () => {
    const result = await first(undefined);
    expect(result).toEqual({
      type: 'transcript',
      text: 'good morning',
      startTime: 0.5,
      endTime: 1.2,
      isFinal: true,
      speakerId: 'Speaker 1',
      speakerLabel: 'Speaker 1',
    });
  });
});
