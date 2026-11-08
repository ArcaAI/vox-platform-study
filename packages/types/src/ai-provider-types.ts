/**
 * TASK-1166 (D-1, OD-2) — the self-hosted provider TYPES, declared once.
 *
 * A provider type says which adapter and which console tabs a self-hosted provider gets. These are
 * code behaviours, not configuration, so they are a code constant; hosts, models and limits stay
 * DB configuration on the connection row.
 *
 * Two kinds of connection row carry a type:
 *   - a SYSTEM or tenant `openai-compatible` row stores it in `AiProviderConnection.providerType`;
 *   - the engine rows that predate this ticket (`ollama`, `lm-studio` / `lmstudio`, `vllm`,
 *     `llama-cpp`) keep their own provider id (OD-2, no data migration) and are PRESENTED with the
 *     type whose `legacyProviderIds` names it.
 *
 * Every TS list of engine provider ids derives from this module (AC-A6). A drift test fails when a
 * second literal list appears in the files that used to declare one.
 */

/** `self-hosted` is the only kind a type has today; the cloud vendors are not provider types. */
export type ProviderTypeKind = 'self-hosted';

export interface ProviderTypeSpec {
  readonly kind: ProviderTypeKind;
  /** The provider answers `GET /v1/models`, so its models can be listed before they are registered. */
  readonly discoverable: boolean;
  /** The provider detail page has a Runtime tab (load, unload, serving controls). */
  readonly hasRuntime: boolean;
  /** Registering a model needs an explicit context length: the server does not report a usable one. */
  readonly requiresContextLength: boolean;
  /**
   * Engine provider ids that predate this ticket and are presented as this type (OD-2). The FIRST
   * entry is the canonical id; later entries are stored spelling aliases (`lmstudio`).
   */
  readonly legacyProviderIds: readonly string[];
}

export const PROVIDER_TYPES = Object.freeze({
  ollama: Object.freeze({
    kind: 'self-hosted',
    discoverable: true,
    hasRuntime: true,
    requiresContextLength: true,
    legacyProviderIds: Object.freeze(['ollama'] as const),
  }),
  'lm-studio': Object.freeze({
    kind: 'self-hosted',
    discoverable: true,
    hasRuntime: true,
    requiresContextLength: true,
    legacyProviderIds: Object.freeze(['lm-studio', 'lmstudio'] as const),
  }),
  'hope-vllm': Object.freeze({
    kind: 'self-hosted',
    discoverable: true,
    hasRuntime: true,
    requiresContextLength: false,
    legacyProviderIds: Object.freeze(['vllm'] as const),
  }),
  'hope-llama-cpp': Object.freeze({
    kind: 'self-hosted',
    discoverable: true,
    hasRuntime: true,
    requiresContextLength: false,
    legacyProviderIds: Object.freeze(['llama-cpp'] as const),
  }),
  custom: Object.freeze({
    kind: 'self-hosted',
    discoverable: true,
    hasRuntime: false,
    requiresContextLength: false,
    legacyProviderIds: Object.freeze([] as const),
  }),
} as const satisfies Readonly<Record<string, ProviderTypeSpec>>);

export type ProviderTypeId = keyof typeof PROVIDER_TYPES;

/** Every provider type id, in declaration order. */
export const PROVIDER_TYPE_IDS = Object.freeze(Object.keys(PROVIDER_TYPES) as ProviderTypeId[]);

/** An engine provider id that predates TASK-1166, aliases included (`lmstudio`). */
export type LegacyEngineProviderId = (typeof PROVIDER_TYPES)[ProviderTypeId]['legacyProviderIds'][number];

/** The canonical id of each legacy engine (no aliases). */
export type CanonicalEngineProviderId = Exclude<(typeof PROVIDER_TYPES)[ProviderTypeId]['legacyProviderIds'][0], undefined>;

export function isProviderTypeId(value: unknown): value is ProviderTypeId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PROVIDER_TYPES, value);
}

/** Every legacy engine provider id, aliases included, in declaration order. */
export const LEGACY_ENGINE_PROVIDER_IDS: readonly LegacyEngineProviderId[] = Object.freeze(
  PROVIDER_TYPE_IDS.flatMap((id) => [...PROVIDER_TYPES[id].legacyProviderIds] as LegacyEngineProviderId[]),
);

/** The canonical engine provider ids of the DISCOVERABLE types, in declaration order. */
export const DISCOVERABLE_ENGINE_PROVIDER_IDS: readonly CanonicalEngineProviderId[] = Object.freeze(
  PROVIDER_TYPE_IDS.filter((id) => PROVIDER_TYPES[id].discoverable && PROVIDER_TYPES[id].legacyProviderIds.length > 0).map(
    (id) => PROVIDER_TYPES[id].legacyProviderIds[0] as CanonicalEngineProviderId,
  ),
);

/** The provider type a legacy engine row is presented as, or `null` for any other provider id. */
export function providerTypeOfLegacyProvider(provider: string | null | undefined): ProviderTypeId | null {
  if (!provider) return null;
  return PROVIDER_TYPE_IDS.find((id) => (PROVIDER_TYPES[id].legacyProviderIds as readonly string[]).includes(provider)) ?? null;
}
