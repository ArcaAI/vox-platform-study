import { describe, expect, it, vi } from 'vitest';
import { assertSameSlot, CrossSlotError, hashTagOf, installSameSlotGuard, keyHashSlot } from '../connection/redis-slot';

/**
 * TASK-1184 W5b (OD-6, §5.2) — the Cluster slot of a key, and the factory-level
 * refusal of a multi-key command whose keys are not in one slot.
 */
describe('keyHashSlot (CRC16/XMODEM mod 16384, the Redis Cluster spec)', () => {
  it('matches the reference vectors of the Redis Cluster specification', () => {
    expect(keyHashSlot('123456789')).toBe(0x31c3 % 16384);
    expect(keyHashSlot('foo')).toBe(12182);
    expect(keyHashSlot('')).toBe(0);
  });

  it('hashes only the first non-empty {tag}', () => {
    expect(keyHashSlot('stt:{abc}:audio')).toBe(keyHashSlot('abc'));
    expect(keyHashSlot('stt:{abc}:audio')).toBe(keyHashSlot('stt:{abc}:result'));
    expect(keyHashSlot('{user1000}.following')).toBe(keyHashSlot('{user1000}.followers'));
    // An empty first tag `{}` means "no tag": the whole key is hashed.
    expect(keyHashSlot('foo{}{bar}')).toBe(keyHashSlot('foo{}{bar}'));
    expect(hashTagOf('foo{}{bar}')).toBeNull();
    expect(hashTagOf('foo{{bar}}zap')).toBe('{bar');
    expect(hashTagOf('foo{bar}{zap}')).toBe('bar');
  });

  it('hashes UTF-8 bytes, not UTF-16 code units', () => {
    // 'é' is two UTF-8 bytes; hashing its code unit would land elsewhere.
    expect(keyHashSlot('é')).toBe(keyHashSlot(Buffer.from('é', 'utf8')));
    expect(keyHashSlot('é')).not.toBe(keyHashSlot(Buffer.from([0xe9])));
  });
});

describe('assertSameSlot', () => {
  it('accepts zero, one, or several keys that share a tag', () => {
    expect(() => assertSameSlot([])).not.toThrow();
    expect(() => assertSameSlot(['a'])).not.toThrow();
    expect(() => assertSameSlot(['run:{r1}:seq', 'run:{r1}:events', 'run:{r1}:dedupe'])).not.toThrow();
  });

  it('refuses keys in different slots, naming the context and every key', () => {
    expect(() => assertSameSlot(['refresh-token:a', 'refresh-token-consumed:a'], 'EVAL')).toThrow(CrossSlotError);
    expect(() => assertSameSlot(['refresh-token:a', 'refresh-token-consumed:a'], 'EVAL')).toThrow(/EVAL.*refresh-token:a.*refresh-token-consumed:a/);
  });
});

describe('installSameSlotGuard (Cluster mode, the factory-level refusal of §5.2)', () => {
  interface FakeCommand {
    name: string;
    getKeys(): Array<string | Buffer>;
    reject(err: Error): void;
    promise: Promise<unknown>;
  }

  function command(name: string, keys: string[]): FakeCommand {
    let reject!: (err: Error) => void;
    const promise = new Promise((_resolve, rej) => {
      reject = rej;
    });
    return { name, getKeys: () => keys, reject, promise };
  }

  function fakeCluster() {
    const sent: string[] = [];
    const cluster = {
      sendCommand: vi.fn((cmd: FakeCommand) => {
        sent.push(cmd.name);
        return Promise.resolve('OK');
      }),
      duplicate: vi.fn((): unknown => fakeCluster().cluster),
    };
    return { cluster, sent };
  }

  it('passes single-key and same-slot commands through', async () => {
    const { cluster, sent } = fakeCluster();
    installSameSlotGuard(cluster);
    await expect(cluster.sendCommand(command('get', ['a']))).resolves.toBe('OK');
    await expect(cluster.sendCommand(command('eval', ['x:{s}:1', 'x:{s}:2']))).resolves.toBe('OK');
    expect(sent).toEqual(['get', 'eval']);
  });

  it('rejects a cross-slot command BEFORE it reaches a node', async () => {
    const { cluster, sent } = fakeCluster();
    installSameSlotGuard(cluster);
    await expect(cluster.sendCommand(command('eval', ['a', 'b']))).rejects.toThrow(CrossSlotError);
    expect(sent).toEqual([]);
  });

  it('guards the clients BullMQ and others derive with duplicate()', async () => {
    const { cluster } = fakeCluster();
    installSameSlotGuard(cluster);
    const dup = cluster.duplicate() as ReturnType<typeof fakeCluster>['cluster'];
    await expect(dup.sendCommand(command('del', ['a', 'b']))).rejects.toThrow(CrossSlotError);
  });

  it('is idempotent', async () => {
    const { cluster, sent } = fakeCluster();
    installSameSlotGuard(cluster);
    installSameSlotGuard(cluster);
    await cluster.sendCommand(command('get', ['a']));
    expect(sent).toEqual(['get']);
  });
});
