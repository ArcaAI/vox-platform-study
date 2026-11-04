/**
 * BUG-099 — the console's "Cloud provider" tab vs the gateway it posts to.
 *
 * The console cannot import this package (BFF boundary), and the facts a cloud row needs
 * (`libraryName`, `servedBy`, `category`, the fixed columns) have no route that serves them. So
 * `cloud-model-wiring.ts` mirrors them, and this test pins the mirror to the two things that can
 * actually disagree with it:
 *
 *  - `buildByoModelProps`: the shape a tenant's declared cloud model takes. A platform row must be
 *    the same row, so a model reaches the same loader whichever tier registered it.
 *  - `CreateModelRequest`: the validation of the route the tab posts to, with the global pipe's options.
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { BYO_DECLARABLE_SERVICES, buildByoModelProps, byoModelSlug } from '../../../ai-provider-connection/byo-model-declaration';
import { CLOUD_BYO_PROVIDERS } from '../../../ai-provider-connection/constants';
import { CreateModelRequest } from '../create-model.request';
import {
  CLOUD_MODEL_SERVICES,
  buildCloudModelRequest,
  cloudLibraryFor,
  cloudModelSlug,
} from '../../../../../../../apps/admin-console/src/features/ai-models/components/cloud-model-wiring';

const pairs = BYO_DECLARABLE_SERVICES.flatMap((service) => CLOUD_BYO_PROVIDERS[service].map((provider) => ({ service, provider })));

describe('cloud-model-wiring — console mirror vs gateway', () => {
  it('names exactly the capabilities a declared cloud row can serve', () => {
    expect([...CLOUD_MODEL_SERVICES].sort()).toEqual([...BYO_DECLARABLE_SERVICES].sort());
  });

  it.each(pairs)('$service:$provider builds the same row a tenant declaration builds', ({ service, provider }) => {
    const wireModelId = 'vendor-model-1';
    const body = buildCloudModelRequest({
      service,
      provider,
      library: cloudLibraryFor(service, provider)!,
      wireModelId,
      name: 'Vendor model',
      taskType: 'TEXT_GENERATION',
      slug: 'vendor-model-1',
    });
    const declared = buildByoModelProps({
      service,
      provider,
      tenantId: 'tenant',
      connectionId: 'connection',
      slug: 'vendor-model-1',
      entry: { wireModelId, name: 'Vendor model', taskType: 'TEXT_GENERATION' as never },
    });
    for (const field of ['category', 'modelType', 'source', 'sourceUri', 'format', 'libraryName', 'servedBy', 'deploymentKind', 'wireModelId', 'provider', 'computeType'] as const) {
      expect(body[field], field).toEqual(declared[field]);
    }
  });

  it.each(pairs)('$service:$provider passes the validation of POST admin/ai-models', async ({ service, provider }) => {
    const wireModelId = 'Vendor Model:1.5';
    const body = buildCloudModelRequest({
      service,
      provider,
      library: cloudLibraryFor(service, provider)!,
      wireModelId,
      name: 'Vendor model',
      taskType: 'TEXT_GENERATION',
      slug: cloudModelSlug(provider, wireModelId),
    });
    const errors = await validate(plainToInstance(CreateModelRequest, body), { whitelist: true, forbidNonWhitelisted: true });
    expect(errors.map((error) => error.property)).toEqual([]);
  });

  it('derives the same slug a tenant declaration derives', () => {
    for (const wireId of ['gpt-4o', 'saaras:v4', 'MAI-Transcribe-1.5', 'anthropic.claude-3-5-sonnet-20241022-v2:0']) {
      expect(cloudModelSlug('openai', wireId)).toBe(byoModelSlug('openai', wireId));
    }
  });
});
