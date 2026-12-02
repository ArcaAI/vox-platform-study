import { describe, expect, it, vi } from 'vitest';
import { escapeGlob, scanKeys } from '../connection/redis-scan';

/** TASK-1184 W1 (OD-29) — SCAN instead of KEYS, on every master when the client is a Cluster. */
function node(pages: Array<[string, string[]]>) {
  const scan = vi.fn();
  for (const p of pages) scan.mockResolvedValueOnce(p);
  return { scan };
}

describe('scanKeys', () => {
  it('follows the cursor to 0 and passes MATCH/COUNT', async () => {
    const client = node([
      ['7', ['a:1']],
      ['0', ['a:2']],
    ]);
    await expect(scanKeys(client, 'a:*', { count: 50 })).resolves.toEqual(['a:1', 'a:2']);
    expect(client.scan).toHaveBeenNthCalledWith(1, '0', 'MATCH', 'a:*', 'COUNT', 50);
    expect(client.scan).toHaveBeenNthCalledWith(2, '7', 'MATCH', 'a:*', 'COUNT', 50);
  });

  it('de-duplicates keys SCAN returned twice across a rehash', async () => {
    const client = node([
      ['3', ['a:1']],
      ['0', ['a:1', 'a:2']],
    ]);
    await expect(scanKeys(client, 'a:*')).resolves.toEqual(['a:1', 'a:2']);
  });

  it('on a Cluster, scans every master — a plain SCAN only sees one node', async () => {
    const m0 = node([['0', ['a:1']]]);
    const m1 = node([['0', ['a:2']]]);
    const cluster = { scan: vi.fn(), nodes: vi.fn().mockReturnValue([m0, m1]) };
    await expect(scanKeys(cluster, 'a:*')).resolves.toEqual(['a:1', 'a:2']);
    expect(cluster.nodes).toHaveBeenCalledWith('master');
    expect(cluster.scan).not.toHaveBeenCalled();
  });
});

describe('escapeGlob', () => {
  it('makes every glob metacharacter literal', () => {
    expect(escapeGlob('user:*?[x]\\')).toBe('user:\\*\\?\\[x\\]\\\\');
    expect(escapeGlob('plain:key')).toBe('plain:key');
  });
});
