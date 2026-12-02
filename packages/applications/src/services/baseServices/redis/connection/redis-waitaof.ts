/**
 * TASK-1184 W2b (§5.3) — `WAITAOF` after a probe write.
 *
 * `WAITAOF numlocal numreplicas timeout` blocks ITS connection until this client's last write is
 * fsynced to the local AOF and acknowledged as fsynced by `numreplicas` replicas, or the timeout
 * passes. "This client's last write" is a position in the server's GLOBAL replication offset, so:
 *
 * - it must run on a connection that WROTE (a fresh connection's offset is 0 and every wait is
 *   trivially met), and
 * - a probe write on a sibling connection to the same server, issued after other connections'
 *   writes resolved, sits at or above their offsets: a met wait on it covers them too.
 *
 * That is why the audio path does not run `WAITAOF` on the audio writer itself: Redis does not
 * process a blocked client's later commands, so every XADD behind the wait would stall (measured
 * on the test Redis: a PING queued behind `WAITAOF 0 1 300` answered after 309 ms).
 */
import { Command } from 'ioredis';
import { COMMAND_TIMEOUT_MS } from './redis-client.factory';
import { hashTagOf } from './redis-slot';

export interface WaitAofReply {
  /** 1 when the write is fsynced to the local AOF, else 0. */
  local: number;
  /** Replicas that acknowledged fsyncing it. */
  replicas: number;
}

/** The connection surface the probe and the wait need (an ioredis `Redis` or one Cluster node). */
export interface WaitAofTarget {
  set(key: string, value: string, px: 'PX', ttlMs: number): Promise<unknown>;
  call(command: string, ...args: Array<string | number>): Promise<unknown>;
  /** ioredis' own send (every real connection has it): lets `WAITAOF` carry its own deadline. */
  sendCommand?(command: Command): Promise<unknown>;
}

/** Probe keys only need to outlive their own replication; a minute is ample. A protocol constant, not a knob. */
export const AOF_PROBE_TTL_MS = 60_000;

const PROBE_PREFIX = 'hope:aof-probe:';

/**
 * A probe key in the SAME Cluster slot as `key` (so it lands on the primary that holds `key`):
 * `{<key's hash tag>}`, or `{<key>}` for an untagged key, whose slot is the hash of the whole key.
 */
export function aofProbeKeyFor(key: string): string {
  return `${PROBE_PREFIX}{${hashTagOf(key) ?? key}}`;
}

function toCount(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null;
}

/** `[numlocal, numreplicas]` → counts. Throws on anything else: a malformed reply is never durable. */
export function parseWaitAofReply(reply: unknown): WaitAofReply {
  if (Array.isArray(reply) && reply.length === 2) {
    const local = toCount(reply[0]);
    const replicas = toCount(reply[1]);
    if (local !== null && replicas !== null) return { local, replicas };
  }
  throw new Error(`Unexpected WAITAOF reply: ${JSON.stringify(reply)}`);
}

/** Met only when BOTH counts reach what was asked; a timeout comes back as a short reply. */
export function waitAofMet(reply: WaitAofReply, numLocal: number, numReplicas: number): boolean {
  return reply.local >= numLocal && reply.replicas >= numReplicas;
}

/**
 * Write `probeKey`, then `WAITAOF` on the same connection. Two commands back to back on one
 * connection run in order, so the wait covers the probe (and everything resolved before it).
 * Rejects on an error reply (e.g. `appendonly no` with `numlocal` 1).
 */
export async function probeAndWaitAof(
  target: WaitAofTarget,
  probeKey: string,
  numLocal: number,
  numReplicas: number,
  timeoutMs: number,
): Promise<WaitAofReply> {
  const probe = target.set(probeKey, String(Date.now()), 'PX', AOF_PROBE_TTL_MS);
  const wait = target.sendCommand
    ? target.sendCommand(waitAofCommand(numLocal, numReplicas, timeoutMs))
    : target.call('WAITAOF', numLocal, numReplicas, timeoutMs); // a narrow double: no connection deadline to outlive
  const [, reply] = await Promise.all([probe, wait]);
  return parseWaitAofReply(reply);
}

/**
 * TASK-1184 W8 F7 — `WAITAOF` waits server-side for up to `timeoutMs` (up to 10 s), longer than the
 * `command` role's {@link COMMAND_TIMEOUT_MS}. ioredis arms only the FIRST deadline set on a command,
 * so a command armed here with `timeoutMs + COMMAND_TIMEOUT_MS` keeps that deadline on a `command`
 * connection: a slow-but-legitimate wait completes, and a dead link still fails, just later.
 */
function waitAofCommand(numLocal: number, numReplicas: number, timeoutMs: number): Command {
  const command = new Command('WAITAOF', [numLocal, numReplicas, timeoutMs], { replyEncoding: 'utf8' });
  command.setTimeout(timeoutMs + COMMAND_TIMEOUT_MS);
  return command;
}
