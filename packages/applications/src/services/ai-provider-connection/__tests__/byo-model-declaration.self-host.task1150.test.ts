/**
 * TASK-1150 AC-12, C-3 — what a model registered on a tenant's own endpoint looks like.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { AiDeploymentKind, AiModelAvailability, AiModelFactory, ModelTaskType } from '@arcaai/domains';
import { buildByoModelProps, byoLibraryFor } from '../byo-model-declaration';
import { AiProviderConnectionDtoMapper } from '../ai-provider-connection.dto.mapper';
import { DeclareConnectionModelsRequest } from '../dto/declare-connection-models.request';
import { AI_MODEL_LIBRARIES, AI_MODEL_PROVIDERS } from '../../ai-model/constants';
import { isKnownProvider } from '../../usageLedger/vocabulary';

const TENANT = '11111111-1111-1111-1111-111111111111';
const CONNECTION = '33333333-3333-3333-3333-333333333333';
const ID = 'openai-compatible';

function props(service: 'llm' | 'stt' | 'tts', taskType: ModelTaskType, provider = ID, capabilities?: Record<string, unknown>) {
  return buildByoModelProps({
    service,
    provider,
    tenantId: TENANT,
    connectionId: CONNECTION,
    slug: 'hospital-gpu-llama-3',
    entry: { wireModelId: 'llama-3', name: 'Llama 3', taskType, ...(capabilities ? { capabilities } : {}) },
  });
}

describe('buildByoModelProps', () => {
  it.each([
    ['llm', ModelTaskType.TEXT_GENERATION, 'text'],
    ['stt', ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION, 'stt'],
    ['tts', ModelTaskType.TEXT_TO_SPEECH, 'tts'],
  ] as const)('%s: SELF_HOSTED, bound, served by the owning service', (service, taskType, servedBy) => {
    const built = props(service, taskType);
    expect(built.deploymentKind).toBe(AiDeploymentKind.SELF_HOSTED);
    expect(built.libraryName).toBe(ID);
    expect(built.provider).toBe(ID);
    expect(built.sourceConnectionId).toBe(CONNECTION);
    expect(built.servedBy).toBe(servedBy);
    expect(built.wireModelId).toBe('llama-3');
    expect(built.bucketPrefix ?? null).toBeNull();
  });

  it('a cloud row is unchanged', () => {
    const built = props('llm', ModelTaskType.TEXT_GENERATION, 'azure');
    expect(built.deploymentKind).toBe(AiDeploymentKind.CLOUD);
    expect(built.computeType).toBe('cloud');
    expect(built.libraryName).toBe('azure-openai');
  });

  it('the library has no row for a service that may not hold it', () => {
    expect(byoLibraryFor('llm', ID)).toBe(ID);
    expect(byoLibraryFor('stt', ID)).toBe(ID);
    expect(byoLibraryFor('tts', ID)).toBe(ID);
  });

  it('carries capabilities in _metadata', () => {
    const built = props('llm', ModelTaskType.TEXT_GENERATION, ID, { contextLength: 8192, structuredOutput: 'json_schema' });
    expect(built.metaData).toEqual({ capabilities: { contextLength: 8192, structuredOutput: 'json_schema' } });
  });
});

describe('AiModelFactory availability', () => {
  it('a row naming a connection with no weights is NOT_APPLICABLE, so it never sits at UNKNOWN', () => {
    const model = AiModelFactory.CreateAiModel(props('llm', ModelTaskType.TEXT_GENERATION));
    expect(model.availability).toBe(AiModelAvailability.NOT_APPLICABLE);
    expect(model.deploymentKind).toBe(AiDeploymentKind.SELF_HOSTED);
    expect(() => model.validate()).not.toThrow();
  });

  it('a platform self-hosted row still starts UNKNOWN', () => {
    const built = { ...props('llm', ModelTaskType.TEXT_GENERATION), sourceConnectionId: null };
    expect(AiModelFactory.CreateAiModel(built).availability).toBe(AiModelAvailability.UNKNOWN);
  });

  it('a row with a connection AND a bucket identity has weights to measure', () => {
    const built = { ...props('llm', ModelTaskType.TEXT_GENERATION), bucketPrefix: 'models/x/1' };
    expect(AiModelFactory.CreateAiModel(built).availability).toBe(AiModelAvailability.UNKNOWN);
  });

  it('a cloud row is still NOT_APPLICABLE', () => {
    expect(AiModelFactory.CreateAiModel(props('llm', ModelTaskType.TEXT_GENERATION, 'azure')).availability).toBe(AiModelAvailability.NOT_APPLICABLE);
  });
});

describe('the vocabulary copies', () => {
  it('the provider and the library are known', () => {
    expect(AI_MODEL_PROVIDERS).toContain(ID);
    expect(AI_MODEL_LIBRARIES).toContain(ID);
    expect(isKnownProvider(ID)).toBe(true);
  });

  it('the seed mirror agrees', async () => {
    const seed = await import('../../../../../database/src/prisma/db_main/seed/ai-models/shared');
    expect(seed.AI_MODEL_PROVIDERS).toContain(ID);
    expect(seed.AI_MODEL_LIBRARIES).toContain(ID);
  });
});

describe('C-3 capabilities on the request DTO', () => {
  const errorsOf = async (capabilities: Record<string, unknown>) => {
    const dto = plainToInstance(DeclareConnectionModelsRequest, {
      models: [{ wireModelId: 'm', name: 'M', taskType: ModelTaskType.TEXT_GENERATION, capabilities }],
    });
    const leaves = (errors: ValidationError[]): string[] => errors.flatMap((e) => (e.children?.length ? leaves(e.children) : [e.property]));
    return leaves(await validate(dto));
  };

  it('accepts the whole contract', async () => {
    expect(
      await errorsOf({
        contextLength: 8192,
        supportsStreaming: true,
        structuredOutput: 'json_schema',
        voices: ['alloy'],
        audioFormats: ['pcm', 'wav', 'mp3'],
        supportedGenerationParams: ['temperature'],
      }),
    ).toEqual([]);
  });

  it.each([
    [{ contextLength: 0 }, 'contextLength'],
    [{ contextLength: 1.5 }, 'contextLength'],
    [{ supportsStreaming: 'yes' }, 'supportsStreaming'],
    [{ structuredOutput: 'grammar' }, 'structuredOutput'],
    [{ voices: [1] }, 'voices'],
    [{ audioFormats: ['flac'] }, 'audioFormats'],
  ])('refuses %j', async (capabilities, property) => {
    expect(await errorsOf(capabilities)).toContain(property);
  });

  it('the response projects them, field by field', () => {
    const model = AiModelFactory.CreateAiModel(
      props('tts', ModelTaskType.TEXT_TO_SPEECH, ID, { contextLength: 10, supportsStreaming: false, structuredOutput: 'none', voices: ['alloy'], audioFormats: ['mp3'], secret: 'x' }),
    );
    expect(AiProviderConnectionDtoMapper.toModel(model).capabilities).toEqual({
      contextLength: 10,
      supportsStreaming: false,
      structuredOutput: 'none',
      voices: ['alloy'],
      audioFormats: ['mp3'],
    });
  });
});
