'use client';

import { useMemo } from 'react';
import { useModelCatalogue } from '@/shared/catalog';
import type { CatalogueModel, CatalogueProvider } from '@/shared/catalog';
import { optionValue, type CandidateOption, type RoutingRow, type TaskInfo } from '../api/types';

const EMBEDDING_TASK_TYPE = 'FEATURE_EXTRACTION';

function toOption(model: CatalogueModel, provider: CatalogueProvider | undefined): CandidateOption {
  const providerName = provider?.connectionName?.trim() || provider?.name || model.provider || undefined;
  return {
    modelId: model.id,
    providerConnectionId: provider?.connectionId ?? null,
    modelName: model.slug,
    providerName,
    label: providerName ? `${model.slug} · ${providerName}` : model.slug,
  };
}

export interface Candidates {
  isPending: boolean;
  error: Error | null;
  /** Usable models able to serve the task. */
  forTask: (task: TaskInfo) => CandidateOption[];
  /** The model and provider a row names, from the catalogue first and its own label second. */
  describe: (row: Pick<RoutingRow, 'modelId' | 'providerConnectionId' | 'displayName'>) => { name: string; provider: string | null };
  /** The platform's embeddings model, if the catalogue lists one. */
  embeddings: { name: string; provider: string | null; usable: boolean } | null;
  /** Option for a row, so an editor can start from what is saved. */
  optionFor: (row: Pick<RoutingRow, 'modelId' | 'providerConnectionId' | 'displayName'>) => CandidateOption;
}

/** Models a task default may name, resolved from `GET admin/ai-models/catalogue`. */
export function useCandidates(): Candidates {
  const catalogue = useModelCatalogue();
  return useMemo(() => {
    const providers = new Map((catalogue.data?.providers ?? []).map((provider) => [provider.id, provider]));
    const models = catalogue.data?.models ?? [];
    const byId = new Map(models.map((model) => [model.id, model]));
    const optionOf = (model: CatalogueModel) => toOption(model, providers.get(model.providerId));
    const fallbackOption = (row: Pick<RoutingRow, 'modelId' | 'providerConnectionId' | 'displayName'>): CandidateOption => ({
      modelId: row.modelId ?? '',
      providerConnectionId: row.providerConnectionId ?? null,
      label: row.displayName ?? 'Unnamed model',
      modelName: row.displayName?.split(' · ')[0] ?? 'Unnamed model',
      providerName: row.displayName?.split(' · ')[1],
    });
    const optionFor: Candidates['optionFor'] = (row) => {
      const model = row.modelId ? byId.get(row.modelId) : undefined;
      if (!model) return fallbackOption(row);
      const option = optionOf(model);
      // The row's own connection wins over the catalogue's, which names only the model's default one.
      return row.providerConnectionId ? { ...option, providerConnectionId: row.providerConnectionId } : option;
    };
    const embeddingModel = models.find((model) => model.taskType === EMBEDDING_TASK_TYPE);
    return {
      isPending: catalogue.isPending,
      error: (catalogue.error as Error | null) ?? null,
      forTask: (task) => models.filter((model) => model.taskType === task.modelType && model.usable).map(optionOf),
      describe: (row) => {
        const option = optionFor(row);
        return { name: option.modelName ?? option.label, provider: option.providerName ?? null };
      },
      embeddings: embeddingModel ? { name: embeddingModel.slug, provider: optionOf(embeddingModel).providerName ?? null, usable: embeddingModel.usable } : null,
      optionFor,
    };
  }, [catalogue.data, catalogue.isPending, catalogue.error]);
}

export { optionValue };
