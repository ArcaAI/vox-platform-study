import { AiModelEntity, AiProviderConnectionEntity } from '@arcaai/domains';
import { AiProviderConnectionResponse, ConnectionModelResponse } from './dto';
import { isKeylessSelfHostConnection, sanitizeProviderExtras } from './provider-extras';
import { isProviderTypeId, providerTypeOfLegacyProvider, type ProviderTypeId } from './constants';

/** TASK-1166 (OD-2) — the stored type of an `openai-compatible` row, else the type an engine row is presented as. */
function presentedProviderType(provider: string, stored: string | null | undefined): ProviderTypeId | null {
  return isProviderTypeId(stored) ? stored : providerTypeOfLegacyProvider(provider);
}

/**
 * Entity → masked response projection.
 *
 * The ONLY place a connection entity becomes client-visible. `encryptedApiKey`
 * is never copied onto the response — presence is reported through `hasKey`.
 * A snapshot/deep-key test asserts this (no ciphertext at any depth).
 */
export class AiProviderConnectionDtoMapper {
  static toResponse(entity: AiProviderConnectionEntity, models?: AiModelEntity[]): AiProviderConnectionResponse {
    return {
      ...(models ? { models: models.map((model) => AiProviderConnectionDtoMapper.toModel(model)) } : {}),
      id: entity.id,
      tenantId: entity.tenantId,
      service: entity.service,
      slug: entity.slug,
      provider: entity.provider,
      name: entity.name ?? null,
      isDefault: entity.isDefault,
      baseUrl: entity.baseUrl ?? null,
      region: entity.region ?? null,
      apiVersion: entity.apiVersion ?? null,
      deploymentName: entity.deploymentName ?? null,
      // TASK-1150 C-2 — `authMode: none` stores a non-secret stand-in, which is no key to report.
      hasKey: entity.hasKey && !isKeylessSelfHostConnection(entity),
      keyVersion: entity.keyVersion ?? null,
      enabled: entity.enabled,
      // TASK-952 — SANITISED on the way out, not raw.
      //
      // `provider-extras.ts` declares the read path as "anything inadmissible is
      // DROPPED, never thrown ... a row stored before this validator existed must
      // degrade to 'that key is missing', never to a failed request". The wire
      // fold honours that; this projection did not, so the console received keys
      // the adapter would never be given — and, once the console started echoing
      // the stored envelope back on save (D-6, so it stops wiping keys it has no
      // field for), an inadmissible legacy value would come straight back as a
      // 400 on the next save. That is the same failure class the sanitiser exists
      // to prevent, reached from the other direction.
      //
      // `null` is PRESERVED rather than flattened to `{}`: "no extras" and "an
      // empty extras object" are different stored states, and the response DTO
      // has always distinguished them.
      extraJson: entity.extraJson == null ? null : sanitizeProviderExtras(entity.extraJson),
      maxConcurrent: entity.maxConcurrent ?? null,
      rpmLimit: entity.rpmLimit ?? null,
      tpmLimit: entity.tpmLimit ?? null,
      timeoutS: entity.timeoutS ?? null,
      providerType: presentedProviderType(entity.provider, entity.providerType),
      healthStatus: entity.healthStatus,
      healthCheckedAt: entity.healthCheckedAt ? entity.healthCheckedAt.toISOString() : null,
      // TASK-1166 (D-2) — the platform suspended this endpoint; the reason is on the single-row GET.
      suspended: entity.isSuspended,
      version: entity.version,
      ...(entity.updatedAt ? { updatedAt: entity.updatedAt.toISOString() } : {}),
    };
  }

  /**
   * TASK-1150 AC-35 — a platform built-in service as a TENANT sees it: which service, what it is
   * called, and whether it is on. Field by field and from nothing else, so a column added to the
   * entity later cannot reach a tenant through a spread. `version` is 0 and `id` is empty on
   * purpose: this is not a row the tenant can address, edit or bind a model to.
   */
  static toTenantBuiltInView(entity: AiProviderConnectionEntity, modelCount?: number): AiProviderConnectionResponse {
    return {
      ...AiProviderConnectionDtoMapper.placeholder(entity.service, entity.tenantId, entity.slug, entity.provider),
      name: entity.name ?? null,
      isDefault: true,
      enabled: entity.enabled,
      managedBy: 'platform',
      // TASK-1166 AC-A3 — type, kind, health and model count. Still never the URL, key or extras.
      providerType: presentedProviderType(entity.provider, entity.providerType),
      kind: 'self-hosted',
      healthStatus: entity.healthStatus,
      healthCheckedAt: entity.healthCheckedAt ? entity.healthCheckedAt.toISOString() : null,
      ...(modelCount !== undefined ? { modelCount } : {}),
    };
  }

  /**
   * One declared model, projected (TASK-890 §3.7a). Field by field, like the
   * catalogue mapper and for the same reason: a spread would leak the next
   * registry column somebody adds.
   */
  static toModel(model: AiModelEntity): ConnectionModelResponse {
    const meta = (model.metaData ?? null) as { capabilities?: Record<string, unknown> } | null;
    const caps = (meta?.capabilities ?? {}) as NonNullable<ConnectionModelResponse['capabilities']>;
    return {
      id: model.id,
      slug: model.slug,
      name: model.name,
      wireModelId: model.wireModelId ?? model.sourceUri,
      taskType: model.taskType,
      capabilities: {
        ...(Array.isArray(caps.supportedGenerationParams) ? { supportedGenerationParams: caps.supportedGenerationParams } : {}),
        ...(typeof caps.supportsSsml === 'boolean' ? { supportsSsml: caps.supportsSsml } : {}),
        // TASK-1150 C-3.
        ...(typeof caps.contextLength === 'number' ? { contextLength: caps.contextLength } : {}),
        ...(typeof caps.supportsStreaming === 'boolean' ? { supportsStreaming: caps.supportsStreaming } : {}),
        ...(typeof caps.structuredOutput === 'string' ? { structuredOutput: caps.structuredOutput } : {}),
        ...(Array.isArray(caps.voices) ? { voices: caps.voices } : {}),
        ...(Array.isArray(caps.audioFormats) ? { audioFormats: caps.audioFormats } : {}),
      },
    };
  }

  /**
   * The "no row yet" shape. The client GETs this, then upserts with
   * `If-Match: "0"` / `expectedVersion: 0` to create — mirroring the
   * `TenantTtsConfigDtoMapper.placeholder` contract.
   *
   * TASK-958: `id` is the EMPTY STRING — there is no row, and inventing a uuid
   * would hand a client an id that resolves to nothing. `version: 0` is the
   * field that says "placeholder"; `id: ''` follows it. `isDefault` reports what
   * CREATING this row would produce: a slug that is its own provider id is the
   * default (there can be no other, or the caller would have read it), a named
   * slug is a sibling.
   */
  static placeholder(service: string, tenantId: string, slug: string, provider = slug): AiProviderConnectionResponse {
    return {
      id: '',
      tenantId,
      service,
      slug,
      provider,
      name: null,
      isDefault: slug === provider,
      baseUrl: null,
      region: null,
      apiVersion: null,
      deploymentName: null,
      hasKey: false,
      keyVersion: null,
      enabled: false,
      extraJson: null,
      maxConcurrent: null,
      rpmLimit: null,
      tpmLimit: null,
      timeoutS: null,
      providerType: providerTypeOfLegacyProvider(provider),
      healthStatus: 'NOT_TESTED',
      healthCheckedAt: null,
      suspended: false,
      version: 0,
    };
  }
}
