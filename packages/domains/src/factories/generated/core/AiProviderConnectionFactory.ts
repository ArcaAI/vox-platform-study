/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BaseEntityFactoryCreateProps } from '../../../common';
import { AiProviderConnectionEntity, IAiProviderConnectionEntity } from '../../../entities';
import { generateId } from '../../../utils';

export interface CreateAiProviderConnectionProps extends BaseEntityFactoryCreateProps {
  tenantId: IAiProviderConnectionEntity['tenantId'];
  /**
   * Capability discriminator (llm | stt | tts). Optional at the factory level
   * and defaulting to 'llm' — mirrors the Prisma column default and keeps the
   * pre-unification call convention compiling for the one-release transition.
   * The application service always passes it explicitly.
   */
  service?: IAiProviderConnectionEntity['service'];
  provider: IAiProviderConnectionEntity['provider'];
  /**
   * TASK-958 — connection identity within `(tenantId, service)`. Optional at the
   * factory level and defaulting to `provider`, which is exactly the row a
   * pre-TASK-958 caller meant: the tenant's DEFAULT connection for that
   * provider. A named sibling passes its own slug and `defaultForProvider: null`.
   */
  slug?: IAiProviderConnectionEntity['slug'];
  name?: IAiProviderConnectionEntity['name'];
  /**
   * `provider` on the default row, `null` on a sibling. Omitted defaults to
   * `provider` — a connection created without an opinion IS the default, and on
   * a tenant that already has one the database refuses the second, which is the
   * intended failure rather than a silently non-default row.
   */
  defaultForProvider?: IAiProviderConnectionEntity['defaultForProvider'];
  baseUrl?: IAiProviderConnectionEntity['baseUrl'];
  region?: IAiProviderConnectionEntity['region'];
  apiVersion?: IAiProviderConnectionEntity['apiVersion'];
  deploymentName?: IAiProviderConnectionEntity['deploymentName'];
  encryptedApiKey?: IAiProviderConnectionEntity['encryptedApiKey'];
  keyVersion?: IAiProviderConnectionEntity['keyVersion'];
  enabled?: IAiProviderConnectionEntity['enabled'];
  extraJson?: IAiProviderConnectionEntity['extraJson'];
  maxConcurrent?: IAiProviderConnectionEntity['maxConcurrent'];
  rpmLimit?: IAiProviderConnectionEntity['rpmLimit'];
  tpmLimit?: IAiProviderConnectionEntity['tpmLimit'];
  timeoutS?: IAiProviderConnectionEntity['timeoutS'];
  providerType?: IAiProviderConnectionEntity['providerType'];
  limitedToTenants?: IAiProviderConnectionEntity['limitedToTenants'];

  createdAt?: IAiProviderConnectionEntity['createdAt'];
  updatedAt?: IAiProviderConnectionEntity['updatedAt'];
  createdBy?: IAiProviderConnectionEntity['createdBy'];
  updatedBy?: IAiProviderConnectionEntity['updatedBy'];
}

export class AiProviderConnectionFactory {
  static CreateAiProviderConnection(props: CreateAiProviderConnectionProps): AiProviderConnectionEntity {
    const id = generateId();
    const now = new Date();

    return new AiProviderConnectionEntity({
      id,

      createdAt: props.createdAt || now,
      updatedAt: props.updatedAt || now,
      createdBy: props.createdBy ?? null,
      updatedBy: props.updatedBy || null,

      tenantId: props.tenantId,
      service: props.service ?? 'llm',
      provider: props.provider,
      slug: props.slug ?? props.provider,
      name: props.name ?? null,
      defaultForProvider: props.defaultForProvider === undefined ? props.provider : props.defaultForProvider,
      baseUrl: props.baseUrl ?? null,
      region: props.region ?? null,
      apiVersion: props.apiVersion ?? null,
      deploymentName: props.deploymentName ?? null,
      encryptedApiKey: props.encryptedApiKey ?? null,
      keyVersion: props.keyVersion ?? null,
      // Fail-safe default: a freshly created connection is INERT until an
      // admin explicitly enables it, so resolution keeps falling through to
      // the consuming service's env configuration. Mirrors the Prisma default.
      enabled: props.enabled ?? false,
      extraJson: props.extraJson ?? null,
      maxConcurrent: props.maxConcurrent ?? null,
      rpmLimit: props.rpmLimit ?? null,
      tpmLimit: props.tpmLimit ?? null,
      timeoutS: props.timeoutS ?? null,
      providerType: props.providerType ?? null,
      // A new connection has never been probed; only the probe job writes health.
      healthStatus: 'NOT_TESTED',
      healthCheckedAt: null,
      healthDetail: null,
      limitedToTenants: [...new Set(props.limitedToTenants ?? [])],
    });
  }
}
