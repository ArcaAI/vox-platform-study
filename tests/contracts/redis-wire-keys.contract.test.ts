/**
 * TASK-1184 W5b (OD-6, Q-3) — the Redis keys TypeScript and Python both name, held to ONE fixture
 * (`redis-wire-keys.fixture.json`). The TypeScript builders are called; the Python side is read
 * from source here (TS cannot import Python) and its builders are CALLED by
 * `apps/stt/tests/unit/streaming/test_task1184_redis_wire_keys_parity.py`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// Relative source imports: this top-level `tests/` tree has no package.json of its own.
import { sttStreamKeys } from '../../packages/applications/src/services/stt/streaming/stt-stream-keys';
import {
  STT_ADMISSION_HASH_TAG,
  STT_ADMISSION_KEYS,
  sttSessionEpochKey,
  sttSessionLeaseKey,
  sttWorkerKey,
} from '../../packages/applications/src/services/stt/streaming/stt-owner-router';
import { keyHashSlot } from '../../packages/applications/src/services/baseServices/redis/connection/redis-slot';
import { PYTHON_CONFIG_INVALIDATION_CHANNEL } from '../../packages/applications/src/services/settings-registry/settings-registry-write.service';
import { vllmHeartbeatKey, vllmHeartbeatScanPattern } from '../../packages/applications/src/services/model-residency/vllm-residency';

const ROOT = join(__dirname, '../..');
const fixture = JSON.parse(readFileSync(join(__dirname, 'redis-wire-keys.fixture.json'), 'utf8'));
const python = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const fill = (template: string, values: Record<string, string>): string =>
  Object.entries(values).reduce((out, [name, value]) => out.split(`<${name}>`).join(value), template);

describe('Redis wire keys shared by TS and Python (TASK-1184 W5b)', () => {
  it('STT session keys: the gateway builds exactly the fixture, tagged and legacy', () => {
    for (const layout of ['tagged', 'legacy'] as const) {
      const keys = sttStreamKeys('s-1', layout);
      for (const kind of ['audio', 'result', 'control', 'session'] as const) {
        expect(keys[kind]).toBe(fill(fixture.sttSession[layout][kind], { sid: 's-1' }));
      }
    }
  });

  it('STT session keys: every tagged key of a session is in one Cluster slot', () => {
    const keys = Object.values(sttStreamKeys('8d1e2b7c-0000-4000-8000-000000000001'));
    expect(new Set(keys.map((k) => keyHashSlot(k))).size).toBe(1);
  });

  it('STT: apps/stt builds the same names (source)', () => {
    const src = python('apps/stt/src/stt/streaming/redis_streams.py');
    expect(src).toContain('return f"stt:{kind}:{session_id}"');
    expect(src).toContain('return f"stt:{{{session_id}}}:{kind}"');
    expect(src).toContain(
      `SESSION_META_SCAN_PATTERNS: tuple[str, str] = ("${fixture.sttSession.sessionScanPatterns[0]}", "${fixture.sttSession.sessionScanPatterns[1]}")`,
    );
  });

  // TASK-1184 W8 (C-W8-1/2/4) — the gateway READS what apps/stt writes to route a session to its
  // owner and to place a new one (`stt-owner-router.ts`).
  it('STT worker ownership: the gateway reads the lease, epoch and worker keys apps/stt writes (source)', () => {
    expect(sttSessionLeaseKey('s-1')).toBe('stt:wo:{s-1}:lease');
    expect(sttSessionEpochKey('s-1')).toBe('stt:wo:{s-1}:epoch');
    expect(sttWorkerKey('w-1')).toBe('stt:worker:w-1');
    const lease = python('apps/stt/src/stt/streaming/worker_lease.py');
    expect(lease).toContain('return f"stt:wo:{{{session_id}}}:lease"');
    expect(lease).toContain('return f"stt:wo:{{{session_id}}}:epoch"');
    expect(python('apps/stt/src/stt/streaming/redis_streams.py')).toContain('return f"stt:worker:{worker_id}"');
  });

  it('STT admission: the gateway reads the same {stt:admission} keys, :addrs included (source)', () => {
    const src = python('apps/stt/src/stt/streaming/fleet_admission.py');
    expect(src).toContain(`ADMISSION_HASH_TAG = "${STT_ADMISSION_HASH_TAG}"`);
    for (const kind of ['leases', 'owners', 'tenants', 'workers', 'capacity', 'addrs'] as const) {
      expect(STT_ADMISSION_KEYS[kind]).toBe(`${STT_ADMISSION_HASH_TAG}:${kind}`);
      expect(src, kind).toContain(`:${kind}"`);
    }
    // TASK-1184 W8 A7 — `:open`, the STT recovery sweep's index: STT-only (the gateway never reads it),
    // pinned to the fixture and to the same slot.
    expect(src).toContain(':open"');
    expect(fixture.sttAdmission.open).toBe(`${STT_ADMISSION_HASH_TAG}:open`);
    // One slot: every admission key shares the tag.
    expect(new Set(Object.values(STT_ADMISSION_KEYS).map((k) => keyHashSlot(k))).size).toBe(1);
  });

  it('STT worker ownership and admission: the gateway builds exactly the fixture', () => {
    expect(sttSessionLeaseKey('s-1')).toBe(fill(fixture.sttWorkerOwnership.lease, { sid: 's-1' }));
    expect(sttSessionEpochKey('s-1')).toBe(fill(fixture.sttWorkerOwnership.epoch, { sid: 's-1' }));
    expect(sttWorkerKey('w-1')).toBe(fill(fixture.sttWorkerOwnership.worker, { wid: 'w-1' }));
    for (const kind of ['leases', 'owners', 'tenants', 'workers', 'capacity', 'addrs'] as const) {
      expect(STT_ADMISSION_KEYS[kind], kind).toBe(fixture.sttAdmission[kind]);
    }
  });

  it('text:stream — gateway consumer and apps/text producer agree', () => {
    const consumer = readFileSync(join(ROOT, 'packages/applications/src/services/text/streaming/text-stream-consumer.service.ts'), 'utf8');
    expect(consumer).toContain('`text:stream:${taskId}`');
    expect(fixture.textStream.key).toBe('text:stream:<taskId>');
    expect(python('apps/text/src/text/services/task_manager.py')).toContain('_STREAM_KEY_PREFIX = "text:stream:"');
  });

  it('arca:config:invalidate — the gateway publishes where every Python subscriber listens', () => {
    expect(PYTHON_CONFIG_INVALIDATION_CHANNEL).toBe(fixture.configInvalidateChannel.channel);
    for (const service of ['stt/src/stt', 'text/src/text', 'nlp/src/nlp', 'guardrail/src/guardrail', 'harness/src/harness']) {
      expect(python(`apps/${service}/core/effective_config.py`)).toContain(
        `CONFIG_INVALIDATION_CHANNEL = "${fixture.configInvalidateChannel.channel}"`,
      );
    }
  });

  it('vLLM residency heartbeat — the gateway scans what apps/vllm writes', () => {
    expect(vllmHeartbeatKey('whisper', 'pod-1')).toBe(fill(fixture.vllmHeartbeat.key, { pool: 'whisper', pod: 'pod-1' }));
    expect(vllmHeartbeatScanPattern('whisper')).toBe(fill(fixture.vllmHeartbeat.scanPattern, { pool: 'whisper' }));
    const src = python('apps/vllm/src/hope_vllm/core/residency_heartbeat.py');
    expect(src).toContain('KEY_PREFIX = "vllm:residency"');
    expect(src).toContain('return f"{KEY_PREFIX}:{pool}:{pod}"');
  });
});
