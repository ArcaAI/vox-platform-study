/**
 * Stable React keys for section declarations (TASK-1080 F39). A section is a plain wire object with no id
 * of its own, and the editor changes it by replacing the object, so an index key hands one section's open
 * accordion / focus state to its neighbour on every move or delete. The key travels with the OBJECT via a
 * WeakMap: an edit copies it onto the replacement, a move leaves the object untouched, a removal drops it.
 */
const keys = new WeakMap<object, string>();
let sequence = 0;

export function stableKey(item: object): string {
  let key = keys.get(item);
  if (!key) {
    sequence += 1;
    key = `section-${sequence}`;
    keys.set(item, key);
  }
  return key;
}

/** Give `to` the identity of `from` (used when an edit replaces the object). */
export function carryKey<T extends object>(from: object, to: T): T {
  keys.set(to, stableKey(from));
  return to;
}
