import { describe, expect, it, vi } from 'vitest';
import { ensureConsumerGroup, finiteBlockMs, isNoGroupError, MAX_BLOCK_MS } from '../connection/redis-blocking';

/**
 * TASK-1184 W1 — blocking-reader discipline: a BLOCK is always finite, and a
 * consumer group that vanished (a failover to a replica that never saw it,
 * a trimmed stream) is recreated instead of failing the reader.
 */
describe('finiteBlockMs', () => {
  it('never blocks forever: BLOCK 0, negative, NaN and undefined become the cap', () => {
    expect(finiteBlockMs(0)).toBe(MAX_BLOCK_MS);
    expect(finiteBlockMs(-1)).toBe(MAX_BLOCK_MS);
    expect(finiteBlockMs(Number.NaN)).toBe(MAX_BLOCK_MS);
    expect(finiteBlockMs(undefined)).toBe(MAX_BLOCK_MS);
  });
  it('keeps a finite request under the cap, clamps one above it', () => {
    expect(finiteBlockMs(500)).toBe(500);
    expect(finiteBlockMs(MAX_BLOCK_MS * 10)).toBe(MAX_BLOCK_MS);
    expect(finiteBlockMs(10_000, 2_000)).toBe(2_000);
  });
});

describe('isNoGroupError', () => {
  it('recognises the server reply in any case, and nothing else', () => {
    expect(isNoGroupError(new Error("NOGROUP No such key 'stt:result:x' or consumer group 'g' in XREADGROUP"))).toBe(true);
    expect(isNoGroupError('nogroup whatever')).toBe(true);
    expect(isNoGroupError(new Error('BUSYGROUP Consumer Group name already exists'))).toBe(false);
  });
});

describe('ensureConsumerGroup', () => {
  it('creates the group with MKSTREAM at the given id', async () => {
    const client = { xgroup: vi.fn().mockResolvedValue('OK') };
    await expect(ensureConsumerGroup(client, 's', 'g', '0')).resolves.toBe('created');
    expect(client.xgroup).toHaveBeenCalledWith('CREATE', 's', 'g', '0', 'MKSTREAM');
  });
  it('an existing group (BUSYGROUP) is success: its Redis-owned cursor is kept', async () => {
    const client = { xgroup: vi.fn().mockRejectedValue(new Error('BUSYGROUP Consumer Group name already exists')) };
    await expect(ensureConsumerGroup(client, 's', 'g', '0')).resolves.toBe('exists');
  });
  it('any other failure is reported, not thrown (the reader retries)', async () => {
    const onError = vi.fn();
    const client = { xgroup: vi.fn().mockRejectedValue(new Error('LOADING Redis is loading the dataset')) };
    await expect(ensureConsumerGroup(client, 's', 'g', '$', onError)).resolves.toBe('failed');
    expect(onError).toHaveBeenCalledWith('LOADING Redis is loading the dataset');
  });
});
