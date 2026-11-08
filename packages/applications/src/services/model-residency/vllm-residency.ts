/**
 * TASK-1164 lane A (C-2, OD-2) — the PURE half of declarative vllm residency.
 *
 * vllm residency is per POD, so the gateway never commands a replica over its Service (the
 * TASK-1055 lesson — a call through a Service lands on a random pod). Instead:
 *  - load / pin / unload rewrite the pool's `pins` / `evict` in `vllm.pools` (global-kv, SYSTEM),
 *    and every replica converges on `arca:config:invalidate`;
 *  - each replica writes what it holds to `vllm:residency:<pool>:<pod>` (TTL 30 s, every 10 s and
 *    right after any load/unload), and the gateway aggregates those keys per replica.
 *
 * The heartbeat shape is FROZEN by `tests/contracts/vllm-residency-heartbeat.fixture.json`
 * (written by `apps/vllm/src/hope_vllm/core/residency_heartbeat.py`).
 *
 * TASK-1165 C-3 — heartbeat v2 (`tests/contracts/vllm-residency-heartbeat.v2.fixture.json`) is
 * additive: `schema_version: 2`, the `gpu` the replica runs on (null without NVML), each engine's
 * BUILT `shape`, and the engines being re-warmed to a new shape (`reloading[]`). A v1 value (no
 * `schema_version`) still parses — as no device, unknown shapes and nothing reloading — until every
 * replica runs v2.
 */
import type { VllmPoolConfig, VllmPoolsConfig } from '../settings-registry/descriptors/vllm.descriptors';

export type { VllmPoolConfig, VllmPoolsConfig };

export const VLLM_HEARTBEAT_KEY_PREFIX = 'vllm:residency:';
/** The key outlives two missed beats; an expired key means the replica is gone (or lost Redis). */
export const VLLM_HEARTBEAT_TTL_SECONDS = 30;
export const VLLM_HEARTBEAT_INTERVAL_SECONDS = 10;

export function vllmHeartbeatKey(pool: string, pod: string): string {
  return `${VLLM_HEARTBEAT_KEY_PREFIX}${pool}:${pod}`;
}

/** One pool's keys, for SCAN (never KEYS). Pool names are `[a-z0-9-]`, so they carry no glob metacharacter. */
export function vllmHeartbeatScanPattern(pool: string): string {
  return `${VLLM_HEARTBEAT_KEY_PREFIX}${pool}:*`;
}

/** The pod a key belongs to, or `null` when the key is not one of `pool`'s. */
export function podFromHeartbeatKey(pool: string, key: string): string | null {
  const prefix = `${VLLM_HEARTBEAT_KEY_PREFIX}${pool}:`;
  if (!key.startsWith(prefix)) return null;
  const pod = key.slice(prefix.length);
  return pod.length > 0 ? pod : null;
}

/** TASK-1165 C-3 — the size an engine is built with (`loaded[].shape`, `reloading[].{from,to}_shape`). */
export interface VllmEngineShape {
  vramGiB: number;
  maxNumSeqs: number | null;
  enforceEager: boolean | null;
}

/** TASK-1165 C-3 — the card a replica runs on, from NVML. `uuid` is the join key with DCGM's `UUID` label. */
export interface VllmHeartbeatGpu {
  index: number;
  uuid: string;
  name: string;
  totalMiB: number;
  usedMiB: number;
  freeMiB: number;
}

/** TASK-1165 C-3 — an engine being re-warmed to a new shape (drain, rebuild, swap). */
export interface VllmReloadingEngine {
  runtimeKey: string;
  slug: string;
  fromShape: VllmEngineShape;
  toShape: VllmEngineShape;
}

/** One resident engine on a replica (the heartbeat's `loaded[]`, camelCased). */
export interface VllmLoadedEngine {
  runtimeKey: string;
  slug: string;
  kind: string;
  vramGiB: number;
  pinned: boolean;
  inFlight: number;
  loadSeconds: number;
  /** TASK-1165 — the BUILT shape; `null` on a v1 replica or one that does not report it yet. */
  shape: VllmEngineShape | null;
}

/** One replica's report: the `GET /api/v1/engines` body, camelCased. `loading` / `unloading` are runtime keys. */
export interface VllmHeartbeat {
  /** TASK-1165 — `1` for a value without `schema_version`. */
  schemaVersion: number;
  acceptedKinds: string[];
  maxResident: number;
  vramBudgetGiB: number;
  residentGiB: number;
  /** TASK-1165 — `null` on a v1 replica or without NVML. */
  gpu: VllmHeartbeatGpu | null;
  loaded: VllmLoadedEngine[];
  loading: string[];
  unloading: string[];
  /** TASK-1165 — `[]` on a v1 replica. */
  reloading: VllmReloadingEngine[];
}

export type VllmReplicaStatus = 'loaded' | 'loading' | 'unloading' | 'reloading' | 'absent';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

/** A shape, or `undefined` when the value is not one (`null` in, `null` out is the caller's business). */
function parseShape(value: unknown): VllmEngineShape | undefined {
  if (!isRec(value)) return undefined;
  const { vram_gib, max_num_seqs, enforce_eager } = value;
  if (!isNum(vram_gib)) return undefined;
  if (max_num_seqs !== null && max_num_seqs !== undefined && !isNum(max_num_seqs)) return undefined;
  if (enforce_eager !== null && enforce_eager !== undefined && typeof enforce_eager !== 'boolean') return undefined;
  return {
    vramGiB: vram_gib,
    maxNumSeqs: isNum(max_num_seqs) ? max_num_seqs : null,
    enforceEager: typeof enforce_eager === 'boolean' ? enforce_eager : null,
  };
}

function parseEngine(value: unknown): VllmLoadedEngine | null {
  if (!isRec(value)) return null;
  const { runtime_key, slug, kind, vram_gib, pinned, inflight, load_seconds, shape } = value;
  if (typeof runtime_key !== 'string' || typeof slug !== 'string' || typeof kind !== 'string') return null;
  if (!isNum(vram_gib) || typeof pinned !== 'boolean' || !isNum(inflight) || !isNum(load_seconds)) return null;
  // Absent / null = not reported (v1, or a v2 replica before lane S); present but malformed = no report.
  const built = shape === undefined || shape === null ? null : (parseShape(shape) ?? false);
  if (built === false) return null;
  return { runtimeKey: runtime_key, slug, kind, vramGiB: vram_gib, pinned, inFlight: inflight, loadSeconds: load_seconds, shape: built };
}

/** `null` = no device (v1, or no NVML); `undefined` = malformed. */
function parseGpu(value: unknown): VllmHeartbeatGpu | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isRec(value)) return undefined;
  const { index, uuid, name, total_mib, used_mib, free_mib } = value;
  if (!isNum(index) || typeof uuid !== 'string' || typeof name !== 'string') return undefined;
  if (!isNum(total_mib) || !isNum(used_mib) || !isNum(free_mib)) return undefined;
  return { index, uuid, name, totalMiB: total_mib, usedMiB: used_mib, freeMiB: free_mib };
}

function parseReloading(value: unknown): VllmReloadingEngine | null {
  if (!isRec(value)) return null;
  const { runtime_key, slug, from_shape, to_shape } = value;
  if (typeof runtime_key !== 'string' || typeof slug !== 'string') return null;
  const fromShape = parseShape(from_shape);
  const toShape = parseShape(to_shape);
  if (!fromShape || !toShape) return null;
  return { runtimeKey: runtime_key, slug, fromShape, toShape };
}

/** A heartbeat value, or `null` when it is not one — a half-read replica is worse than none. */
export function parseVllmHeartbeat(raw: string): VllmHeartbeat | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRec(value)) return null;
  const { schema_version, accepted_kinds, max_resident, vram_budget_gib, resident_gib, gpu, loaded, loading, unloading, reloading } = value;
  if (schema_version !== undefined && !isNum(schema_version)) return null;
  if (!isStrArray(accepted_kinds) || !isNum(max_resident) || !isNum(vram_budget_gib) || !isNum(resident_gib)) return null;
  if (!Array.isArray(loaded) || !isStrArray(loading) || !isStrArray(unloading)) return null;
  if (reloading !== undefined && !Array.isArray(reloading)) return null;
  const engines = loaded.map(parseEngine);
  if (engines.some((e) => e === null)) return null;
  const device = parseGpu(gpu);
  if (device === undefined) return null;
  const rewarming = ((reloading ?? []) as unknown[]).map(parseReloading);
  if (rewarming.some((r) => r === null)) return null;
  return {
    schemaVersion: isNum(schema_version) ? schema_version : 1,
    acceptedKinds: accepted_kinds,
    maxResident: max_resident,
    vramBudgetGiB: vram_budget_gib,
    residentGiB: resident_gib,
    gpu: device,
    loaded: engines as VllmLoadedEngine[],
    loading,
    unloading,
    reloading: rewarming as VllmReloadingEngine[],
  };
}

/**
 * TASK-1165 AC-4 — whether a replica's BUILT shape is the row's DESIRED one. A desired field the row
 * leaves to the engine default (`null`) matches whatever the replica built; `null` when the replica
 * does not report a shape (v1).
 */
export function shapeIsCurrent(desired: VllmEngineShape, built: VllmEngineShape | null): boolean | null {
  if (!built) return null;
  if (desired.vramGiB !== built.vramGiB) return false;
  if (desired.maxNumSeqs !== null && desired.maxNumSeqs !== built.maxNumSeqs) return false;
  if (desired.enforceEager !== null && desired.enforceEager !== built.enforceEager) return false;
  return true;
}

/**
 * Where one catalogue ROW stands on a replica. A runtime key is `<AiModel.id>:<checksum|v<version>>`
 * (`buildResolvedServingSpec`), so the row is matched by id — a tenant's own row of the same slug
 * is a different engine. An engine still listed as loaded while it drains is `unloading`; one being
 * re-warmed to a new shape (TASK-1165) is `reloading`.
 */
export function replicaStatusFor(hb: VllmHeartbeat, row: { id: string }): VllmReplicaStatus {
  const mine = (runtimeKey: string) => runtimeKey.startsWith(`${row.id}:`);
  if (hb.unloading.some(mine)) return 'unloading';
  if (hb.reloading.some((r) => mine(r.runtimeKey))) return 'reloading';
  if (hb.loaded.some((e) => mine(e.runtimeKey))) return 'loaded';
  if (hb.loading.some(mine)) return 'loading';
  return 'absent';
}

// ── pins / evict rewrites — a slug is never both (the vllm side refuses the whole map) ──

function rewrite(pools: VllmPoolsConfig, pool: string, change: (p: VllmPoolConfig) => VllmPoolConfig): VllmPoolsConfig {
  return { ...pools, [pool]: change(pools[pool]) };
}

const without = (list: readonly string[] | undefined, slug: string) => (list ?? []).filter((s) => s !== slug);
const withSlug = (list: readonly string[] | undefined, slug: string) => [...without(list, slug), slug];

/** Load / pin: keep `slug` resident on every replica of `pool`, lifting any eviction. */
export function vllmPin(pools: VllmPoolsConfig, pool: string, slug: string): VllmPoolsConfig {
  return rewrite(pools, pool, (p) => ({
    ...p,
    pins: (p.pins ?? []).includes(slug) ? [...p.pins] : withSlug(p.pins, slug),
    evict: without(p.evict, slug),
  }));
}

/** Unpin: drop the pin only — the engine stays until LRU or pressure evicts it. */
export function vllmUnpin(pools: VllmPoolsConfig, pool: string, slug: string): VllmPoolsConfig {
  return rewrite(pools, pool, (p) => ({ ...p, pins: without(p.pins, slug) }));
}

/** Unload: drop the pin and evict `slug` from every replica of `pool`. */
export function vllmEvict(pools: VllmPoolsConfig, pool: string, slug: string): VllmPoolsConfig {
  return rewrite(pools, pool, (p) => ({
    ...p,
    pins: without(p.pins, slug),
    evict: (p.evict ?? []).includes(slug) ? [...(p.evict ?? [])] : withSlug(p.evict, slug),
  }));
}
