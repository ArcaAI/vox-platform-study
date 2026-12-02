/**
 * TASK-1184 W5b: STT session keys are `stt:{<sid>}:audio|result|control` (Cluster hash tag);
 * the key literals below were updated from the pre-W5b `stt:<kind>:<sid>` names.
 *
 * StreamingAudioBridgeService Unit Tests
 *
 * Tests the Redis Streams bridge that forwards audio between the API Gateway
 * and STT:
 * - Audio frame writing (XADD to stt:audio:{sessionId})
 * - Control command writing (XADD to stt:control:{sessionId})
 * - Result subscription (XREAD from stt:result:{sessionId})
 * - Connection lifecycle (connect / disconnect / onModuleDestroy)
 * - Error handling and edge cases
 *
 * Testing Strategy:
 * - Mock ioredis with vi.mock() — no real Redis needed
 * - Direct instantiation with mocked IConfigService
 * - Verify XADD/XREAD call arguments match the protocol contract
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { firstValueFrom, toArray, take, lastValueFrom } from 'rxjs';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';

// ---------------------------------------------------------------------------
// Mock ioredis
// ---------------------------------------------------------------------------

const mockXadd = vi.fn().mockResolvedValue('1234567890-0');
// The result reader now uses a Redis consumer group.
const mockXreadgroup = vi.fn().mockResolvedValue(null);
const mockXack = vi.fn().mockResolvedValue(1);
const mockXgroup = vi.fn().mockResolvedValue('OK');
const mockXautoclaim = vi.fn().mockResolvedValue(['0-0', [], []]);
const mockQuit = vi.fn().mockResolvedValue('OK');

/**
 * Every `new Redis()` call is recorded here with
 * per-instance spies (delegating to the shared fns above, so the aggregate
 * assertions of older tests keep working). This lets tests assert WHICH
 * connection issued an XREADGROUP — the structural property behind the
 * per-subscriber-reader fix.
 */
interface MockRedisInstance {
  xadd: ReturnType<typeof vi.fn>;
  xreadgroup: ReturnType<typeof vi.fn>;
  xack: ReturnType<typeof vi.fn>;
  xgroup: ReturnType<typeof vi.fn>;
  xautoclaim: ReturnType<typeof vi.fn>;
  quit: ReturnType<typeof vi.fn>;
  // Disconnect() forcibly drops the reader connection on
  // unsubscribe; M3 — on() registers writer health listeners.
  disconnect: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
}

const mockRedisInstances: MockRedisInstance[] = [];

/**
 * Create a mock Redis constructor that returns an object with our mock methods.
 * We need a real constructor function (not an arrow function) so `new Redis()`
 * works correctly in both threads and forks pool modes.
 */
function MockRedis() {
  const instance: MockRedisInstance = {
    xadd: vi.fn((...args: unknown[]) => mockXadd(...args)),
    xreadgroup: vi.fn((...args: unknown[]) => mockXreadgroup(...args)),
    xack: vi.fn((...args: unknown[]) => mockXack(...args)),
    xgroup: vi.fn((...args: unknown[]) => mockXgroup(...args)),
    xautoclaim: vi.fn((...args: unknown[]) => mockXautoclaim(...args)),
    quit: vi.fn((...args: unknown[]) => mockQuit(...args)),
    disconnect: vi.fn(),
    on: vi.fn(),
  };
  mockRedisInstances.push(instance);
  return instance;
}

vi.mock('ioredis', () => {
  return {
    default: MockRedis,
  };
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockConfigService(configured = true) {
  return {
    isRedisConfigured: vi.fn().mockReturnValue(configured),
    getRedisConnectionSpec: vi.fn().mockReturnValue(
      standaloneRedisSpec({
        host: 'localhost',
        port: 6379,
        password: undefined,
      }),
    ),
  } as any;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('StreamingAudioBridgeService', () => {
  let service: StreamingAudioBridgeService;
  let configService: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedisInstances.length = 0;
    configService = createMockConfigService();
    service = new StreamingAudioBridgeService(configService);
  });

  afterEach(async () => {
    await service.disconnect();
  });

  // ===================================================================
  // Connection management
  // ===================================================================

  describe('connect()', () => {
    it('should create writer and reader Redis clients (writeAudioFrame works after connect)', async () => {
      await service.connect();

      // If connect worked, writeAudioFrame should not throw "not connected"
      await service.writeAudioFrame('s-1', 1, Buffer.alloc(0));
      expect(mockXadd).toHaveBeenCalled();
    });

    it('should be idempotent — second call is a no-op', async () => {
      await service.connect();
      await service.connect();

      // Still works — only one set of connections created
      await service.writeAudioFrame('s-1', 1, Buffer.alloc(0));
      expect(mockXadd).toHaveBeenCalledTimes(1);
    });

    it('should skip connection when Redis is not configured', async () => {
      const unconfigured = createMockConfigService(false);
      const svc = new StreamingAudioBridgeService(unconfigured);

      await svc.connect();

      expect(unconfigured.getRedisConnectionSpec).not.toHaveBeenCalled();
      // Should still be "not connected"
      await expect(svc.writeAudioFrame('s-1', 1, Buffer.from('test'))).rejects.toThrow('Audio bridge not connected');
    });

    it('should skip connection when configService is undefined', async () => {
      const svc = new StreamingAudioBridgeService(undefined);

      await svc.connect();

      // Should not throw, just silently skip
      await expect(svc.writeAudioFrame('s-1', 1, Buffer.from('test'))).rejects.toThrow('Audio bridge not connected');
    });

    it('should read the Redis connection spec when Redis is configured', async () => {
      await service.connect();

      expect(configService.isRedisConfigured).toHaveBeenCalled();
      expect(configService.getRedisConnectionSpec).toHaveBeenCalled();
    });
  });

  describe('disconnect()', () => {
    it('should quit both Redis clients', async () => {
      await service.connect();
      await service.disconnect();

      expect(mockQuit).toHaveBeenCalledTimes(2);
    });

    it('should abort all active subscriptions', async () => {
      await service.connect();

      // Start a subscription (it will try to XREAD in background)
      const obs = service.subscribeToResults('s-1');
      const sub = obs.subscribe({ next: () => {} });

      await service.disconnect();

      // After disconnect, subscription should be cleaned up
      sub.unsubscribe();
    });

    it('should be safe to call when not connected', async () => {
      // Should not throw
      await service.disconnect();
      expect(mockQuit).not.toHaveBeenCalled();
    });

    it('should handle quit() errors gracefully', async () => {
      mockQuit.mockRejectedValueOnce(new Error('Connection lost'));
      mockQuit.mockRejectedValueOnce(new Error('Connection lost'));

      await service.connect();
      // Should not throw
      await service.disconnect();
    });
  });

  describe('onModuleDestroy()', () => {
    it('should call disconnect()', async () => {
      await service.connect();
      await service.onModuleDestroy();

      expect(mockQuit).toHaveBeenCalledTimes(2);
    });
  });

  // ===================================================================
  // writeAudioFrame
  // ===================================================================

  describe('writeAudioFrame()', () => {
    beforeEach(async () => {
      await service.connect();
    });

    it('should XADD to stt:audio:{sessionId}', async () => {
      const buffer = Buffer.from('pcm-audio-data');
      await service.writeAudioFrame('session-abc', 1, buffer);

      expect(mockXadd).toHaveBeenCalledWith(
        'stt:{session-abc}:audio',
        'MAXLEN',
        '~',
        '10000',
        '*',
        'seq',
        '1',
        'sr',
        '16000',
        'enc',
        'pcm_s16le',
        'ch',
        '1',
        'data',
        buffer,
        'final',
        '0',
        'ts',
        expect.any(String),
      );
    });

    it('should use default sampleRate=16000 and encoding=pcm_s16le', async () => {
      await service.writeAudioFrame('s-1', 0, Buffer.alloc(0));

      expect(mockXadd).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'seq',
        '0',
        'sr',
        '16000',
        'enc',
        'pcm_s16le',
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    });

    it('should forward custom sampleRate', async () => {
      await service.writeAudioFrame('s-1', 1, Buffer.alloc(0), 44100);

      expect(mockXadd).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'seq',
        '1',
        'sr',
        '44100',
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    });

    it('should forward custom encoding', async () => {
      await service.writeAudioFrame('s-1', 1, Buffer.alloc(0), 16000, 'opus');

      expect(mockXadd).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'enc',
        'opus',
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    });

    it('should set final=1 when isFinal is true', async () => {
      await service.writeAudioFrame('s-1', 99, Buffer.alloc(0), 16000, 'pcm_s16le', true);

      expect(mockXadd).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'final',
        '1',
        expect.anything(),
        expect.anything(),
      );
    });

    it('should set final=0 when isFinal is false', async () => {
      await service.writeAudioFrame('s-1', 1, Buffer.alloc(0), 16000, 'pcm_s16le', false);

      expect(mockXadd).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'final',
        '0',
        expect.anything(),
        expect.anything(),
      );
    });

    it('should include a timestamp field', async () => {
      const before = Date.now() / 1000;
      await service.writeAudioFrame('s-1', 1, Buffer.alloc(0));
      const after = Date.now() / 1000;

      // Find the 'ts' key in the XADD args and get the next arg (value)
      const args = mockXadd.mock.calls[0];
      const tsIndex = args.indexOf('ts');
      expect(tsIndex).toBeGreaterThan(-1);
      const ts = parseFloat(args[tsIndex + 1]);
      expect(ts).toBeGreaterThanOrEqual(before);
      expect(ts).toBeLessThanOrEqual(after);
    });

    it('should cap stream at ~10000 entries via MAXLEN', async () => {
      await service.writeAudioFrame('s-1', 1, Buffer.alloc(0));

      const args = mockXadd.mock.calls[0];
      expect(args[1]).toBe('MAXLEN');
      expect(args[2]).toBe('~');
      expect(args[3]).toBe('10000');
    });

    it('should throw when not connected', async () => {
      const svc = new StreamingAudioBridgeService(configService);

      await expect(svc.writeAudioFrame('s-1', 1, Buffer.from('data'))).rejects.toThrow('Audio bridge not connected');
    });

    it('should propagate XADD errors', async () => {
      mockXadd.mockRejectedValueOnce(new Error('READONLY'));

      await expect(service.writeAudioFrame('s-1', 1, Buffer.from('data'))).rejects.toThrow('READONLY');
    });

    it('should use auto-generated entry ID (*)', async () => {
      await service.writeAudioFrame('s-1', 1, Buffer.alloc(0));

      const args = mockXadd.mock.calls[0];
      expect(args[4]).toBe('*');
    });

    it('should stringify seq number', async () => {
      await service.writeAudioFrame('s-1', 42, Buffer.alloc(0));

      expect(mockXadd).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        'seq',
        '42',
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    });
  });

  // ===================================================================
  // writeControlCommand
  // ===================================================================

  describe('writeControlCommand()', () => {
    beforeEach(async () => {
      await service.connect();
    });

    it('should XADD finalize command to stt:control:{sessionId}', async () => {
      await service.writeControlCommand('session-xyz', 'finalize');

      expect(mockXadd).toHaveBeenCalledWith('stt:{session-xyz}:control', '*', 'action', 'finalize');
    });

    it('should XADD pause command', async () => {
      await service.writeControlCommand('s-1', 'pause');

      expect(mockXadd).toHaveBeenCalledWith('stt:{s-1}:control', '*', 'action', 'pause');
    });

    it('should XADD resume command', async () => {
      await service.writeControlCommand('s-1', 'resume');

      expect(mockXadd).toHaveBeenCalledWith('stt:{s-1}:control', '*', 'action', 'resume');
    });

    it('should XADD cancel command', async () => {
      await service.writeControlCommand('s-1', 'cancel');

      expect(mockXadd).toHaveBeenCalledWith('stt:{s-1}:control', '*', 'action', 'cancel');
    });

    it('should throw when not connected', async () => {
      const svc = new StreamingAudioBridgeService(configService);

      await expect(svc.writeControlCommand('s-1', 'finalize')).rejects.toThrow('Audio bridge not connected');
    });

    it('should propagate XADD errors', async () => {
      mockXadd.mockRejectedValueOnce(new Error('NOSCRIPT'));

      await expect(service.writeControlCommand('s-1', 'finalize')).rejects.toThrow('NOSCRIPT');
    });
  });

  // ===================================================================
  // subscribeToResults
  // ===================================================================

  describe('subscribeToResults()', () => {
    beforeEach(async () => {
      await service.connect();
    });

    it('should return an Observable', () => {
      const obs = service.subscribeToResults('s-1');
      expect(obs.subscribe).toBeTypeOf('function');
    });

    it('should emit parsed transcript segments', async () => {
      // Simulate XREAD returning a transcript entry
      mockXreadgroup
        .mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['text', 'hello world', 'start_time', '0.5', 'end_time', '1.2', 'is_final', '1']]]]])
        // Then return null to let the loop continue, then abort
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result).toEqual({
        type: 'transcript',
        text: 'hello world',
        startTime: 0.5,
        endTime: 1.2,
        isFinal: true,
      });
    });

    it('surfaces the wire `language` as camelCase detectedLanguage (Sarvam/OpenAI)', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          ['stt:{s-1}:result', [['1-0', ['text', 'ഒരു', 'start_time', '0', 'end_time', '1', 'is_final', '1', 'language', 'ml-IN']]]],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = (await firstValueFrom(obs.pipe(take(1)))) as { detectedLanguage?: string };

      expect(result.detectedLanguage).toBe('ml-IN');
    });

    it('omits detectedLanguage when the wire has no language (engine did not detect one)', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['text', 'hi', 'start_time', '0', 'end_time', '1', 'is_final', '1']]]]])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect('detectedLanguage' in result).toBe(false);
    });

    // TASK-1006 — an STT that still stamps a per-segment `pipeline_id` is NOT relayed: the
    // session runs on its resolved spec, and there is no pipeline for a client to label.
    it('never relays a wire `pipeline_id` (the pipeline stack is retired)', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          ['stt:{s-1}:result', [['1-0', ['text', 'hi', 'start_time', '0', 'end_time', '1', 'is_final', '1', 'pipeline_id', 'sarvam_transcription']]]],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect('pipelineId' in result).toBe(false);
    });

    it('omits pipelineId when the wire has no pipeline_id (older stt worker unchanged)', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['text', 'hi', 'start_time', '0', 'end_time', '1', 'is_final', '1']]]]])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect('pipelineId' in result).toBe(false);
    });

    it('the transcript projection stays an allow-list — a novel upstream field is still dropped', async () => {
      // The result stream is PHI-bearing; forwarding pipelineId must never
      // become a blind spread of whatever a future publisher adds.
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              [
                '1-0',
                [
                  'text',
                  'hi',
                  'start_time',
                  '0',
                  'end_time',
                  '1',
                  'is_final',
                  '1',
                  'pipeline_id',
                  'sarvam_transcription',
                  'patient_note',
                  'should never reach the browser',
                ],
              ],
            ],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result).not.toHaveProperty('patient_note');
    });

    it('should emit a provider_switched status result (non-terminal) so the swap reaches the client', async () => {
      // apps/stt publishes an ASR-engine swap as a `status`/`provider_switched`
      // result. Previously the bridge swallowed every non-terminal
      // status; it must now relay this one on the existing status frame.
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              [
                '1-0',
                [
                  'type',
                  'status',
                  'status',
                  'provider_switched',
                  'from_pipeline',
                  'azure_speech_transcription',
                  'to_pipeline',
                  'sarvam_transcription',
                  'reason',
                  'auto',
                  'utterance_index',
                  '4',
                ],
              ],
            ],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result).toEqual({
        type: 'status',
        status: 'provider_switched',
        from_pipeline: 'azure_speech_transcription',
        to_pipeline: 'sarvam_transcription',
        reason: 'auto',
        utterance_index: 4,
      });
    });

    // -------------------------------------------------------------------------
    // `active` / `is_fallback` must reach the client.
    //
    // apps/stt has always published both (`redis_streams.py` publish_switch);
    // this projection dropped them, so the compat gateway's `isFallback` branch
    // was unreachable and the SDK fell back to "absent ⇒ isFallback = true".
    // That guess is right for primary→fallback and WRONG for every switch back,
    // which is why a session that returned to the selected pipeline still read
    // as "on the tenant default" forever.
    //
    // The wire carries '1'/'0' strings; the DTO (and every consumer) is typed
    // `boolean`. Relaying the raw string would be worse than dropping it — '0'
    // is truthy in JS, so the primary direction would still latch as fallback.
    // -------------------------------------------------------------------------
    const switchEntry = (fields: string[]) => [['stt:{s-1}:result', [['1-0', ['type', 'status', 'status', 'provider_switched', ...fields]]]]];

    it('relays active + is_fallback for a switch TO the fallback', async () => {
      mockXreadgroup
        .mockResolvedValueOnce(switchEntry(['to_pipeline', 'sarvam_transcription', 'active', 'fallback', 'is_fallback', '1']))
        .mockResolvedValue(null);

      const result = await firstValueFrom(service.subscribeToResults('s-1').pipe(take(1)));

      expect(result).toMatchObject({ status: 'provider_switched', active: 'fallback', is_fallback: true });
    });

    it('relays active + is_fallback for a switch BACK to the primary — as a real boolean false', async () => {
      mockXreadgroup
        .mockResolvedValueOnce(switchEntry(['to_pipeline', 'arcaai_ml_en', 'active', 'primary', 'is_fallback', '0']))
        .mockResolvedValue(null);

      const result = await firstValueFrom(service.subscribeToResults('s-1').pipe(take(1)));

      expect(result).toMatchObject({ status: 'provider_switched', active: 'primary', is_fallback: false });
      // Not the string '0' — see the block comment above.
      expect((result as { is_fallback?: unknown }).is_fallback).not.toBe('0');
    });

    it('omits both fields for a pre-586 backend that publishes neither', async () => {
      mockXreadgroup.mockResolvedValueOnce(switchEntry(['to_pipeline', 'sarvam_transcription', 'reason', 'auto'])).mockResolvedValue(null);

      const result = await firstValueFrom(service.subscribeToResults('s-1').pipe(take(1)));

      expect(result).not.toHaveProperty('active');
      expect(result).not.toHaveProperty('is_fallback');
    });

    // TASK-1004 — the re-resolved language receipt rides a `provider_switched` entry as a JSON
    // STRING (`language_resolution`); the client frame carries it parsed and camelCased, and a
    // malformed one is dropped rather than relayed raw.
    it('projects language_resolution (JSON string) onto the status frame as camelCase languageResolution', async () => {
      const receipt = {
        requested_mode: 'ml-en',
        source: 'request',
        applied_mode: 'ml-en',
        engine: 'SARVAM',
        provider: 'sarvam',
        params: { language: 'ml', code_switching: true, streaming_english_gloss: false, primed: false },
        degraded: false,
        reason: 'fallback_engine_switch',
      };
      mockXreadgroup
        .mockResolvedValueOnce(switchEntry(['active', 'fallback', 'is_fallback', '1', 'language_resolution', JSON.stringify(receipt)]))
        .mockResolvedValue(null);

      const result = await firstValueFrom(service.subscribeToResults('s-1').pipe(take(1)));

      expect(result).toMatchObject({
        status: 'provider_switched',
        languageResolution: {
          requestedMode: 'ml-en',
          source: 'request',
          appliedMode: 'ml-en',
          engine: 'SARVAM',
          provider: 'sarvam',
          params: { language: 'ml', codeSwitching: true, streamingEnglishGloss: false, primed: false },
          degraded: false,
          reason: 'fallback_engine_switch',
        },
      });
      expect(result).not.toHaveProperty('language_resolution');
    });

    it('drops a malformed language_resolution instead of relaying it', async () => {
      mockXreadgroup.mockResolvedValueOnce(switchEntry(['active', 'fallback', 'language_resolution', '{nope'])).mockResolvedValue(null);

      const result = await firstValueFrom(service.subscribeToResults('s-1').pipe(take(1)));

      expect(result).not.toHaveProperty('languageResolution');
      expect(result).not.toHaveProperty('language_resolution');
    });

    it('stays an allow-list — a novel upstream status field is still dropped', async () => {
      // The result stream is PHI-bearing; widening it must never become a
      // blind spread of whatever a future publisher adds.
      mockXreadgroup
        .mockResolvedValueOnce(switchEntry(['active', 'fallback', 'is_fallback', '1', 'patient_note', 'should never reach the browser']))
        .mockResolvedValue(null);

      const result = await firstValueFrom(service.subscribeToResults('s-1').pipe(take(1)));

      expect(result).not.toHaveProperty('patient_note');
    });

    it('should map speaker metadata AND derive a canonical speakerLabel when present', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              [
                '1-0',
                [
                  'text',
                  'hello world',
                  'speaker_id',
                  'Speaker 0',
                  'speaker_confidence',
                  '0.87',
                  'start_time',
                  '0.5',
                  'end_time',
                  '1.2',
                  'is_final',
                  '1',
                ],
              ],
            ],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      // The bridge is the SINGLE canonical id→label mapping seam: it carries
      // the raw `speakerId` AND derives the human-readable `speakerLabel` once,
      // so no downstream consumer (vox/admin) re-derives its own.
      expect(result).toEqual({
        type: 'transcript',
        text: 'hello world',
        speakerId: 'Speaker 0',
        speakerLabel: 'Speaker 0',
        speakerConfidence: 0.87,
        startTime: 0.5,
        endTime: 1.2,
        isFinal: true,
      });
    });

    it('should derive a neutral speakerLabel for the stt "unknown" sentinel', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              [
                '1-0',
                [
                  'text',
                  'who said this',
                  'speaker_id',
                  'unknown',
                  'speaker_confidence',
                  '0.0',
                  'start_time',
                  '3.0',
                  'end_time',
                  '3.9',
                  'is_final',
                  '1',
                ],
              ],
            ],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      // "unknown" is stt's no-confident-match sentinel — the clinician
      // must see a neutral placeholder, never the raw magic string.
      expect(result).toMatchObject({ speakerId: 'unknown', speakerLabel: 'Unknown speaker' });
    });

    it('should map english_text when code-switch translation is present', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              [
                '1-0',
                [
                  'text',
                  'வில் நாட் கால விலிக்கில்லா தீரித்து விலிக்கியும்',
                  'english_text',
                  'Will not call ...',
                  'start_time',
                  '74.784',
                  'end_time',
                  '82.88',
                  'is_final',
                  '1',
                ],
              ],
            ],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result).toEqual({
        type: 'transcript',
        text: 'வில் நாட் கால விலிக்கில்லா தீரித்து விலிக்கியும்',
        englishText: 'Will not call ...',
        startTime: 74.784,
        endTime: 82.88,
        isFinal: true,
      });
    });

    // Additive stable_chars relay (committed-prefix length
    // emitted by stt on partial results). Absent field must leave the
    // message exactly as today.
    it('maps stable_chars to stableChars when present', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [['1-0', ['text', 'hello tentative tail', 'stable_chars', '5', 'start_time', '0', 'end_time', '1.5', 'is_final', '0']]],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result.stableChars).toBe(5);
      expect(result.isFinal).toBe(false);
    });

    it('omits stableChars when stable_chars is absent (older stt unchanged)', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['text', 'plain partial', 'start_time', '0', 'end_time', '1', 'is_final', '0']]]]])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect('stableChars' in result).toBe(false);
    });

    it('omits stableChars when stable_chars is not a valid non-negative integer', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [['1-0', ['text', 'junk field', 'stable_chars', 'not-a-number', 'start_time', '0', 'end_time', '1', 'is_final', '0']]],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect('stableChars' in result).toBe(false);
    });

    // Utterance_index + type ('segment'|'gloss')
    // are additive wire fields; gloss results carry the final's
    // utterance_index plus english_text.
    it('maps a gloss result (type/utterance_index/english_text) onto the transcript message', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              [
                '1-0',
                [
                  'type',
                  'gloss',
                  'text',
                  'xin chào',
                  'english_text',
                  'hello',
                  'utterance_index',
                  '3',
                  'start_time',
                  '0',
                  'end_time',
                  '1.5',
                  'is_final',
                  '1',
                ],
              ],
            ],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result).toEqual({
        type: 'transcript',
        text: 'xin chào',
        englishText: 'hello',
        utteranceIndex: 3,
        resultType: 'gloss',
        startTime: 0,
        endTime: 1.5,
        isFinal: true,
      });
    });

    it('maps type=segment and utterance_index on ordinary partials', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [['1-0', ['type', 'segment', 'text', 'partial words', 'utterance_index', '0', 'start_time', '0', 'end_time', '0.8', 'is_final', '0']]],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result.resultType).toBe('segment');
      expect(result.utteranceIndex).toBe(0);
    });

    it('omits utteranceIndex and resultType when the wire fields are absent (older stt unchanged)', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['text', 'legacy entry', 'start_time', '0', 'end_time', '1', 'is_final', '1']]]]])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect('utteranceIndex' in result).toBe(false);
      expect('resultType' in result).toBe(false);
    });

    it('ignores malformed utterance_index and unknown type values', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              [
                '1-0',
                [
                  'type',
                  'banana',
                  'text',
                  'junk wire fields',
                  'utterance_index',
                  'not-a-number',
                  'start_time',
                  '0',
                  'end_time',
                  '1',
                  'is_final',
                  '0',
                ],
              ],
            ],
          ],
        ])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect('utteranceIndex' in result).toBe(false);
      expect('resultType' in result).toBe(false);
    });

    it('should handle isFinal=0 as false', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['text', 'partial', 'start_time', '0', 'end_time', '0.5', 'is_final', '0']]]]])
        .mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result.isFinal).toBe(false);
    });

    it('should handle missing fields with defaults', async () => {
      mockXreadgroup.mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['is_final', '1']]]]]).mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const result = await firstValueFrom(obs.pipe(take(1)));

      expect(result.text).toBe('');
      expect(result.startTime).toBe(0);
      expect(result.endTime).toBe(0);
    });

    it('should complete when status=closed is received', async () => {
      mockXreadgroup.mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['type', 'status', 'status', 'closed']]]]]);

      const obs = service.subscribeToResults('s-1');
      const results = await lastValueFrom(obs.pipe(toArray()));

      // No transcript segments emitted, just completed
      expect(results).toHaveLength(0);
    });

    // stt publishes the tail FINAL *after* `finalizing` (result order:
    // finalizing → FINAL → closed). `finalizing` is a PROGRESS marker, NOT a
    // terminal status — completing on it orphans that tail final (partials
    // relay, but the closing utterance is silently dropped). Only closed /
    // cancelled end the stream.
    it('RELAYS status=finalizing without completing — the tail final published after it still arrives', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              ['1-0', ['type', 'status', 'status', 'finalizing']],
              ['2-0', ['text', 'the closing utterance', 'start_time', '5', 'end_time', '7', 'is_final', '1']],
            ],
          ],
        ])
        .mockResolvedValueOnce([['stt:{s-1}:result', [['3-0', ['type', 'status', 'status', 'closed']]]]]);

      const obs = service.subscribeToResults('s-1');
      const results = await lastValueFrom(obs.pipe(toArray()));

      // `finalizing` is relayed as an ordinary NON-terminal status frame
      // (the SDK's stop-drain quiet window opens on it),
      // the tail final still relays AFTER it, and the stream completes only on
      // the following `closed`.
      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ type: 'status', status: 'finalizing' });
      expect(results[1].text).toBe('the closing utterance');
      expect(results[1].isFinal).toBe(true);
    });

    it('should complete when status=cancelled is received', async () => {
      mockXreadgroup.mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['type', 'status', 'status', 'cancelled']]]]]);

      const obs = service.subscribeToResults('s-1');
      const results = await lastValueFrom(obs.pipe(toArray()));

      expect(results).toHaveLength(0);
    });

    // Default-forward, NOT an allow-list: a status nobody thought to enumerate
    // must still reach the client (the Phase-F bug class that made
    // `finalizing` inert). Unknown statuses are relayed and stay non-terminal.
    it('forwards an UNKNOWN non-terminal status by default (no allow-list) and keeps reading', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              ['1-0', ['type', 'status', 'status', 'processing']],
              ['2-0', ['text', 'hello', 'start_time', '0', 'end_time', '1', 'is_final', '1']],
            ],
          ],
        ])
        .mockResolvedValueOnce([['stt:{s-1}:result', [['3-0', ['type', 'status', 'status', 'closed']]]]]);

      const obs = service.subscribeToResults('s-1');
      const results = await lastValueFrom(obs.pipe(toArray()));

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ type: 'status', status: 'processing' });
      expect(results[1].text).toBe('hello');
    });

    // A status entry with no `status` field is malformed — the SDK's
    // `isValidStatus` guard would drop it anyway, so never put it on the wire.
    it('drops a malformed status entry with an empty/absent status field', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          [
            'stt:{s-1}:result',
            [
              ['1-0', ['type', 'status', 'status', '']],
              ['2-0', ['type', 'status']],
              ['3-0', ['text', 'hello', 'start_time', '0', 'end_time', '1', 'is_final', '1']],
            ],
          ],
        ])
        .mockResolvedValueOnce([['stt:{s-1}:result', [['4-0', ['type', 'status', 'status', 'closed']]]]]);

      const obs = service.subscribeToResults('s-1');
      const results = await lastValueFrom(obs.pipe(toArray()));

      expect(results).toHaveLength(1);
      expect(results[0].text).toBe('hello');
    });

    // Terminal statuses keep the pre-existing contract: they complete the
    // stream and are NEVER emitted (the WS gateway synthesizes its own closing
    // frame in `complete:`, so relaying them would double-send `closed`).
    it('does NOT emit terminal statuses — closed/cancelled only complete the stream', async () => {
      for (const terminal of ['closed', 'cancelled']) {
        mockXreadgroup.mockReset();
        mockXreadgroup.mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['type', 'status', 'status', terminal]]]]]).mockResolvedValue(null);

        const results = await lastValueFrom(service.subscribeToResults('s-1').pipe(toArray()));
        expect(results).toHaveLength(0);
      }
    });

    // The reader is a CONSUMER GROUP now. It creates the
    // group (MKSTREAM) and reads via XREADGROUP; it NEVER re-reads the whole
    // stream from '0-0' (the old duplicate-flood bug). BLOCK stays 500ms
    // so an unsubscribe/abort is honored within ≤500ms.
    it('creates a consumer group and reads via XREADGROUP — never XREAD from 0-0', async () => {
      mockXreadgroup.mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const sub = obs.subscribe({ next: () => {} });

      await vi.waitFor(() => {
        expect(mockXgroup).toHaveBeenCalled();
        expect(mockXreadgroup).toHaveBeenCalled();
      });

      // Group created (MKSTREAM) at '0' on the per-session result stream.
      expect(mockXgroup).toHaveBeenCalledWith('CREATE', 'stt:{s-1}:result', expect.any(String), '0', 'MKSTREAM');

      // First read drains our own pending (PEL, id '0'); COUNT before BLOCK.
      expect(mockXreadgroup).toHaveBeenCalledWith(
        'GROUP',
        expect.stringContaining('stt-bridge'),
        expect.stringContaining('reader-'),
        'COUNT',
        100,
        'BLOCK',
        500,
        'STREAMS',
        'stt:{s-1}:result',
        '0',
      );
      // The bug is gone: no read ever seeds from the legacy '0-0' full re-read.
      const reReadsFromZero = mockXreadgroup.mock.calls.some((c) => c[c.length - 1] === '0-0');
      expect(reReadsFromZero).toBe(false);

      sub.unsubscribe();
    });

    it('advances via the group cursor: reads live (">") after the PEL and XACKs processed results', async () => {
      mockXreadgroup
        .mockResolvedValueOnce([
          // PEL drain (id '0') delivers one buffered result …
          ['stt:{s-1}:result', [['100-1', ['text', 'first', 'start_time', '0', 'end_time', '1', 'is_final', '1']]]],
        ])
        .mockResolvedValueOnce(null) // … PEL now empty → switch to '>'
        .mockResolvedValueOnce([['stt:{s-1}:result', [['200-1', ['type', 'status', 'status', 'closed']]]]]);

      const obs = service.subscribeToResults('s-1');
      await lastValueFrom(obs.pipe(toArray()));

      // At-least-once: the processed entry is XACK'd (the group cursor —
      // Redis-owned — is the persisted seed, replacing per-read lastId).
      expect(mockXack).toHaveBeenCalledWith('stt:{s-1}:result', expect.any(String), '100-1');
      // Subsequent reads are LIVE ('>'), not a per-entry id re-read.
      expect(mockXreadgroup).toHaveBeenCalledWith(
        'GROUP',
        expect.any(String),
        expect.any(String),
        'COUNT',
        100,
        'BLOCK',
        500,
        'STREAMS',
        'stt:{s-1}:result',
        '>',
      );
    });

    it("reclaims a dead reader's idle pending results via XAUTOCLAIM (dead-consumer hand-off)", async () => {
      // A prior reader crashed holding one unacked result; XAUTOCLAIM
      // hands it to this reader, which emits + acks it.
      mockXautoclaim.mockResolvedValueOnce(['0-0', [['50-0', ['text', 'orphaned', 'start_time', '0', 'end_time', '1', 'is_final', '1']]], []]);
      mockXreadgroup.mockResolvedValue(null);

      const obs = service.subscribeToResults('s-1');
      const first = await firstValueFrom(obs.pipe(take(1)));

      expect(first.text).toBe('orphaned');
      expect(mockXautoclaim).toHaveBeenCalled();
      expect(mockXack).toHaveBeenCalledWith('stt:{s-1}:result', expect.any(String), '50-0');
    });

    it('resumes from the persisted group cursor when a stable consumerGroup is reused (no 0-0 re-read)', async () => {
      mockXreadgroup.mockResolvedValue(null);

      // First subscription (captions role) creates the group.
      const sub1 = service.subscribeToResults('s-1', { consumerGroup: 'captions' }).subscribe({ next: () => {} });
      await vi.waitFor(() => expect(mockXgroup).toHaveBeenCalled());
      expect(mockXgroup).toHaveBeenCalledWith('CREATE', 'stt:{s-1}:result', 'captions', '0', 'MKSTREAM');
      sub1.unsubscribe();

      mockXreadgroup.mockClear();
      // A reconnect reuses the SAME stable group → resumes from its cursor
      // via '>' (Redis returns BUSYGROUP on create; no full re-read).
      const sub2 = service.subscribeToResults('s-1', { consumerGroup: 'captions' }).subscribe({ next: () => {} });
      await vi.waitFor(() => expect(mockXreadgroup).toHaveBeenCalled());
      expect(mockXreadgroup.mock.calls.every((c) => c[1] === 'captions')).toBe(true);
      const reReadsFromZero = mockXreadgroup.mock.calls.some((c) => c[c.length - 1] === '0-0');
      expect(reReadsFromZero).toBe(false);
      sub2.unsubscribe();
    });
  });

  // ===================================================================
  // Per-subscriber reader connections
  //
  // The old implementation funneled every session's blocking XREAD
  // through ONE shared ioredis connection, serializing all result reads
  // behind whichever session blocked first (up to BLOCK ms each cycle).
  // Each subscriber now gets its own reader connection, quit on teardown.
  // ===================================================================

  describe('per-subscriber reader connections', () => {
    beforeEach(async () => {
      await service.connect();
    });

    afterEach(() => {
      mockXreadgroup.mockReset();
      mockXreadgroup.mockResolvedValue(null);
    });

    it('issues concurrent XREADs on distinct connections (no serialization on one blocked read)', async () => {
      // Block every XREAD until the test releases it — on a single
      // shared connection a real Redis would serialize the second
      // session's read behind the first blocked one.
      const resolvers: Array<(v: null) => void> = [];
      mockXreadgroup.mockImplementation(() => new Promise<null>((resolve) => resolvers.push(resolve)));

      const subA = service.subscribeToResults('s-A').subscribe({ next: () => {} });
      const subB = service.subscribeToResults('s-B').subscribe({ next: () => {} });

      await vi.waitFor(() => {
        const readers = mockRedisInstances.filter((i) => i.xreadgroup.mock.calls.length > 0);
        expect(readers.length).toBeGreaterThanOrEqual(2);
      });

      service.unsubscribeFromResults('s-A');
      service.unsubscribeFromResults('s-B');
      resolvers.forEach((resolve) => resolve(null));
      subA.unsubscribe();
      subB.unsubscribe();
    });

    it('quits the per-subscriber reader connection on teardown (no connection leak)', async () => {
      mockXreadgroup.mockImplementation(() => new Promise((r) => setTimeout(() => r(null), 5)));

      const sub = service.subscribeToResults('s-leak').subscribe({ next: () => {} });
      await vi.waitFor(() => {
        expect(mockRedisInstances.some((i) => i.xreadgroup.mock.calls.length > 0)).toBe(true);
      });
      const reader = mockRedisInstances.find((i) => i.xreadgroup.mock.calls.length > 0)!;

      service.unsubscribeFromResults('s-leak');

      await vi.waitFor(() => {
        expect(reader.quit).toHaveBeenCalled();
      });
      sub.unsubscribe();
    });

    it('disconnects the reader IMMEDIATELY on unsubscribe (dead reader stops consuming the shared group at once)', async () => {
      // A read that never resolves — only a forced disconnect interrupts it.
      mockXreadgroup.mockImplementation(() => new Promise<null>(() => {}));

      const sub = service.subscribeToResults('s-c1', { consumerGroup: 'captions' }).subscribe({ next: () => {} });
      await vi.waitFor(() => {
        expect(mockRedisInstances.some((i) => i.xreadgroup.mock.calls.length > 0)).toBe(true);
      });
      const reader = mockRedisInstances.find((i) => i.xreadgroup.mock.calls.length > 0)!;

      expect(reader.disconnect).not.toHaveBeenCalled();
      sub.unsubscribe();
      // Not after a BLOCK window — right now, so it can't drain-and-ACK the
      // shared captions group for a dead client.
      expect(reader.disconnect).toHaveBeenCalled();
    });

    it('honors unsubscribe within one BLOCK window (abort ≤ 500ms)', async () => {
      // Each blocked read returns after 50ms — the abort must take
      // effect right after the in-flight read returns, never later.
      mockXreadgroup.mockImplementation(() => new Promise((r) => setTimeout(() => r(null), 50)));
      let completed = false;
      const sub = service.subscribeToResults('s-abort').subscribe({
        complete: () => {
          completed = true;
        },
      });

      await vi.waitFor(() => {
        expect(mockXreadgroup).toHaveBeenCalled();
      });
      service.unsubscribeFromResults('s-abort');

      await new Promise((r) => setTimeout(r, 120));
      expect(completed).toBe(true);

      const callsAfter = mockXreadgroup.mock.calls.length;
      await new Promise((r) => setTimeout(r, 120));
      expect(mockXreadgroup.mock.calls.length).toBe(callsAfter);
      sub.unsubscribe();
    });
  });

  // ===================================================================
  // unsubscribeFromResults
  // ===================================================================

  describe('unsubscribeFromResults()', () => {
    beforeEach(async () => {
      await service.connect();
    });

    it('should abort the subscription for the given sessionId', () => {
      const obs = service.subscribeToResults('s-1');
      const sub = obs.subscribe({ next: () => {} });

      service.unsubscribeFromResults('s-1');

      // Subscription should be cleaned up
      sub.unsubscribe();
    });

    it('should be safe to call for non-existent sessionId', () => {
      // Should not throw
      service.unsubscribeFromResults('non-existent');
    });

    it('should not affect other sessions', () => {
      const obs1 = service.subscribeToResults('s-1');
      const obs2 = service.subscribeToResults('s-2');
      const sub1 = obs1.subscribe({ next: () => {} });
      const sub2 = obs2.subscribe({ next: () => {} });

      service.unsubscribeFromResults('s-1');

      // s-2 should still be active (no error on unsubscribe)
      sub1.unsubscribe();
      sub2.unsubscribe();
    });
  });

  // ===================================================================
  // Shared-session teardown
  //
  // The captions WS gateway AND LiveDocumentationService both subscribe to
  // the SAME stt:result:{sessionId}. The old impl keyed activeSubscriptions
  // by sessionId, so the 2nd subscribe overwrote the 1st and a single
  // teardown aborted only one reader loop — leaking the other.
  // ===================================================================

  describe('shared-session teardown (two subscribers, one sessionId)', () => {
    beforeEach(async () => {
      await service.connect();
      // Both readers block on XREAD (null = timeout); the delay yields a
      // macrotask each loop so the abort + assertions can interleave.
      mockXreadgroup.mockImplementation(() => new Promise((r) => setTimeout(() => r(null), 5)));
    });

    afterEach(() => {
      mockXreadgroup.mockReset();
      mockXreadgroup.mockResolvedValue(null);
    });

    it('aborts every reader for a session on unsubscribeFromResults (no leaked reader)', async () => {
      const completed = { a: false, b: false };
      const subA = service.subscribeToResults('shared').subscribe({
        complete: () => {
          completed.a = true;
        },
      });
      const subB = service.subscribeToResults('shared').subscribe({
        complete: () => {
          completed.b = true;
        },
      });

      // A single session-level teardown must abort BOTH readers.
      service.unsubscribeFromResults('shared');
      await new Promise((r) => setTimeout(r, 60));

      expect(completed.a).toBe(true);
      expect(completed.b).toBe(true);

      subA.unsubscribe();
      subB.unsubscribe();
    });

    it('explicit teardown still reaches remaining readers after one subscriber self-unsubscribes', async () => {
      const completed = { b: false };
      const subA = service.subscribeToResults('shared').subscribe({ next: () => {} });
      const subB = service.subscribeToResults('shared').subscribe({
        complete: () => {
          completed.b = true;
        },
      });

      // A leaves on its own first; this must NOT orphan B from a later
      // session-level teardown (old impl deleted the shared map entry here).
      subA.unsubscribe();
      await new Promise((r) => setTimeout(r, 20));

      service.unsubscribeFromResults('shared');
      await new Promise((r) => setTimeout(r, 60));

      expect(completed.b).toBe(true);
    });
  });

  // ===================================================================
  // Error handling
  // ===================================================================

  describe('error handling', () => {
    beforeEach(async () => {
      await service.connect();
    });

    it('should retry XREAD on transient errors', async () => {
      mockXreadgroup
        .mockRejectedValueOnce(new Error('ECONNRESET'))
        .mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['text', 'recovered', 'start_time', '0', 'end_time', '1', 'is_final', '1']]]]])
        .mockResolvedValueOnce([['stt:{s-1}:result', [['2-0', ['type', 'status', 'status', 'closed']]]]]);

      const obs = service.subscribeToResults('s-1');
      const results = await lastValueFrom(obs.pipe(toArray()));

      expect(results).toHaveLength(1);
      expect(results[0].text).toBe('recovered');
    });

    it('should not emit on XREAD null result (timeout)', async () => {
      let emitCount = 0;

      mockXreadgroup
        .mockResolvedValueOnce(null) // timeout
        .mockResolvedValueOnce(null) // timeout
        .mockResolvedValueOnce([['stt:{s-1}:result', [['1-0', ['type', 'status', 'status', 'closed']]]]]);

      const obs = service.subscribeToResults('s-1');
      const results = await lastValueFrom(obs.pipe(toArray()));

      expect(results).toHaveLength(0);
    });
  });
});
