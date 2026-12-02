/**
 * TASK-1184 W5b (OD-6, §5.2) — Redis Cluster key slots, and the client-side refusal of a
 * multi-key command whose keys are not in one slot.
 *
 * A Cluster answers such a command with CROSSSLOT at RUNTIME, on whichever node owns the
 * first key, which a standalone or Sentinel deployment never surfaces. The factory therefore
 * refuses it in `cluster` mode before it leaves the process ({@link installSameSlotGuard}),
 * and the guard test (`redis-same-slot.guard.task1184.test.ts`) proves every Lua/multi-key
 * call site in the repo keeps its keys in one slot on every topology.
 *
 * Hash tags (`{…}`) are harmless on standalone and Sentinel, so one key layout serves all three.
 */

const SLOT_COUNT = 16384;

const CRC16_TABLE: Uint16Array = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    table[i] = crc;
  }
  return table;
})();

/** CRC16/XMODEM, the checksum the Redis Cluster spec uses. */
function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) crc = ((crc << 8) & 0xffff) ^ CRC16_TABLE[((crc >> 8) ^ byte) & 0xff]!;
  return crc;
}

/**
 * The hash tag Redis uses for `key`: the bytes between the FIRST `{` and the first `}` after
 * it, when that span is non-empty. `null` = no tag, the whole key is hashed.
 */
export function hashTagOf(key: string): string | null {
  const open = key.indexOf('{');
  if (open < 0) return null;
  const close = key.indexOf('}', open + 1);
  if (close < 0 || close === open + 1) return null;
  return key.slice(open + 1, close);
}

function toBytes(key: string | Buffer): Uint8Array {
  return typeof key === 'string' ? Buffer.from(key, 'utf8') : key;
}

/** The Cluster slot (0..16383) of a key. Tags are applied on the UTF-8 bytes, as the server does. */
export function keyHashSlot(key: string | Buffer): number {
  const bytes = toBytes(key);
  const open = bytes.indexOf(0x7b); // '{'
  if (open >= 0) {
    const close = bytes.indexOf(0x7d, open + 1); // '}'
    if (close > open + 1) return crc16(bytes.subarray(open + 1, close)) % SLOT_COUNT;
  }
  return crc16(bytes) % SLOT_COUNT;
}

/** A multi-key command or Lua call whose keys map to more than one Cluster slot. */
export class CrossSlotError extends Error {
  constructor(
    readonly context: string,
    readonly keys: readonly string[],
  ) {
    super(`CROSSSLOT refused client-side: ${context} keys ${keys.join(', ')} map to more than one Redis Cluster slot (TASK-1184 OD-6)`);
    this.name = 'CrossSlotError';
  }
}

/** Throw {@link CrossSlotError} unless every key is in the same slot. */
export function assertSameSlot(keys: ReadonlyArray<string | Buffer>, context = 'command'): void {
  if (keys.length < 2) return;
  const first = keyHashSlot(keys[0]!);
  if (keys.some((key) => keyHashSlot(key) !== first)) {
    throw new CrossSlotError(
      context,
      keys.map((key) => (typeof key === 'string' ? key : key.toString('utf8'))),
    );
  }
}

interface GuardableCommand {
  name?: string;
  getKeys?(): Array<string | Buffer>;
  reject?(err: Error): void;
  promise?: Promise<unknown>;
}

interface GuardableCluster {
  sendCommand(command: never, ...rest: never[]): unknown;
  duplicate?(...args: never[]): unknown;
}

const GUARDED = Symbol.for('hope.redis.sameSlotGuard');

/**
 * Wrap an ioredis `Cluster` so a multi-key command whose keys span slots is rejected before it
 * is sent, with an error naming the keys. ioredis itself routes by the FIRST key only and lets the
 * node answer CROSSSLOT. Clients derived with `duplicate()` (BullMQ's blocking connections) are
 * guarded too. Idempotent.
 */
export function installSameSlotGuard<T extends GuardableCluster>(cluster: T): T {
  const target = cluster as T & { [GUARDED]?: true };
  if (target[GUARDED]) return cluster;
  target[GUARDED] = true;

  const send = cluster.sendCommand.bind(cluster) as (command: GuardableCommand, ...rest: unknown[]) => unknown;
  (cluster as unknown as { sendCommand: unknown }).sendCommand = (command: GuardableCommand, ...rest: unknown[]) => {
    const keys = typeof command?.getKeys === 'function' ? command.getKeys() : [];
    try {
      assertSameSlot(keys, (command?.name ?? 'command').toUpperCase());
    } catch (error) {
      if (typeof command.reject === 'function' && command.promise) {
        command.reject(error as Error);
        return command.promise;
      }
      return Promise.reject(error);
    }
    return send(command, ...rest);
  };

  if (typeof cluster.duplicate === 'function') {
    const duplicate = cluster.duplicate.bind(cluster) as (...args: unknown[]) => unknown;
    (cluster as unknown as { duplicate: unknown }).duplicate = (...args: unknown[]) =>
      installSameSlotGuard(duplicate(...args) as GuardableCluster);
  }
  return cluster;
}
