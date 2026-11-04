'use client';

import { useFeatureGates } from '@/shared/feature-gates/use-feature-gates';
import { TENANT_SELF_HOSTED_INFERENCE_GATE } from '../api/types';

/**
 * Whether a platform admin has left self-hosted inference ON for this tenant (A-1, ships ON).
 *
 * The opposite of the console's other gates: those fail CLOSED (an unknown value hides the screen),
 * this one is `open-to-default` on the gateway, so only an explicit `false` hides the panel. A key
 * that is missing, still loading or failed to load reads as available, and the gateway has the last
 * word: a save it refuses with `TENANT_SELF_HOSTED_INFERENCE_DISABLED` is shown in the form.
 */
export function useSelfHostedAvailable(): { available: boolean; isLoading: boolean } {
  const { gates, isLoading } = useFeatureGates();
  return { available: (gates as Readonly<Record<string, boolean | undefined>>)[TENANT_SELF_HOSTED_INFERENCE_GATE] !== false, isLoading };
}
