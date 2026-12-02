/**
 * TASK-1184 W2b (§5.3) — `WAITAOF` after a probe write, on a connection that is NOT the audio writer.
 *
 * `WAITAOF` blocks the connection it runs on (measured on the test Redis: a PING queued behind
 * `WAITAOF 0 1 300` answered after 309 ms), so it cannot share the audio writer without stalling
 * every XADD behind it. A client's `WAITAOF` covers the replication offset of that client's last
 * write — a GLOBAL offset — so a probe write on a sibling connection, issued after the XADDs
 * resolved, has an offset at or above theirs, and a met wait on it covers them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'ioredis';
import { aofProbeKeyFor, parseWaitAofReply, probeAndWaitAof, waitAofMet } from '../connection/redis-waitaof';
import { COMMAND_TIMEOUT_MS } from '../connection/redis-client.factory';
import { keyHashSlot } from '../connection/redis-slot';

describe('redis-waitaof', () => {
  it('parses the two-integer reply [numlocal, numreplicas]', () => {
    expect(parseWaitAofReply([1, 2])).toEqual({ local: 1, replicas: 2 });
    expect(parseWaitAofReply(['1', '0'])).toEqual({ local: 1, replicas: 0 });
  });

  it('refuses a reply that is not two integers', () => {
    expect(() => parseWaitAofReply('OK')).toThrow(/WAITAOF/);
    expect(() => parseWaitAofReply([1])).toThrow(/WAITAOF/);
    expect(() => parseWaitAofReply([1, 'x'])).toThrow(/WAITAOF/);
  });

  it('is met only when BOTH counts reach what was asked (a short reply is unmet)', () => {
    expect(waitAofMet({ local: 1, replicas: 1 }, 1, 1)).toBe(true);
    expect(waitAofMet({ local: 1, replicas: 2 }, 1, 1)).toBe(true);
    expect(waitAofMet({ local: 1, replicas: 0 }, 1, 1)).toBe(false);
    expect(waitAofMet({ local: 0, replicas: 1 }, 1, 1)).toBe(false);
    expect(waitAofMet({ local: 1, replicas: 0 }, 1, 0)).toBe(true);
  });

  it('the probe key hashes to the SAME Cluster slot as the key it stands for (tagged and untagged)', () => {
    for (const key of ['stt:{0192f6a1-7c2e}:audio', 'stt:audio:legacy-session-1', 'gw-pod-7']) {
      const probe = aofProbeKeyFor(key);
      expect(probe).not.toBe(key);
      expect(keyHashSlot(probe)).toBe(keyHashSlot(key));
    }
  });

  it('sends the probe write, then WAITAOF numlocal numreplicas timeout, on the same connection, in that order', async () => {
    const calls: string[] = [];
    const target = {
      set: vi.fn(async (...args: unknown[]) => {
        calls.push(`SET ${args.join(' ')}`);
        return 'OK';
      }),
      call: vi.fn(async (...args: unknown[]) => {
        calls.push(args.join(' '));
        return [1, 1];
      }),
    };
    const reply = await probeAndWaitAof(target, 'hope:aof-probe:{p}', 1, 1, 2000);
    expect(reply).toEqual({ local: 1, replicas: 1 });
    expect(calls[0]).toMatch(/^SET hope:aof-probe:\{p\} \S+ PX \d+$/);
    expect(calls[1]).toBe('WAITAOF 1 1 2000');
  });

  it('propagates an error reply (e.g. AOF disabled) instead of reading it as durable', async () => {
    const target = {
      set: vi.fn().mockResolvedValue('OK'),
      call: vi.fn().mockRejectedValue(new Error('ERR WAITAOF cannot be used when numlocal is set but appendonly is disabled.')),
    };
    await expect(probeAndWaitAof(target, 'k', 1, 0, 100)).rejects.toThrow(/appendonly/);
  });

  /**
   * TASK-1184 W8 F7 — the durability connection is a `command`-role client, which now carries a
   * {@link COMMAND_TIMEOUT_MS} per-command deadline. `WAITAOF` legitimately waits up to its own
   * server-side timeout (the governed `sttStreaming.audioDurabilityTimeoutMs`, up to 10 s), so it
   * must not be cut at 2.5 s: it is sent pre-armed with `timeoutMs + COMMAND_TIMEOUT_MS`, and the
   * connection's deadline (ioredis arms only the FIRST timer on a command) no longer applies to it.
   */
  describe('the WAITAOF client deadline (TASK-1184 W8 F7)', () => {
    afterEach(() => vi.useRealTimers());

    /** A target that behaves like ioredis' `sendCommand` on a `command`-role connection: it arms the connection deadline, and nothing answers. */
    function deadLinkTarget() {
      const sent: Command[] = [];
      return {
        sent,
        set: vi.fn().mockResolvedValue('OK'),
        call: vi.fn(),
        sendCommand: vi.fn((command: Command) => {
          command.setTimeout(COMMAND_TIMEOUT_MS);
          sent.push(command);
          return command.promise;
        }),
      };
    }

    it('sends WAITAOF numlocal numreplicas timeout as a command on the same connection (not through call)', async () => {
      const target = {
        set: vi.fn().mockResolvedValue('OK'),
        call: vi.fn(),
        sendCommand: vi.fn((command: Command) => {
          command.resolve([1, 0]);
          return command.promise;
        }),
      };
      await expect(probeAndWaitAof(target, 'k', 1, 0, 5000)).resolves.toEqual({ local: 1, replicas: 0 });
      const [command] = target.sendCommand.mock.calls[0] as [Command];
      expect(command.name).toBe('WAITAOF');
      expect(command.args).toEqual(['1', '0', '5000']);
      expect(target.call).not.toHaveBeenCalled();
    });

    it('a wait longer than the connection deadline is NOT cut at COMMAND_TIMEOUT_MS', async () => {
      vi.useFakeTimers();
      const target = deadLinkTarget();
      const settled = vi.fn();
      void probeAndWaitAof(target, 'k', 1, 1, 8_000).then(settled, settled);
      await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS + 500);
      expect(settled).not.toHaveBeenCalled();
    });

    it('still fails on a dead link, at its own server timeout + COMMAND_TIMEOUT_MS', async () => {
      vi.useFakeTimers();
      const target = deadLinkTarget();
      const outcome = probeAndWaitAof(target, 'k', 1, 1, 8_000).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(8_000 + COMMAND_TIMEOUT_MS - 1);
      await vi.advanceTimersByTimeAsync(2);
      const error = await outcome;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Command timed out');
    });
  });
});
