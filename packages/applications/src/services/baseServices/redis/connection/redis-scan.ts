/**
 * TASK-1184 W1 (OD-29) — keyspace walks without `KEYS`.
 *
 * `KEYS` is O(N) and blocks the server; on a Cluster it also sees one node only.
 * {@link scanKeys} walks the SCAN cursor and, when the client is an ioredis
 * `Cluster`, does so on EVERY master. Making the other SCAN sites use it is
 * wave W5b; rate limiting moved here first (OD-29).
 */

export interface ScanCapable {
  scan(cursor: string, match: 'MATCH', pattern: string, countToken: 'COUNT', count: number): Promise<[string, string[]]>;
}

interface ClusterLike {
  nodes(role: 'master'): ScanCapable[];
}

function isClusterLike(client: unknown): client is ClusterLike {
  return typeof (client as { nodes?: unknown }).nodes === 'function';
}

async function scanNode(node: ScanCapable, pattern: string, count: number, into: Set<string>): Promise<void> {
  let cursor = '0';
  do {
    const [next, keys] = await node.scan(cursor, 'MATCH', pattern, 'COUNT', count);
    for (const key of keys) into.add(key);
    cursor = next;
  } while (cursor !== '0');
}

/** Every key matching `pattern`, de-duplicated, across all masters of a Cluster. */
export async function scanKeys(client: ScanCapable, pattern: string, options: { count?: number } = {}): Promise<string[]> {
  const count = options.count ?? 200;
  const found = new Set<string>();
  const nodes = isClusterLike(client) ? client.nodes('master') : [client];
  await Promise.all(nodes.map((node) => scanNode(node, pattern, count, found)));
  return [...found];
}

/** Escape glob metacharacters so a caller-supplied fragment matches literally in MATCH/KEYS patterns. */
export function escapeGlob(fragment: string): string {
  return fragment.replace(/[\\*?[\]]/g, '\\$&');
}
