'use client';

import type { ProviderGroup } from '../../model/provider-catalogue';

/**
 * The Runtime tab of a provider whose type has a runtime (`PROVIDER_TYPES[type].hasRuntime`).
 * PLACEHOLDER — lane W5-C1-R moves the LM Studio serving controls here from `features/inference-engines`.
 */
export function RuntimeTab({ group }: { group: ProviderGroup }) {
  return <p>{group.name}</p>;
}
