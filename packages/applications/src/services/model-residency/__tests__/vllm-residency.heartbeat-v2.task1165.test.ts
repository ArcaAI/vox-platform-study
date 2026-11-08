import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseVllmHeartbeat, replicaStatusFor, shapeIsCurrent } from '../vllm-residency';

/**
 * TASK-1165 C-3 — the heartbeat v2 reader. v2 is additive over v1 (`schema_version`, `gpu`,
 * `loaded[].shape`, `reloading[]`) and readers must keep accepting v1 values until every replica
 * runs v2. Both fixtures are FROZEN contracts written by `apps/vllm`.
 */

const contract = (name: string) =>
  (JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts', name), 'utf8')) as { value: Record<string, unknown> }).value;

const V2 = contract('vllm-residency-heartbeat.v2.fixture.json');
const V1 = contract('vllm-residency-heartbeat.fixture.json');
const RUNTIME_KEY = '80000000-0000-0000-0001-000000000026:9806f96919060a0b01298a84625f56f4a241a7a6241fbb2824317a85677020d6';

describe('heartbeat v2 (C-3 fixture)', () => {
  it('parses the device, each engine`s built shape and the reloading engines, camelCased', () => {
    const hb = parseVllmHeartbeat(JSON.stringify(V2));
    expect(hb).not.toBeNull();
    expect(hb!.schemaVersion).toBe(2);
    expect(hb!.gpu).toEqual({
      index: 0,
      uuid: 'GPU-be50f6fc-0000-0000-0000-000000000000',
      name: 'NVIDIA RTX 2000 Ada Generation',
      totalMiB: 16380,
      usedMiB: 5006,
      freeMiB: 11374,
    });
    expect(hb!.loaded[0].shape).toEqual({ vramGiB: 5, maxNumSeqs: 64, enforceEager: false });
    expect(hb!.reloading).toEqual([
      {
        runtimeKey: RUNTIME_KEY,
        slug: 'arcaai-whisper-large-ml-en-vllm',
        fromShape: { vramGiB: 5, maxNumSeqs: 64, enforceEager: false },
        toShape: { vramGiB: 6, maxNumSeqs: 64, enforceEager: false },
      },
    ]);
  });

  it('`gpu: null` (no NVML) is a valid v2 report with no device', () => {
    const hb = parseVllmHeartbeat(JSON.stringify({ ...V2, gpu: null }));
    expect(hb?.gpu).toBeNull();
  });

  it('a malformed device or reloading entry is no report at all', () => {
    expect(parseVllmHeartbeat(JSON.stringify({ ...V2, gpu: { ...(V2.gpu as object), uuid: 7 } }))).toBeNull();
    expect(parseVllmHeartbeat(JSON.stringify({ ...V2, reloading: [{ runtime_key: RUNTIME_KEY }] }))).toBeNull();
    expect(parseVllmHeartbeat(JSON.stringify({ ...V2, reloading: 'x' }))).toBeNull();
  });

  it('v2 engines without `shape` (lane S not deployed yet) read as an unknown shape, never a refusal', () => {
    const loaded = (V2.loaded as Array<Record<string, unknown>>).map(({ shape: _s, ...rest }) => rest);
    const hb = parseVllmHeartbeat(JSON.stringify({ ...V2, loaded }));
    expect(hb?.loaded[0].shape).toBeNull();
  });
});

describe('v1 values are still accepted (mixed fleet during the rollout)', () => {
  it('a v1 value parses as schemaVersion 1 with no device, no shapes and nothing reloading', () => {
    const hb = parseVllmHeartbeat(JSON.stringify(V1));
    expect(hb).toMatchObject({ schemaVersion: 1, gpu: null, reloading: [] });
    expect(hb!.loaded.every((e) => e.shape === null)).toBe(true);
  });
});

describe('per-replica status and shape', () => {
  it('a row being re-warmed is `reloading` on that replica', () => {
    const hb = parseVllmHeartbeat(JSON.stringify(V2))!;
    expect(replicaStatusFor(hb, { id: '80000000-0000-0000-0001-000000000026' })).toBe('reloading');
    expect(replicaStatusFor({ ...hb, reloading: [] }, { id: '80000000-0000-0000-0001-000000000026' })).toBe('loaded');
  });

  it('a built shape is current when every DESIRED field matches; an engine-default (null) field matches anything', () => {
    const built = { vramGiB: 5, maxNumSeqs: 64, enforceEager: false };
    expect(shapeIsCurrent({ vramGiB: 5, maxNumSeqs: null, enforceEager: null }, built)).toBe(true);
    expect(shapeIsCurrent({ vramGiB: 6, maxNumSeqs: null, enforceEager: null }, built)).toBe(false);
    expect(shapeIsCurrent({ vramGiB: 5, maxNumSeqs: 32, enforceEager: null }, built)).toBe(false);
    expect(shapeIsCurrent({ vramGiB: 5, maxNumSeqs: 64, enforceEager: true }, built)).toBe(false);
    expect(shapeIsCurrent({ vramGiB: 5, maxNumSeqs: null, enforceEager: null }, null)).toBeNull();
  });
});
