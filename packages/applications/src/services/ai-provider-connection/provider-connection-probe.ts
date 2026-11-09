import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { AiProviderConnectionEntity, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { evaluateEgress, resolveHostAddresses } from '../../common/egress';
import { pinnedRequest } from '../../common/egress/pinned-request';
import { SecretsService } from '../baseServices/_meta/secrets/SecretsService';
import { decryptSecretField } from '../baseServices/_meta/secrets/secret-field.util';
import { AiProviderConnectionService } from './ai-provider-connection.service';
import {
  CONNECTION_ERROR_CODES,
  ProviderService,
  isKnownProviderId,
  isProviderTypeId,
  isTenantSelfHostProvider,
  mayTenantHold,
  providerTypeOfLegacyProvider,
} from './constants';
import { DiscoverProviderModelsResponse, DiscoveredProviderModel, TestProviderConnectionRequest, TestProviderConnectionResponse } from './dto';
import { checkGitLabDeploymentToken } from './deployment-gitlab-probe';
import { connectionAuthMode, sanitizeProviderExtras, type ProviderAuthMode } from './provider-extras';

/** Probe timeout — generous enough for a slow link, short enough for a synchronous admin click. */
export const TEST_CONNECTION_TIMEOUT_MS = 5_000;

/** The fully-resolved inputs one probe runs against. */
interface ProbeTarget {
  apiKey: string | null;
  baseUrl: string | null;
  region: string | null;
  apiVersion: string | null;
  deploymentName: string | null;
  /**
   * TASK-958 — the VENDOR this probe talks to. In precedence order: the STORED
   * row (authoritative and immutable), the body's own `provider` (the create
   * dialog, before any row exists), or the path segment when that segment IS a
   * provider id (every pre-958 call). There is no fourth fallback: a connection
   * slug that names no vendor and has no row is a 400, not a probe of a vendor
   * nobody serves. See `resolveProbeVendor`.
   */
  provider: string;
  source: TestProviderConnectionResponse['source'];
  /** TASK-1150 — a tenant self-host target only. Any other provider has its own auth shape. */
  authMode: ProviderAuthMode;
  /** TASK-1165 — `deployment:gitlab` only: the repo path, typed or `extraJson.project` of the row. */
  project: string | null;
}

type ProbeOutcome = Omit<TestProviderConnectionResponse, 'source'>;

/** A probe target that passed the guard, and how it may be reached. */
interface ProbeEndpoint {
  url: URL;
  /** A tenant target: the validated addresses, and the only ones it may connect to. `null` for SYSTEM. */
  addresses: readonly string[] | null;
}

interface ProbeRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** The part of a response the probes read. A test double need not be a full `Response`. */
interface ProbeResponse {
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
}

/**
 * TASK-890 §3.7 — the vendor's own model list, kept instead of discarded.
 *
 * Every listing this probe already performs answers in the OpenAI shape
 * (`{ data: [{ id }] }`): Azure's deployment listing, OpenAI `/models` and
 * Anthropic `/v1/models` all do. Returns `undefined` — never `[]` — when the
 * body is not that shape, so an absent list is distinguishable from an empty
 * one and the response shape stays four fields for every other provider.
 */
function discoveredIdsOf(body: unknown): string[] | undefined {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return undefined;
  const ids = data.map((entry) => (entry as { id?: unknown })?.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
  return ids.length > 0 ? ids : undefined;
}

/** Read a fetch response as JSON without assuming the double is a full `Response`. */
async function readJson(response: { json?: () => Promise<unknown> }): Promise<unknown> {
  if (typeof response.json !== 'function') return null;
  return response.json().catch(() => null);
}

/**
 * TASK-862 — the ephemeral "Test connection" probe behind
 * `POST admin/providers/:service/:provider/test`, generalised from the former
 * `admin/stt-config/credentials/:provider/test` (the only test route that
 * existed) to EVERY `(service, provider)`.
 *
 * Contract:
 *   - NEVER persists anything, never writes Vault, never logs the key.
 *   - A field the body omits is taken from the STORED row — the caller's own
 *     row, else the SYSTEM row (the same two tiers as resolution; a SYSTEM row
 *     is only read for a tenant when the tenant has no row). A stored key is
 *     decrypted for the probe and discarded.
 *   - A real AUTH probe where the vendor exposes an auth-only call (OpenAI
 *     `/models`, Anthropic `/v1/models`, Azure OpenAI deployment listing,
 *     classic Azure Speech STS token issuance, Qdrant `/collections`,
 *     HuggingFace `whoami`); a REACHABILITY smoke test where it does not
 *     (Sarvam, Azure Foundry, self-host engines with no auth) — the response
 *     says which, so the console never over-claims.
 *   - SSRF guard on every tenant target (TASK-1150): `public_only`, which checks the
 *     RESOLVED addresses, connects only to those addresses, and fails the probe on a
 *     redirect. Self-host engines (`lm-studio`, `vllm`, `llama-cpp`, `ollama`,
 *     `built-in`) are SYSTEM-only rows whose endpoints ARE in-cluster, so the guard
 *     is relaxed to "valid http(s) URL" for the SYSTEM tenant only.
 *
 * OD-1 note: a metadata probe from the gateway does not move INFERENCE into
 * NestJS — the vendor's inference calls stay in the Python services with
 * gateway-resolved credentials. This is the same class of call as the former
 * STT test route.
 */
@Injectable()
export class ProviderConnectionProbe {
  constructor(
    private readonly connections: AiProviderConnectionService,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
  ) {}

  async test(service: ProviderService, slug: string, tenantId: string, dto: TestProviderConnectionRequest): Promise<TestProviderConnectionResponse> {
    this.connections.assertResolvable(service, slug, tenantId);

    // TASK-958 — the path segment is the connection SLUG, and which probe to run
    // is a property of the VENDOR. `resolveProbeVendor` (below) is the single
    // place that decides it: the stored row, else the body's `provider`, else
    // the slug when the slug IS a provider id — and a named 400 when none of
    // the three answers, rather than a probe of a vendor nobody serves.
    const target = await this.resolveTarget(service, slug, tenantId, dto);
    const provider = target.provider;
    const outcome = await this.run(service, provider, tenantId, target);
    return { ...outcome, source: target.source };
  }

  /**
   * TASK-1166 AC-B1 — the SAVED connection's model listing, each id flagged against the models already
   * registered on it (`AiModel.sourceConnectionId`). The same probe as Test connection, run on the stored
   * row only (no body), so the tier rules, the egress guard and the key handling are that probe's. A
   * provider with no listing answers `ok` with no models: ids may then be typed by hand (AC-B3).
   */
  async discover(service: ProviderService, slug: string, tenantId: string): Promise<DiscoverProviderModelsResponse> {
    const row = await this.connections.findRow(service, slug, tenantId);
    if (!row) throw new NotFoundException(`No connection row named '${slug}' (service '${service}').`);
    const [outcome, registered] = await Promise.all([this.test(service, slug, tenantId, {}), this.connections.registeredModelsOn(row)]);

    const byWireId = new Map(registered.map((model) => [model.wireModelId, model.id]));
    const listed = outcome.discoveredModels ?? [];
    const models: DiscoveredProviderModel[] = listed.map((id) => {
      const modelId = byWireId.get(id);
      return modelId ? { id, status: 'registered', listed: true, modelId } : { id, status: 'discovered', listed: true };
    });
    const listedSet = new Set(listed);
    // LM Studio lists an unloaded model by variant (`x@q4_0`), and that variant still answers for `x`.
    const listedBases = new Set(listed.map((id) => id.split('@')[0]));
    // A server that answered with no listing cannot say a model is gone.
    const unknowable = outcome.ok && !outcome.discoveredModels;
    for (const model of registered) {
      if (!listedSet.has(model.wireModelId)) {
        const stillListed = unknowable || listedBases.has(model.wireModelId);
        models.push({ id: model.wireModelId, status: 'registered', listed: stillListed, modelId: model.id });
      }
    }
    return {
      ok: outcome.ok,
      message: outcome.message,
      connectionId: row.id,
      service,
      slug: row.slug,
      provider: row.provider,
      providerType: isProviderTypeId(row.providerType) ? row.providerType : providerTypeOfLegacyProvider(row.provider),
      models,
    };
  }

  // ───────────────────────────── target resolution ─────────────────────────────

  private async resolveTarget(service: ProviderService, slug: string, tenantId: string, dto: TestProviderConnectionRequest): Promise<ProbeTarget> {
    const needsStored =
      dto.apiKey === undefined ||
      dto.baseUrl === undefined ||
      dto.region === undefined ||
      dto.apiVersion === undefined ||
      dto.deploymentName === undefined;

    // The caller's own row is looked up by SLUG — it may be a named sibling —
    // and UNCONDITIONALLY, even when the body supplies every field: the row is
    // what says which VENDOR this connection is, and a saved connection must
    // never need the caller to restate that (nor be allowed to contradict it).
    // It is still only the FIELD fallback when the body left something out, so
    // `source` below is unchanged for every pre-TASK-958 call.
    let row: AiProviderConnectionEntity | null = await this.connections.findRow(service, slug, tenantId);
    let tier: TestProviderConnectionResponse['source'] = row ? (tenantId === SYSTEM_TENANT_ID ? 'platform' : 'tenant') : 'request';

    // WHICH VENDOR (TASK-958). The row answers it when there is one; the body
    // answers it when there is not; the slug answers it when the slug is itself
    // a provider id, which is every call that predates named connections.
    const provider = this.resolveProbeVendor(service, slug, row, dto);

    // A platform-only (service, provider) — built-in engines, the model
    // registry — does not exist for a tenant, so it cannot be tested by one:
    // the same 404 the read route answers.
    // TASK-1166 (OD-1) — SYSTEM may hold the self-hosted provider on llm/stt/tts, so SYSTEM probes it too.
    const selfHost = isTenantSelfHostProvider(service, provider);
    if (tenantId !== SYSTEM_TENANT_ID && !mayTenantHold(service, provider)) {
      throw new NotFoundException(`No connection row for provider '${provider}' (service '${service}').`);
    }

    const clean = (v: string | null | undefined): string | null => {
      const s = v?.trim();
      return s ? s : null;
    };
    // The key the BODY actually supplies. `apiKey: null` (IsOptional skips it)
    // and a whitespace key (passes MinLength) both clean to null and fall back
    // to the stored key exactly like an absent one — so every "did the caller
    // bring a key" decision below reads THIS, never `dto.apiKey === undefined`.
    const bodyApiKey = clean(dto.apiKey);

    // A tenant's own service has no platform row behind it, and `none` presents no key at all.
    const authMode: ProviderAuthMode = selfHost ? (dto.authMode ?? connectionAuthMode(row?.extraJson)) : 'bearer';

    if (needsStored && !row && tenantId !== SYSTEM_TENANT_ID && !selfHost) {
      // The platform fallback is read by the resolved VENDOR, never by the
      // slug: the platform tier holds one row per provider and knows nothing of
      // a tenant's names for its connections.
      row = await this.connections.findDefaultRow(service, provider, SYSTEM_TENANT_ID);
      tier = row ? 'platform' : 'request';
      // The platform key goes only where the platform admin pointed it. A body
      // endpoint field (baseUrl, or region/apiVersion/deploymentName, which are
      // interpolated into the probe URL) would otherwise send the decrypted
      // platform credential to a host the tenant chose.
      if (row && bodyApiKey === null) {
        const overridden = (['baseUrl', 'region', 'apiVersion', 'deploymentName'] as const).filter((field) => {
          const requested = clean(dto[field]);
          return requested !== null && requested !== clean(row?.[field]);
        });
        if (overridden.length > 0) {
          throw new BadRequestException({
            code: CONNECTION_ERROR_CODES.PLATFORM_KEY_ENDPOINT_LOCKED,
            message:
              'This test would use the platform default credential, which is only ever sent to the endpoint the platform ' +
              `configured. Remove ${overridden.join(', ')} from the request, or supply your own apiKey to test another endpoint.`,
            fields: overridden,
          });
        }
      }
    }

    let apiKey = authMode === 'none' ? null : bodyApiKey;
    if (apiKey === null && authMode !== 'none' && row?.encryptedApiKey?.length) {
      if (!this.secretsService) {
        throw new BadRequestException('The stored key cannot be decrypted (no secrets provider); supply `apiKey` to test.');
      }
      try {
        apiKey = await decryptSecretField(this.secretsService, row.encryptedApiKey);
      } catch {
        throw new BadRequestException('The stored key could not be decrypted; supply `apiKey` to test.');
      }
    }

    // WHOSE key was checked: a typed key is the request's — even when the endpoint comes from the
    // stored row — so the console never reports an unsaved, typed token as "the platform row".
    const source: TestProviderConnectionResponse['source'] = bodyApiKey !== null ? 'request' : tier;

    return {
      apiKey,
      baseUrl: clean(dto.baseUrl) ?? clean(row?.baseUrl),
      region: clean(dto.region) ?? clean(row?.region),
      apiVersion: clean(dto.apiVersion) ?? clean(row?.apiVersion),
      deploymentName: clean(dto.deploymentName) ?? clean(row?.deploymentName),
      provider,
      source,
      authMode,
      project: clean(dto.project) ?? clean(String(sanitizeProviderExtras(row?.extraJson).project ?? '')),
    };
  }

  /**
   * The vendor this probe talks to — the one decision that selects WHICH probe
   * runs and, with it, which endpoint a stored key is presented to.
   *
   * ORDER, and why each step is where it is:
   *   1. A SAVED row is authoritative and its provider is immutable (the write
   *      path's own rule). A body that contradicts it is REFUSED, not ignored:
   *      quietly honouring `{provider:'anthropic'}` on an OpenAI row would send
   *      that row's decrypted key to a vendor that never issued it.
   *   2. The BODY, for a connection the operator has not saved yet — the create
   *      dialog's "Test connection" before "Save".
   *   3. The SLUG, when the slug is itself a provider id: every call that
   *      predates TASK-958, unchanged.
   *   4. Otherwise a named 400. `openai-research` is a connection name; guessing
   *      a vendor from it produced a "reachability" pass that proved nothing
   *      about the key just typed.
   *
   * `isKnownProviderId` is deliberately service-agnostic here, exactly as it is
   * on the write path: whether THIS tier may hold THIS (service, provider) is
   * the connection service's boundary to draw, not this probe's.
   */
  private resolveProbeVendor(
    service: ProviderService,
    slug: string,
    row: AiProviderConnectionEntity | null,
    dto: TestProviderConnectionRequest,
  ): string {
    const requested = dto.provider?.trim() || undefined;

    if (row) {
      if (requested !== undefined && requested !== row.provider) {
        throw new ConflictException({
          code: CONNECTION_ERROR_CODES.PROVIDER_IMMUTABLE,
          message:
            `Connection '${slug}' serves '${row.provider}', so it cannot be tested as '${requested}' — a connection never ` +
            'changes vendor. Drop `provider` to test the saved connection, or test the other vendor on its own connection.',
          slug,
          provider: row.provider,
          requestedProvider: requested,
        });
      }
      return row.provider;
    }

    if (requested !== undefined) {
      if (!isKnownProviderId(requested)) {
        throw new BadRequestException({
          code: CONNECTION_ERROR_CODES.PROVIDER_REQUIRED,
          message: `'${requested}' is not a provider this platform serves, so there is nothing to probe. Send the vendor id (for example \`openai\`).`,
          slug,
          service,
          provider: requested,
        });
      }
      return requested;
    }

    if (isKnownProviderId(slug)) return slug;

    throw new BadRequestException({
      code: CONNECTION_ERROR_CODES.PROVIDER_REQUIRED,
      message:
        `'${slug}' is a connection name, not a provider, and no connection by that name is saved yet — so this request does ` +
        'not say which vendor to test. Send `provider` (for example `{"provider": "openai"}`) alongside the credentials.',
      slug,
      service,
    });
  }

  // ───────────────────────────── the per-provider probes ─────────────────────────────

  private async run(service: ProviderService, provider: string, tenantId: string, t: ProbeTarget): Promise<ProbeOutcome> {
    const key = `${service}:${provider}`;
    switch (key) {
      case 'llm:openai':
      case 'embeddings:openai':
      case 'stt:openai':
        return this.probeBearerList(t, 'https://api.openai.com/v1', '/models', tenantId, 'key', true);
      case 'llm:anthropic':
        return this.probeAnthropic(t, tenantId);
      case 'llm:azure':
      case 'embeddings:azure':
        return this.probeAzureOpenAi(t, tenantId);
      case 'stt:azure-speech':
      case 'tts:azure':
        return this.probeAzureSpeech(t, tenantId);
      case 'stt:sarvam':
      case 'tts:sarvam':
        return this.probeReachability(
          t,
          'https://api.sarvam.ai',
          tenantId,
          { 'api-subscription-key': t.apiKey ?? '' },
          'Sarvam has no auth-only probe; the key is verified on first request',
        );
      case 'vector:qdrant':
        return this.probeQdrant(t, tenantId);
      case 'llm:openai-compatible':
      case 'stt:openai-compatible':
      case 'tts:openai-compatible':
        return this.probeTenantSelfHost(t, tenantId);
      case 'llm:lm-studio':
      case 'llm:ollama':
      case 'llm:llama-cpp':
      case 'llm:vllm':
      case 'stt:vllm':
        return this.probeEngineListing(t, tenantId);
      case 'model-registry:huggingface':
        return this.probeBearerList(t, 'https://huggingface.co', '/api/whoami-v2', tenantId, 'token');
      case 'deployment:gitlab':
        return this.probeDeploymentGitLab(t, tenantId);
      case 'llm:bedrock':
      case 'llm:vertex':
        // Ambient-credential providers: nothing to probe from a static key.
        return {
          ok: true,
          message: `${provider} uses ambient cloud credentials; nothing to probe — verified on first request`,
          probe: 'reachability',
        };
      default:
        return this.probeReachability(t, null, tenantId, {}, `${provider} exposes no auth-only probe; the key is verified on first request`);
    }
  }

  /**
   * `GET {base}{path}` with `Authorization: Bearer <key>` — a real auth-only call.
   *
   * `collect` says whether the 200 body is a MODEL LISTING worth keeping
   * (TASK-890 §3.7): true for OpenAI `/models`, false for HuggingFace `whoami`,
   * which answers with an identity and not a catalogue.
   */
  private async probeBearerList(
    t: ProbeTarget,
    defaultBase: string,
    path: string,
    tenantId: string,
    keyLabel: string,
    collect = false,
  ): Promise<ProbeOutcome> {
    if (!t.apiKey) return this.noKey(keyLabel);
    const endpoint = await this.assertProbeUrl(t.baseUrl ?? defaultBase, 'baseUrl', tenantId);
    const base = endpoint.url;
    const target = new URL(`${base.origin}${base.pathname.replace(/\/$/, '')}${path}`);
    try {
      const response = await this.send(endpoint, target, { headers: { Authorization: `Bearer ${t.apiKey}` } });
      if (response.ok) {
        const discoveredModels = collect ? discoveredIdsOf(await readJson(response)) : undefined;
        return { ok: true, message: `Connected — ${keyLabel} accepted`, probe: 'auth', ...(discoveredModels ? { discoveredModels } : {}) };
      }
      if (response.status === 401 || response.status === 403) return { ok: false, message: `Rejected — invalid ${keyLabel}`, probe: 'auth' };
      return { ok: false, message: `Provider responded ${response.status}`, probe: 'auth' };
    } catch (error) {
      return { ok: false, message: `Could not reach provider: ${this.errorMessage(error)}`, probe: 'auth' };
    }
  }

  private async probeAnthropic(t: ProbeTarget, tenantId: string): Promise<ProbeOutcome> {
    if (!t.apiKey) return this.noKey('key');
    const endpoint = await this.assertProbeUrl(t.baseUrl ?? 'https://api.anthropic.com', 'baseUrl', tenantId);
    const base = endpoint.url;
    const target = new URL(`${base.origin}${base.pathname.replace(/\/$/, '')}/v1/models`);
    try {
      const response = await this.send(endpoint, target, {
        headers: { 'x-api-key': t.apiKey, 'anthropic-version': t.apiVersion ?? '2023-06-01' },
      });
      if (response.ok) {
        const discoveredModels = discoveredIdsOf(await readJson(response));
        return { ok: true, message: 'Connected — key accepted', probe: 'auth', ...(discoveredModels ? { discoveredModels } : {}) };
      }
      if (response.status === 401 || response.status === 403) return { ok: false, message: 'Rejected — invalid key', probe: 'auth' };
      return { ok: false, message: `Provider responded ${response.status}`, probe: 'auth' };
    } catch (error) {
      return { ok: false, message: `Could not reach provider: ${this.errorMessage(error)}`, probe: 'auth' };
    }
  }

  /** Azure OpenAI: list deployments (`api-key` header); verifies `deploymentName` against the list when given. */
  private async probeAzureOpenAi(t: ProbeTarget, tenantId: string): Promise<ProbeOutcome> {
    if (!t.apiKey) return this.noKey('key');
    if (!t.baseUrl) throw new BadRequestException('Provide `baseUrl` (the Azure OpenAI resource endpoint) to test');
    const endpoint = await this.assertProbeUrl(t.baseUrl, 'baseUrl', tenantId);
    const apiVersion = t.apiVersion ?? '2024-10-21';
    const target = new URL(`${endpoint.url.origin}/openai/deployments?api-version=${encodeURIComponent(apiVersion)}`);
    try {
      const response = await this.send(endpoint, target, { headers: { 'api-key': t.apiKey } });
      if (response.status === 401 || response.status === 403) return { ok: false, message: 'Rejected — invalid key', probe: 'auth' };
      if (!response.ok) return { ok: false, message: `Provider responded ${response.status}`, probe: 'auth' };
      // ONE read of the body, used for both jobs: validating the configured
      // deployment and (TASK-890 §3.7) keeping the listing the console derives
      // a model declaration from.
      const discoveredModels = discoveredIdsOf(await readJson(response));
      if (t.deploymentName && discoveredModels && !discoveredModels.includes(t.deploymentName)) {
        return { ok: false, message: `Connected, but deployment '${t.deploymentName}' is not listed on this resource`, probe: 'auth' };
      }
      return { ok: true, message: 'Connected — key accepted', probe: 'auth', ...(discoveredModels ? { discoveredModels } : {}) };
    } catch (error) {
      return { ok: false, message: `Could not reach provider: ${this.errorMessage(error)}`, probe: 'auth' };
    }
  }

  /**
   * Classic Azure Speech (region present): a real auth-only probe via the STS
   * token-issuance endpoint. Azure Foundry (endpoint present, no region): no
   * auth-only route exists, so this degrades to a reachability smoke test.
   */
  private async probeAzureSpeech(t: ProbeTarget, tenantId: string): Promise<ProbeOutcome> {
    if (!t.apiKey) return this.noKey('subscription key');
    if (t.region) {
      if (!/^[a-z0-9-]+$/i.test(t.region)) {
        throw new BadRequestException('region must be a simple region slug (e.g. eastus)');
      }
      const endpoint = await this.assertProbeUrl(`https://${t.region}.api.cognitive.microsoft.com/sts/v1.0/issuetoken`, 'region', tenantId);
      try {
        const response = await this.send(endpoint, endpoint.url, {
          method: 'POST',
          headers: { 'Ocp-Apim-Subscription-Key': t.apiKey, 'Content-Length': '0' },
        });
        if (response.ok) return { ok: true, message: 'Connected — subscription key accepted', probe: 'auth' };
        if (response.status === 401 || response.status === 403)
          return { ok: false, message: 'Rejected — invalid subscription key or region', probe: 'auth' };
        return { ok: false, message: `Provider responded ${response.status}`, probe: 'auth' };
      } catch (error) {
        return { ok: false, message: `Could not reach provider: ${this.errorMessage(error)}`, probe: 'auth' };
      }
    }
    if (t.baseUrl) {
      return this.probeReachability(
        t,
        null,
        tenantId,
        {},
        'Endpoint reachable — Azure Foundry has no auth-only probe; the key is verified on first request',
      );
    }
    throw new BadRequestException('Provide a region (classic Azure Speech) or a baseUrl (Azure Foundry) to test');
  }

  private async probeQdrant(t: ProbeTarget, tenantId: string): Promise<ProbeOutcome> {
    if (!t.baseUrl) throw new BadRequestException('Provide `baseUrl` (the Qdrant endpoint) to test');
    const endpoint = await this.assertProbeUrl(t.baseUrl, 'baseUrl', tenantId);
    const base = endpoint.url;
    const target = new URL(`${base.origin}${base.pathname.replace(/\/$/, '')}/collections`);
    try {
      const response = await this.send(endpoint, target, { headers: t.apiKey ? { 'api-key': t.apiKey } : {} });
      if (response.ok) return { ok: true, message: t.apiKey ? 'Connected — key accepted' : 'Connected (no key)', probe: 'auth' };
      if (response.status === 401 || response.status === 403) return { ok: false, message: 'Rejected — invalid key', probe: 'auth' };
      return { ok: false, message: `Provider responded ${response.status}`, probe: 'auth' };
    } catch (error) {
      return { ok: false, message: `Could not reach provider: ${this.errorMessage(error)}`, probe: 'auth' };
    }
  }

  /**
   * TASK-1150 AC-11 — a tenant's own OpenAI-compatible service. `GET {base}/models` when it answers;
   * a 404 or a non-standard body is still a reachable endpoint, because ids may be typed, so a save
   * is never blocked by this. Nothing here reaches a chat, transcription or speech route (those
   * can load a model), and nothing reaches an engine-native path (`/api/show`, `/api/v0/models`):
   * a tenant's server is only ever sent OpenAI-wire requests.
   */
  private async probeTenantSelfHost(t: ProbeTarget, tenantId: string): Promise<ProbeOutcome> {
    if (!t.baseUrl) throw new BadRequestException('Provide `baseUrl` to test this provider');
    const allowedPrivateHosts = await this.connections.prepareSelfHostProbe(tenantId);
    if (t.authMode === 'bearer' && !t.apiKey) return this.noKey('key');

    const endpoint = await this.assertProbeUrl(t.baseUrl, 'baseUrl', tenantId, allowedPrivateHosts);
    const headers: Record<string, string> = t.authMode === 'bearer' ? { Authorization: `Bearer ${t.apiKey}` } : {};
    const base = endpoint.url.pathname.replace(/\/$/, '');
    const reachable = 'Endpoint reachable, but it lists no models in the standard form. Type the model ids yourself.';
    try {
      const response = await this.send(endpoint, new URL(`${endpoint.url.origin}${base}/models`), { headers });
      if (response.status === 401 || response.status === 403) return { ok: false, message: 'Rejected — invalid key', probe: 'auth' };
      if (response.status >= 500) return { ok: false, message: `Endpoint responded ${response.status}`, probe: 'reachability' };
      const discoveredModels = response.ok ? discoveredIdsOf(await readJson(response)) : undefined;
      if (!discoveredModels) return { ok: true, message: reachable, probe: 'reachability' };

      return {
        ok: true,
        message: t.authMode === 'bearer' ? 'Connected — key accepted' : 'Connected — no authentication used',
        probe: t.authMode === 'bearer' ? 'auth' : 'reachability',
        discoveredModels,
      };
    } catch (error) {
      return { ok: false, message: `Could not reach endpoint: ${this.errorMessage(error)}`, probe: 'reachability' };
    }
  }

  /**
   * N-8 — a built-in engine's `/v1/models`. Same verdict as the reachability probe it replaces (only a
   * 5xx or no answer fails, since these servers are keyless), plus the listing when there is one.
   */
  private async probeEngineListing(t: ProbeTarget, tenantId: string): Promise<ProbeOutcome> {
    if (!t.baseUrl) throw new BadRequestException('Provide `baseUrl` to test this provider');
    const endpoint = await this.assertProbeUrl(t.baseUrl, 'baseUrl', tenantId);
    const path = endpoint.url.pathname.replace(/\/$/, '');
    const base = path.endsWith('/v1') ? path : `${path}/v1`;
    const headers: Record<string, string> = t.apiKey ? { Authorization: `Bearer ${t.apiKey}` } : {};
    try {
      const response = await this.send(endpoint, new URL(`${endpoint.url.origin}${base}/models`), { headers });
      if (response.status >= 500) return { ok: false, message: `Provider responded ${response.status}`, probe: 'reachability' };
      const discoveredModels = response.ok ? discoveredIdsOf(await readJson(response)) : undefined;
      if (!discoveredModels) return { ok: true, message: 'Endpoint reachable, but it lists no models in the standard form.', probe: 'reachability' };
      return { ok: true, message: 'Connected', probe: 'reachability', discoveredModels };
    } catch (error) {
      return { ok: false, message: `Could not reach endpoint: ${this.errorMessage(error)}`, probe: 'reachability' };
    }
  }

  /**
   * TASK-1165 lane T — the vLLM placement service's deployment-repo token: active, unexpired,
   * `api` + `write_repository`, and the project visible (`deployment-gitlab-probe.ts`).
   * SYSTEM-only, so the endpoint guard is the platform one.
   */
  private async probeDeploymentGitLab(t: ProbeTarget, tenantId: string): Promise<ProbeOutcome> {
    if (!t.apiKey) return this.noKey('access token');
    if (!t.baseUrl) throw new BadRequestException('Provide `baseUrl` (the GitLab server) to test');
    if (!t.project) throw new BadRequestException('Provide `project` (the deployment repository path) to test');
    const endpoint = await this.assertProbeUrl(t.baseUrl, 'baseUrl', tenantId);
    return checkGitLabDeploymentToken({
      baseUrl: endpoint.url.href,
      project: t.project,
      token: t.apiKey,
      fetch: (url, init) => this.send(endpoint, new URL(url), init),
    });
  }

  /** `HEAD` the endpoint — answers "is it there", never "is the key valid". */
  private async probeReachability(
    t: ProbeTarget,
    defaultBase: string | null,
    tenantId: string,
    headers: Record<string, string>,
    okMessage: string,
  ): Promise<ProbeOutcome> {
    const raw = t.baseUrl ?? defaultBase;
    if (!raw) throw new BadRequestException('Provide `baseUrl` to test this provider');
    const endpoint = await this.assertProbeUrl(raw, 'baseUrl', tenantId);
    try {
      const response = await this.send(endpoint, endpoint.url, { method: 'HEAD', headers });
      if (response.status >= 500) return { ok: false, message: `Provider responded ${response.status}`, probe: 'reachability' };
      return { ok: true, message: okMessage, probe: 'reachability' };
    } catch (error) {
      return { ok: false, message: `Could not reach endpoint: ${this.errorMessage(error)}`, probe: 'reachability' };
    }
  }

  // ───────────────────────────── guards ─────────────────────────────

  /**
   * SSRF guard for a probe target. A tenant's goes through `public_only`, the same evaluation a
   * save and an inference call get, and the addresses it validated are the only ones the probe
   * may connect to. The SYSTEM tenant's self-host endpoints ARE in-cluster, so for SYSTEM the
   * guard relaxes to "a valid http(s) URL" — a super admin probing platform infrastructure.
   */
  private async assertProbeUrl(raw: string, fieldLabel: string, tenantId: string, allowedPrivateHosts?: readonly string[]): Promise<ProbeEndpoint> {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new BadRequestException(`${fieldLabel} must be a valid URL`);
    }
    if (tenantId === SYSTEM_TENANT_ID) {
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BadRequestException(`${fieldLabel} must use http or https`);
      return { url, addresses: null };
    }
    const decision = await evaluateEgress(raw, null, resolveHostAddresses, { mode: 'public_only', allowedPrivateHosts });
    if (!decision.allowed) throw new BadRequestException(`${fieldLabel} is not permitted. ${decision.detail}`);
    return { url, addresses: decision.pinned ?? [] };
  }

  /**
   * One probe request. A tenant's reaches only the validated addresses, and a redirect fails the
   * probe: thrown so that every probe's own `catch` reports it, because a probe that reads only
   * the status would otherwise call a 302 "reachable". A SYSTEM request is plain `fetch`, as before.
   */
  private async send(endpoint: ProbeEndpoint, target: URL, init: ProbeRequest): Promise<ProbeResponse> {
    if (endpoint.addresses === null) {
      return fetch(target, { ...init, signal: AbortSignal.timeout(TEST_CONNECTION_TIMEOUT_MS) });
    }
    const response = await pinnedRequest(target, { ...init, timeoutMs: TEST_CONNECTION_TIMEOUT_MS }, endpoint.addresses);
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`the endpoint answered with a redirect (${response.status}), which is not followed`);
    }
    return response;
  }

  private noKey(label: string): ProbeOutcome {
    return { ok: false, message: `No ${label} to test — supply \`apiKey\` or store one on the connection first`, probe: 'auth' };
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
