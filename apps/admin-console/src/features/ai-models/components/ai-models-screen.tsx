'use client';

import { useModelAccess } from '../api/hooks';
import { AiModelsSkeleton } from './ai-models-skeleton';
import { ManageModelsScreen } from './manage-models-screen';
import { TenantModelsScreen } from './tenant-models-screen';

/**
 * /ai-models (tier 20-29, TASK-1023). ONE route, two views: `GET admin/ai-models/access` decides.
 * A platform admin gets the Model registry; every other admin gets "Models" (TASK-1166 D-3): the
 * built-in models with a per-model switch, and their own. A failed access read fails closed to the
 * tenant view — least privilege, and the catalogue it reads only needs `read:AiModel`.
 */
export function AiModelsScreen() {
  const access = useModelAccess();
  if (access.isLoading) return <AiModelsSkeleton />;
  return access.data?.canManage ? <ManageModelsScreen /> : <TenantModelsScreen />;
}
