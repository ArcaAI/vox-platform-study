import { AI_TASK_KIND_BY_ROUTING_TASK_KEY, AiTaskKind, PLATFORM_DEFAULT_TASK_KEY_BY_KIND } from '@arcaai/domains';

/**
 * TASK-1166 OD-16 — the `isPlatformDefaultFor` response field, derived from the SYSTEM
 * `AiRoutingPolicy` default rows (OD-7). The `AiModel` column of that name is gone.
 *
 * READ: every kind. A model is the platform default for kind K when it holds a live SYSTEM default
 * row for ANY routing key that maps to K ({@link AI_TASK_KIND_BY_ROUTING_TASK_KEY}).
 * WRITE: only the kinds of {@link PLATFORM_DEFAULT_TASK_KEY_BY_KIND}; the others are set on the
 * routing policy itself.
 */
const KIND_ORDER: readonly AiTaskKind[] = Object.values(AiTaskKind) as AiTaskKind[];
const ELECTION_TASK_KEYS: ReadonlySet<string> = new Set(Object.values(PLATFORM_DEFAULT_TASK_KEY_BY_KIND) as string[]);

/** Every routing task key a platform default can be read from. */
export const PLATFORM_DEFAULT_READ_TASK_KEYS: readonly string[] = Object.keys(AI_TASK_KIND_BY_ROUTING_TASK_KEY);

/** The task kinds a platform-default election may WRITE. */
export const isPlatformDefaultKind = (kind: AiTaskKind): boolean => PLATFORM_DEFAULT_TASK_KEY_BY_KIND[kind] !== undefined;

/** De-duplicated, in the stable `AiTaskKind` declaration order. */
export const orderPlatformDefaultKinds = (kinds: readonly AiTaskKind[]): AiTaskKind[] => KIND_ORDER.filter((kind) => kinds.includes(kind));

type DefaultRow = { modelId?: string | null; taskKey: string };

/** model id → the kinds it is the platform default for, from SYSTEM default routing rows (every key). */
export function platformDefaultKindsByModel(rows: ReadonlyArray<DefaultRow>): Map<string, AiTaskKind[]> {
  const kinds = new Map<string, AiTaskKind[]>();
  for (const row of rows) {
    const kind = AI_TASK_KIND_BY_ROUTING_TASK_KEY[row.taskKey] as AiTaskKind | undefined;
    if (!kind || !row.modelId) continue;
    kinds.set(row.modelId, [...(kinds.get(row.modelId) ?? []), kind]);
  }
  for (const [modelId, held] of kinds) kinds.set(modelId, orderPlatformDefaultKinds(held));
  return kinds;
}

/** The rows a platform-default election wrote (its election keys) vs. every other default row. */
export function splitElectionRows<T extends DefaultRow>(rows: ReadonlyArray<T>): { election: T[]; other: T[] } {
  return {
    election: rows.filter((row) => ELECTION_TASK_KEYS.has(row.taskKey)),
    other: rows.filter((row) => !ELECTION_TASK_KEYS.has(row.taskKey)),
  };
}
