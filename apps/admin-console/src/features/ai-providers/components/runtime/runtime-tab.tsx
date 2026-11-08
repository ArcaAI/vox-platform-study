'use client';

import { IconServerOff } from '@tabler/icons-react';
import { EmptyState } from '@/shared/state/empty-state';
import type { ProviderGroup } from '../../model/provider-catalogue';
import { LmStudioRuntime } from './lm-studio-runtime';

/**
 * The Runtime tab of a provider whose type has a runtime (`PROVIDER_TYPES[type].hasRuntime`),
 * TASK-1166 (D-1).
 *
 * The serving-control plane the gateway exposes (`admin/inference-engines/lm-studio`) is
 * LM Studio-only, so LM Studio gets the controls and every other runtime type gets an honest empty
 * state — never a button with nothing behind it.
 */
export function RuntimeTab({ group }: { group: ProviderGroup }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-sm">Only LM Studio, Ollama and HOPE engines have a Runtime tab.</p>
      {group.providerType === 'lm-studio' ? (
        <LmStudioRuntime />
      ) : (
        <EmptyState
          icon={IconServerOff}
          title={`Runtime controls for ${group.typeLabel} are not available yet`}
          description="HOPE cannot load or unload models on this provider yet. Its models are listed on the Models tab."
        />
      )}
    </div>
  );
}
