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

/** One resident engine on a replica (the heartbeat's `loaded[]`, camelCased). */
export interface VllmLoadedEngine {
  runtimeKey: string;
  slug: string;
  kind: string;
  vramGiB: number;
  pinned: boolean;
  inFlight: number;
  loadSeconds: number;
}

/** One replica's report: the `GET /api/v1/engines` body, camelCased. `loading` / `unloading` are runtime keys. */
export interface VllmHeartbeat {
  acceptedKinds: string[];
  maxResident: number;
  vramBudgetGiB: number;
  residentGiB: number;
  loaded: VllmLoadedEngine[];
  loading: string[];
  unloading: string[];
}

export type VllmReplicaStatus = 'loaded' | 'loading' | 'unloading' | 'absent';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

function parseEngine(value: unknown): VllmLoadedEngine | null {
  if (!isRec(value)) return null;
  const { runtime_key, slug, kind, vram_gib, pinned, inflight, load_seconds } = value;
  if (typeof runtime_key !== 'string' || typeof slug !== 'string' || typeof kind !== 'string') return null;
  if (!isNum(vram_gib) || typeof pinned !== 'boolean' || !isNum(inflight) || !isNum(load_seconds)) return null;
  return { runtimeKey: runtime_key, slug, kind, vramGiB: vram_gib, pinned, inFlight: inflight, loadSeconds: load_seconds };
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
  const { accepted_kinds, max_resident, vram_budget_gib, resident_gib, loaded, loading, unloading } = value;
  if (!isStrArray(accepted_kinds) || !isNum(max_resident) || !isNum(vram_budget_gib) || !isNum(resident_gib)) return null;
  if (!Array.isArray(loaded) || !isStrArray(loading) || !isStrArray(unloading)) return null;
  const engines = loaded.map(parseEngine);
  if (engines.some((e) => e === null)) return null;
  return {
    acceptedKinds: accepted_kinds,
    maxResident: max_resident,
    vramBudgetGiB: vram_budget_gib,
    residentGiB: resident_gib,
    loaded: engines as VllmLoadedEngine[],
    loading,
    unloading,
  };
}

/**
 * Where one catalogue ROW stands on a replica. A runtime key is `<AiModel.id>:<checksum|v<version>>`
 * (`buildResolvedServingSpec`), so the row is matched by id — a tenant's own row of the same slug
 * is a different engine. An engine still listed as loaded while it drains is `unloading`.
 */
export function replicaStatusFor(hb: VllmHeartbeat, row: { id: string }): VllmReplicaStatus {
  const mine = (runtimeKey: string) => runtimeKey.startsWith(`${row.id}:`);
  if (hb.unloading.some(mine)) return 'unloading';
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
