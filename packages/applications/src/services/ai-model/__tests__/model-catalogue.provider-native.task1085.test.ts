/**
 * TASK-1085 — the catalogue names a model the way a test override addresses it.
 *
 * An agent / prompt test override takes `{ provider, model }` verbatim: the provider as apps/text
 * registers it and the PROVIDER-NATIVE model id (`AiModel.wireModelId`, the routed id). The picker
 * that fills it reads both off the catalogue row. The storage locator (`sourceUri`) is still never
 * projected — a row with no `wireModelId` answers `providerModelId: null` rather than leak it.
 */
import { describe, expect, it } from 'vitest';
import type { AiModelEntity } from '@arcaai/domains';
import { toCatalogueModel, type CatalogueModelContext } from '../model-catalogue.mapper';

const context: CatalogueModelContext = {
  providerId: 'hope',
  providerClass: 'cloud-platform',
  readiness: 'ready',
  readinessCheckedAt: null,
  readinessDetail: null,
  usable: true,
  unusableReason: null,
};

const entity = (overrides: Record<string, unknown>) =>
  ({
    id: 'm1',
    slug: 'gpt',
    name: 'GPT',
    description: null,
    taskType: 'TEXT_GENERATION',
    provider: 'openai',
    deploymentKind: 'CLOUD',
    availability: 'NOT_APPLICABLE',
    metaData: null,
    isPlatformDefaultFor: [],
    resourceStatus: 'ENABLED',
    wireModelId: 'gpt-5.4-mini',
    sourceUri: 'https://weights.internal/bucket/gpt',
    ...overrides,
  }) as unknown as AiModelEntity;

describe('toCatalogueModel — provider-native addressing (TASK-1085)', () => {
  it('exposes the provider-native model id and the wire provider a test override takes', () => {
    const model = toCatalogueModel(entity({}), context);
    expect(model.providerModelId).toBe('gpt-5.4-mini');
    expect(model.wireProvider).toBe('openai');
  });

  it('maps a text model`s provider the way apps/text registers it (`azure` → `azure-openai`)', () => {
    expect(toCatalogueModel(entity({ provider: 'azure' }), context).wireProvider).toBe('azure-openai');
    expect(toCatalogueModel(entity({ provider: 'azure', taskType: 'SUMMARIZATION' }), context).wireProvider).toBe('azure-openai');
  });

  it('leaves a non-text model`s provider unmapped', () => {
    expect(toCatalogueModel(entity({ provider: 'azure', taskType: 'AUTOMATIC_SPEECH_RECOGNITION' }), context).wireProvider).toBe('azure');
  });

  it('answers null — never the storage locator — when the row has no provider-native id', () => {
    const model = toCatalogueModel(entity({ wireModelId: null }), context);
    expect(model.providerModelId).toBeNull();
    expect(JSON.stringify(model)).not.toContain('weights.internal');
  });

  it('answers a null wire provider for a row naming no provider', () => {
    expect(toCatalogueModel(entity({ provider: null }), context).wireProvider).toBeNull();
  });
});
