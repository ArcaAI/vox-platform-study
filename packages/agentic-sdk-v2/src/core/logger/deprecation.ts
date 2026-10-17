/**
 * @arcaai/vox - one-time deprecation notices (TASK-1071 OD-4).
 *
 * Once per page per key: a warning per construction would flood the console on every provider
 * re-mount (React Strict Mode mounts twice); silence would let a removal arrive unannounced.
 */

const warned = new Set<string>();

export function warnDeprecatedOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  try {
    console.warn(`[@arcaai/vox] ${key} is deprecated (TASK-1071). ${message}`);
  } catch {
    // A console that throws must not break transport construction.
  }
}
