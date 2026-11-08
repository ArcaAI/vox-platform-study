import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  VLLM_HEARTBEAT_INTERVAL_SECONDS,
  VLLM_HEARTBEAT_TTL_SECONDS,
  podFromHeartbeatKey,
  parseVllmHeartbeat,
  replicaStatusFor,
  vllmEvict,
  vllmHeartbeatKey,
  vllmHeartbeatScanPattern,
  vllmPin,
  vllmUnpin,
  type VllmPoolsConfig,
} from '../vllm-residency';

/**
 * TASK-1164 lane A (C-2) — the gateway half of declarative vllm residency.
 *
 * Load / pin / unload never call a vllm replica: they rewrite the pool's `pins` / `evict` in the
 * `vllm.pools` setting, and every replica converges on the invalidate. What each replica actually
 * holds comes back through its Redis heartbeat, whose shape is FROZEN by
 * `tests/contracts/vllm-residency-heartbeat.fixture.json` (written by `apps/vllm`).
 */

const FIXTURE = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-residency-heartbeat.fixture.json'), 'utf8')) as {
  keyPattern: string;
  exampleKey: string;
  ttlSeconds: number;
  intervalSeconds: number;
  value: Record<string, unknown>;
};

const POOLS: VllmPoolsConfig = {
  asr: { acceptedKinds: ['asr'], pins: ['a'], vramBudgetGiB: 6, maxResidentEngines: 1, inflightFactor: 2 },
  default: { acceptedKinds: ['asr'], pins: [], evict: ['b'], vramBudgetGiB: 6, maxResidentEngines: 1 },
};

describe('vllm heartbeat contract parity (C-2 fixture)', () => {
  it('key pattern, TTL and interval match the frozen fixture', () => {
    expect(vllmHeartbeatKey('<pool>', '<pod>')).toBe(FIXTURE.keyPattern);
    expect(VLLM_HEARTBEAT_TTL_SECONDS).toBe(FIXTURE.ttlSeconds);
    expect(VLLM_HEARTBEAT_INTERVAL_SECONDS).toBe(FIXTURE.intervalSeconds);
  });

  it('SCANs one pool`s keys (never KEYS) and recovers the pod from the example key', () => {
    expect(vllmHeartbeatScanPattern('asr')).toBe('vllm:residency:asr:*');
    expect(podFromHeartbeatKey('asr', FIXTURE.exampleKey)).toBe('hope-vllm-asr-7c9d8f6b5-x2k4p');
    expect(podFromHeartbeatKey('asr', 'vllm:residency:other:pod-1')).toBeNull();
  });

  it('parses the fixture value into the camelCase replica report, losslessly', () => {
    const hb = parseVllmHeartbeat(JSON.stringify(FIXTURE.value));
    // TASK-1165 C-3: a v1 value (no `schema_version`) reads as v1 — no device, unknown shapes, nothing reloading.
    expect(hb).toEqual({
      schemaVersion: 1,
      gpu: null,
      reloading: [],
      acceptedKinds: ['asr'],
      maxResident: 1,
      vramBudgetGiB: 6,
      residentGiB: 3,
      loaded: [
        {
          runtimeKey: '0198a1b2-0000-7000-8000-000000000001:v3',
          slug: 'arcaai-whisper-large-ml-en-vllm',
          kind: 'asr',
          vramGiB: 3,
          pinned: true,
          inFlight: 2,
          loadSeconds: 41.237,
          shape: null,
        },
      ],
      loading: [],
      unloading: [],
    });
  });

  it('a malformed or truncated value is no report at all (never a half-read replica)', () => {
    expect(parseVllmHeartbeat('not json')).toBeNull();
    expect(parseVllmHeartbeat(JSON.stringify({ loaded: [] }))).toBeNull();
    const { loading: _drop, ...noLoading } = FIXTURE.value;
    expect(parseVllmHeartbeat(JSON.stringify(noLoading))).toBeNull();
  });
});

describe('per-replica status of one model', () => {
  const row = { id: '0198a1b2-0000-7000-8000-000000000001', slug: 'arcaai-whisper-large-ml-en-vllm' };
  const hb = parseVllmHeartbeat(JSON.stringify(FIXTURE.value))!;

  it('loaded when a resident engine is this ROW (runtime key `<rowId>:…`)', () => {
    expect(replicaStatusFor(hb, row)).toBe('loaded');
  });

  it('a tenant`s own row of the same slug is NOT this model', () => {
    expect(replicaStatusFor(hb, { id: '0198ffff-0000-7000-8000-000000000009', slug: row.slug })).toBe('absent');
  });

  it('unloading wins over loaded (the engine is still listed while it drains); loading when building', () => {
    expect(replicaStatusFor({ ...hb, unloading: [`${row.id}:v3`] }, row)).toBe('unloading');
    expect(replicaStatusFor({ ...hb, loaded: [], loading: [`${row.id}:v3`] }, row)).toBe('loading');
    expect(replicaStatusFor({ ...hb, loaded: [] }, row)).toBe('absent');
  });
});

describe('pins / evict rewrites (a slug is never both)', () => {
  it('pin adds to pins and lifts an eviction', () => {
    const next = vllmPin(POOLS, 'default', 'b');
    expect(next.default).toMatchObject({ pins: ['b'], evict: [] });
    expect(next.asr).toBe(POOLS.asr);
    expect(POOLS.default.evict).toEqual(['b']);
  });

  it('pin is idempotent', () => {
    expect(vllmPin(POOLS, 'asr', 'a').asr.pins).toEqual(['a']);
  });

  it('evict removes the pin and adds the slug to evict', () => {
    const next = vllmEvict(POOLS, 'asr', 'a');
    expect(next.asr).toMatchObject({ pins: [], evict: ['a'] });
  });

  it('unpin removes the pin only; evict is untouched', () => {
    const next = vllmUnpin(POOLS, 'asr', 'a');
    expect(next.asr.pins).toEqual([]);
    expect(next.asr.evict).toBeUndefined();
  });
});
