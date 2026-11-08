import { AiTaskKind, PLATFORM_DEFAULT_TASK_KEY_BY_KIND } from '@arcaai/domains';

/**
 * TASK-1166 OD-16 — the `isPlatformDefaultFor` response field, derived from the SYSTEM
 * `AiRoutingPolicy` default rows (OD-7). The `AiModel` column of that name is gone.
 *
 * Only the election keys of {@link PLATFORM_DEFAULT_TASK_KEY_BY_KIND} count: a default row for any
 * other task key (a guardrail lane, an NLP head) is a routing election, not a platform default.
 */
const KIND_ORDER: readonly AiTaskKind[] = Object.keys(PLATFORM_DEFAULT_TASK_KEY_BY_KIND) as AiTaskKind[];
const KIND_BY_TASK_KEY: ReadonlyMap<string, AiTaskKind> = new Map(KIND_ORDER.map((kind) => [PLATFORM_DEFAULT_TASK_KEY_BY_KIND[kind]!, kind]));

/** The routing task keys a platform-default election lives on. */
export const PLATFORM_DEFAULT_TASK_KEYS: readonly string[] = [...KIND_BY_TASK_KEY.keys()];

/** The task kinds that have a platform-default election at all. */
export const isPlatformDefaultKind = (kind: AiTaskKind): boolean => PLATFORM_DEFAULT_TASK_KEY_BY_KIND[kind] !== undefined;

/** De-duplicated, in the stable {@link PLATFORM_DEFAULT_TASK_KEY_BY_KIND} order. */
export const orderPlatformDefaultKinds = (kinds: readonly AiTaskKind[]): AiTaskKind[] => KIND_ORDER.filter((kind) => kinds.includes(kind));

/** model id → the kinds it is the platform default for, from SYSTEM default routing rows. */
export function platformDefaultKindsByModel(rows: ReadonlyArray<{ modelId?: string | null; taskKey: string }>): Map<string, AiTaskKind[]> {
  const kinds = new Map<string, AiTaskKind[]>();
  for (const row of rows) {
    const kind = KIND_BY_TASK_KEY.get(row.taskKey);
    if (!kind || !row.modelId) continue;
    kinds.set(row.modelId, [...(kinds.get(row.modelId) ?? []), kind]);
  }
  for (const [modelId, held] of kinds) kinds.set(modelId, orderPlatformDefaultKinds(held));
  return kinds;
}
