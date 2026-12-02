import { ModelTaskType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { LEGACY_ENGINE_PROVIDER_IDS } from '@arcaai/types';

// TASK-1166 — the provider-type module, re-exported so the gateway reads it from the same package as
// the rest of the connection vocabulary (it has no direct `@arcaai/types` dependency).
export { PROVIDER_TYPES, PROVIDER_TYPE_IDS, isProviderTypeId, providerTypeOfLegacyProvider } from '@arcaai/types';
export type { ProviderTypeId, ProviderTypeSpec } from '@arcaai/types';

/**
 * Provider-connection governance vocabulary (UNIFIED plane —, C5).
 *
 * The connection plane is keyed by (tenant, SERVICE, provider). `service` is the
 * capability discriminator; `provider` is capability-scoped (the same name can
 * mean different providers under different services — `azure` = Azure OpenAI
 * under `llm`, Azure Speech under `stt`).
 *
 * Extension recipe: a new serving provider becomes tenant-holdable ONLY by being
 * listed under its service below — the default is SYSTEM-only. There are two lists,
 * because a tenant may hold two different things (owner decision 2026-11-04, TASK-1150
 * OD-1 and OD-2, reversing the tenant half of the 2026-08-24 rule): its own account at a
 * cloud vendor (`CLOUD_BYO_PROVIDERS`), and its own OpenAI-compatible service
 * (`TENANT_SELF_HOST_PROVIDERS`). `mayTenantHold` asks "either of them";
 * `isCloudByoProvider` keeps meaning "a cloud vendor", which is what the entitlement gate,
 * the veto, the workflow-exposure guard and pseudonymization care about.
 */

/**
 * The capability a connection row serves. Validated string, no Prisma enum.
 *
 * C.1 — the first three are INFERENCE capabilities; the last three
 * are the non-inference integrations that previously had NOWHERE to live.
 * Because `service` was a closed `{llm,stt,tts}` set, a tenant secret that was
 * not one of ~11 vendor LLM/STT/TTS slots could not be stored at all: a Qdrant
 * API key, a TEI reranker or embeddings endpoint had to stay an environment
 * variable, which is what blocked the harness and stt migrations.
 *
 * WHY WIDEN THIS COLUMN rather than add a sibling store: D-2 — "never invent a
 * third home". A sibling table would have to re-implement all seven hops of the
 * BYO credential contract (Vault-Transit at rest, the two-tier tenant → SYSTEM
 * cascade, the three `enabled` states, derived funding, minimal-exposure
 * injection, `SecretStr` transport, fail-closed consumption). Widening reuses
 * every one of them, and reuses the OCC/ETag route, the masked read DTO, the
 * repository and the audit `ResourceType` unchanged. `service` is already a
 * plain `TEXT` column with no database CHECK constraint, so this costs NO DDL.
 *
 * `model-registry` is the SEVENTH, and it is not an inference
 * capability at all: it is the plane that authenticates the fetch of MODEL
 * WEIGHTS. Two credentials had nowhere else to live —
 *
 *   `HUGGINGFACE_TOKEN` -> `model-registry:huggingface`. HF is a model HUB that
 *     authenticates with a bearer token, not object storage. Forcing it into
 *     `TenantStorageConfig` was rejected: that table carries a `TenantBucket`
 *     FK, so a token stored there would surface model weights in the tenant's
 *     own bucket listing — a browsing surface for something that is not the
 *     tenant's data.
 *   `STT_MODEL_S3_ACCESS_KEY` / `_SECRET_KEY` -> `model-registry:s3`, where
 *     `baseUrl` is the endpoint, `encryptedApiKey` is the SECRET key, and
 *     `extraJson.accessKeyId` is the non-secret principal id. Splitting a
 *     two-part credential that way has precedent: `ServiceAccount.clientId`
 *     sits in plaintext beside a Vault-referenced secret.
 *
 * WHOSE credential is used is not a question on this plane: owner ruling
 * 2026-08-24 made `model-registry` PLATFORM-MANAGED (see `CLOUD_BYO_PROVIDERS`
 * below), so only the SYSTEM rows exist and every fetch, for every tenant,
 * spends the platform credential. One tenant therefore cannot cause another's
 * token to be spent — there are no tenant tokens here — and a shared in-process
 * weight cache is safe by construction rather than by convention.
 */
export type ProviderService = 'llm' | 'stt' | 'tts' | 'embeddings' | 'rerank' | 'vector' | 'model-registry' | 'deployment' | 'nlp';

/**
 * Every service, for iteration/validation (the route's `:service` guard reads this).
 *
 * `nlp` (TASK-1188 P3-OD-5) is the plane of `apps/nlp`, the platform's own NER / classifier / guard
 * model server. It holds ONE row, the SYSTEM `nlp:hope-nlp` connection its inference engine owns, so
 * the engine gate (`ENGINE_NOT_REGISTERED` / `ENGINE_UNHEALTHY`) reaches the nlp models declared on
 * it. No vendor serves it and no tenant holds a row on it (`CLOUD_BYO_PROVIDERS.nlp` is empty).
 */
export const PROVIDER_SERVICES = ['llm', 'stt', 'tts', 'embeddings', 'rerank', 'vector', 'model-registry', 'deployment', 'nlp'] as const;

/**
 * C5 — the CLOUD VENDORS, per service. A tenant may hold its own account at one of these;
 * `TENANT_SELF_HOST_PROVIDERS` below is the other thing a tenant may hold. Everything on
 * neither list is a platform engine whose endpoint is platform infrastructure, so its
 * connection is SYSTEM-tenant-only.
 *
 * Attempting a tenant row for an unlisted (service, provider) is a PRIVILEGE
 * boundary on the caller's own tenant — 403, NOT the 404-over-403 cross-tenant
 * posture. Same reasoning as `SUPER_ADMIN_ONLY_TASK_PREFIXES` in
 * `ai-task-default`.
 *
 * All five LLM entries are LIVE: `apps/text` registers the Azure OpenAI,
 * Bedrock, OpenAI, Anthropic and Vertex adapters (`text/main.py`), so a tenant
 * key for any of them is served today. (An earlier note here claimed Anthropic
 * and Vertex were not yet functional — stale, corrected by TASK-862.)
 * Sarvam is deliberately NOT an `llm` provider: its adapter is translation-only
 * and no catalogue model exists for it (TASK-862 D-4).
 */
export const CLOUD_BYO_PROVIDERS: Record<ProviderService, readonly string[]> = {
  llm: ['azure', 'bedrock', 'openai', 'anthropic', 'vertex'],
  // `azure-foundry` is separate from `azure-speech` on purpose (TASK-880): a Foundry resource IS an
  // Azure Speech resource, but the two engines have different data-residency postures, and one
  // credential gating both meant a tenant could not enable Speech without also enabling a PREVIEW
  // service for its PHI.
  stt: ['azure-speech', 'azure-foundry', 'sarvam', 'openai'],
  tts: ['azure', 'sarvam'],
  // C.1 — the integration capabilities. Each list is EVIDENCE-BASED,
  // not aspirational: a provider is listed only where a tenant can genuinely
  // hold its own vendor account today.
  //   `embeddings` — the same Azure/OpenAI accounts that already back `llm`.
  //   `rerank` — DELIBERATELY EMPTY. The only reranker is the self-hosted TEI
  //                  service, which is platform INFRASTRUCTURE; there is no cloud
  //                  rerank adapter for a tenant to bring a key to. A tenant row
  //                  is therefore a 403 and only the SYSTEM row serves. This list
  //                  is the extension point when that changes.
  //   `vector` — Qdrant Cloud is a real per-tenant subscription, so a tenant
  //                  may point the plane at its own cluster with its own key.
  embeddings: ['azure', 'openai'],
  rerank: [],
  vector: ['qdrant'],
  // `model-registry` — DELIBERATELY EMPTY (owner ruling 2026-08-24).
  //
  // An earlier round listed `['huggingface', 's3']` on the reasoning that a
  // tenant bringing its own gated model must bring the org token that reaches
  // it. The owner ruled otherwise: the built-in inference solutions — LM Studio,
  // Ollama, Transformers + HuggingFace, llama.cpp and (future) vLLM — are
  // PLATFORM-MANAGED, and only a platform super admin sets the HuggingFace
  // token or chooses the provider/model behind an inference task. Those live on
  // the SYSTEM tenant and serve every other tenant as the default/fallback.
  //
  // So a tenant row here is a 403 and only the SYSTEM row serves — the same
  // shape as `rerank` above, and for the same reason: the capability is platform
  // INFRASTRUCTURE, not a per-tenant vendor account. This list stays as the
  // extension point if that ruling is ever revisited.
  'model-registry': [],
  // `deployment` — DELIBERATELY EMPTY (TASK-1165 lane T, owner request 2026-11-08). The one row
  // is the SYSTEM `deployment:gitlab` connection: the project access token the gateway's vLLM
  // placement service commits to the deployment repo with, and the repo coordinates
  // (`baseUrl`, `extraJson.{project, env}`). A deployment repo is platform infrastructure shared
  // by every tenant, so a tenant row is a 403 — the `model-registry` shape.
  deployment: [],
  // `nlp` — DELIBERATELY EMPTY (TASK-1188 P3-OD-5). `apps/nlp` is the platform's own model server;
  // there is no vendor account to bring, so a tenant row is a 403 and only the SYSTEM row exists.
  nlp: [],
};

/**
 * TASK-879 — SYSTEM-ONLY serving providers: the platform's OWN engines, which have a connection
 * row so that "does this deployment run that engine, and where does it live" is a super-admin
 * write with an audit trail rather than a boot flag in a ConfigMap.
 *
 * They are the complement of `CLOUD_BYO_PROVIDERS`, not an addition to it: a tenant row here is a
 * 403 (a self-hosted engine has no vendor account for a tenant to bring), so only the SYSTEM row
 * exists and it serves every tenant — the same shape `rerank` and `model-registry` already have.
 *
 * `tts` is the first service to declare its own: `tts.{kokoro,parler,indicf5}.enabled` were
 * platform settings keys whose whole content was "may this engine serve", which is exactly what a
 * connection row's three-state `enabled` says. Listing an engine here does NOT widen what a tenant
 * may write; it gives the PLATFORM a row to write.
 *
 * A service with no entry declares no self-host serving engine — deliberately empty rather than
 * aspirational, so the list stays evidence about what exists.
 */
export const PLATFORM_SELF_HOST_PROVIDERS: Readonly<Partial<Record<ProviderService, readonly string[]>>> = Object.freeze({
  tts: Object.freeze(['kokoro', 'indic_parler', 'indic_f5'] as const),
  // TASK-952 D-1c — `tei-embed` is the platform's OWN dense-embeddings server
  // (HuggingFace text-embeddings-inference; `hope-tei-embed` in
  // `infrastructure/docker/docker-compose.dev.yml`, and the one embedding
  // provider `apps/text` registers). It is listed here rather than added to
  // `CLOUD_BYO_PROVIDERS.embeddings` because the two lists answer different
  // questions and this one has only one honest answer: a self-hosted server has
  // no vendor account for a tenant to bring, so a tenant row is a 403 and only
  // the SYSTEM row serves.
  //
  // WHY THE PLATFORM TIER NEEDED ITS OWN PROVIDER ID AT ALL. The platform's
  // embeddings default used to have to be an `embeddings:openai` SYSTEM row —
  // a CLOUD pair, so R6 (`mayConsumePlatformDefault`) governs it, and
  // `featurePlatformDefaultCredential` is granted on no plan. Every tenant's
  // resolve therefore came back `entitlementSuppressed`, the harness projected
  // that to `denied`, and retrieval degraded to empty context for everyone. The
  // entitlement gate governs platform SPEND ON A VENDOR ACCOUNT; the platform's
  // own server is not that, so it belongs on a pair the gate does not touch.
  // `embeddings:{azure,openai}` stay exactly as they were — the tenant-BYO lane.
  embeddings: Object.freeze(['tei-embed'] as const),
  // TASK-1021 — `vllm` is the platform's OWN OpenAI-compatible inference service (`apps/vllm`,
  // `hope-vllm-asr` for the ASR pool). The SYSTEM `stt/vllm` row says where it lives (`baseUrl`)
  // and how many decodes it may take at once (`maxConcurrent`); a tenant has no vendor account to
  // bring for it, so a tenant row is a 403 and the platform-default entitlement never suppresses it.
  stt: Object.freeze(['vllm'] as const),
});

/**
 * TASK-1188 P3-OD-4/5 — the HOPE services that load model weights IN PROCESS, as the provider id of
 * the one keyless, endpoint-less SYSTEM row each holds: `stt:hope-stt` (`apps/stt`: every `built-in`
 * ASR / VAD / denoise / speaker / punctuation model) and `nlp:hope-nlp` (`apps/nlp`: NER, classifiers,
 * guard models). The row exists for ONE reason: an inference engine owns it, and the `built-in` models
 * those services load are declared on it (`AiModel.sourceConnectionId`), which puts them behind the
 * engine gate (`ENGINE_NOT_REGISTERED` / `ENGINE_UNHEALTHY`).
 *
 * DELIBERATELY NOT in `PLATFORM_SELF_HOST_PROVIDERS`: that list is the CREDENTIAL plane (the ASR
 * whole-service pull resolves every provider on it, the tenant built-in list shows them), and these
 * rows carry no endpoint, no key and nothing to fold. No model names them as `provider` either: the
 * models keep `built-in`, so no routing, credential or ledger path changes.
 */
export const PLATFORM_IN_PROCESS_ENGINE_PROVIDERS: Readonly<Partial<Record<ProviderService, readonly string[]>>> = Object.freeze({
  stt: Object.freeze(['hope-stt'] as const),
  nlp: Object.freeze(['hope-nlp'] as const),
});

/** Whether `(service, provider)` names a HOPE service's in-process engine row (P3-OD-4/5). */
export function isPlatformInProcessEngineProvider(service: ProviderService, provider: string): boolean {
  return (PLATFORM_IN_PROCESS_ENGINE_PROVIDERS[service] ?? []).includes(provider);
}

/** Whether `(service, provider)` names one of the platform's own self-hosted serving engines. */
export function isPlatformSelfHostProvider(service: ProviderService, provider: string): boolean {
  return (PLATFORM_SELF_HOST_PROVIDERS[service] ?? []).includes(provider);
}

/**
 * TASK-1150 AC-35 — the services whose platform built-ins a TENANT is shown, read-only. Embeddings
 * stay platform-only (OD-12), so a tenant never sees `tei-embed`; rerank, vector and model-registry
 * are infrastructure with no tenant-facing choice.
 */
export const TENANT_VISIBLE_BUILT_IN_SERVICES: readonly ProviderService[] = Object.freeze(['llm', 'stt', 'tts'] as const);

/**
 * Whether `(service, provider)` is a platform built-in a tenant may be TOLD about (name and on/off,
 * nothing more). The `lmstudio` spelling alias is a stored value, not a second engine, so the
 * caller folds it; `built-in` runs in-process and has no row worth listing.
 */
export function isTenantVisibleBuiltIn(service: ProviderService, provider: string): boolean {
  if (!TENANT_VISIBLE_BUILT_IN_SERVICES.includes(service)) return false;
  // TASK-1166 AC-A3 — a SYSTEM self-hosted provider (`openai-compatible` + `providerType`) is a
  // built-in for every tenant too. The caller passes SYSTEM rows only.
  if (isTenantSelfHostProvider(service, provider)) return true;
  if (service === 'llm') return ENGINE_SERVED_PROVIDERS.has(provider);
  return isPlatformSelfHostProvider(service, provider);
}

/**
 * TASK-1150 — the provider a tenant holds for ITS OWN OpenAI-compatible service (owner decision
 * 2026-11-04, OD-1 and OD-2, on LLM, STT and TTS from day 1, OD-12). Embeddings stay
 * platform-only (`assertEmbeddingsPlatformManaged`), and rerank, vector and model-registry are
 * platform infrastructure, so none of those lists it.
 *
 * DELIBERATELY ON NONE OF THE OTHER LISTS, because each would say something false:
 *   `CLOUD_BYO_PROVIDERS`          it is no vendor account: no platform-default spend to gate, and
 *                                  a disabled default is no veto, since endpoints are independent.
 *   `ENGINE_SERVED_PROVIDERS`      the platform does not run it.
 *   `PLATFORM_SELF_HOST_PROVIDERS` a SYSTEM row is refused (`TENANT_SELF_HOST_ONLY`).
 *   `SELF_HOSTED_PROVIDER_IDS`     the ledger books a tenant row as `BYOK`, by funding.
 *
 * Locality comes from the MODEL ROW (`deploymentKind = SELF_HOSTED` → `local`, OD-9), so with no
 * row it stays `cloud`, which fails safe.
 *
 * TASK-1166 (OD-1) — the PLATFORM may hold it too, on the same services: a SYSTEM row with a
 * `providerType` is a self-hosted provider the platform operates and every tenant sees as a built-in.
 * SYSTEM rows on it are addressed by slug (several per service) and are reached by connection id
 * only, never by provider name (`isSlugAddressedSystemRow`). The name stays for its many readers.
 */
export const TENANT_SELF_HOST_PROVIDER_ID = 'openai-compatible';

export const TENANT_SELF_HOST_PROVIDERS: Readonly<Partial<Record<ProviderService, readonly string[]>>> = Object.freeze({
  llm: Object.freeze([TENANT_SELF_HOST_PROVIDER_ID]),
  stt: Object.freeze([TENANT_SELF_HOST_PROVIDER_ID]),
  tts: Object.freeze([TENANT_SELF_HOST_PROVIDER_ID]),
});

/** Whether `(service, provider)` names a tenant's own OpenAI-compatible service. */
export function isTenantSelfHostProvider(service: ProviderService, provider: string): boolean {
  return (TENANT_SELF_HOST_PROVIDERS[service] ?? []).includes(provider);
}

/**
 * TASK-1166 (OD-1) — whether a SYSTEM row on `(service, provider)` is one of several slug-addressed
 * siblings rather than THE platform row for its provider. Such a row is never a by-name fallback:
 * a model reaches it through `AiModel.sourceConnectionId`. Cloud vendors stay one SYSTEM row each.
 */
export function isSlugAddressedSystemRow(service: ProviderService, provider: string): boolean {
  return isTenantSelfHostProvider(service, provider);
}

/** Whether a TENANT may hold, and resolve, a connection row for `(service, provider)`. */
export function mayTenantHold(service: ProviderService, provider: string): boolean {
  return isCloudByoProvider(service, provider) || isTenantSelfHostProvider(service, provider);
}

/**
 * TASK-1150 Q-1a — hosts of known cloud vendors, refused on a tenant self-host connection until the admin acknowledges that host.
 *
 * A row on this provider is `local` (OD-9): raw PHI, no pseudonymization. Pointing one at a vendor
 * would label that vendor local, so it takes an explicit, per-host acknowledgement. Matched against a
 * bare hostname; `isKnownCloudVendorHost` lowercases it and drops a trailing dot first.
 *
 * A vendor's domain is matched with every host under it, because vendors publish regional and
 * data-residency hosts (`eu.api.openai.com`). This is a safeguard against mislabelling, not a
 * complete list: a CNAME to a vendor cannot be detected from the name a tenant types.
 */
const CLOUD_VENDOR_DOMAINS: readonly string[] = [
  'openai.com',
  'anthropic.com',
  'groq.com',
  'together.xyz',
  'mistral.ai',
  'cohere.com',
  'cohere.ai',
  'openrouter.ai',
  'googleapis.com',
];

const CLOUD_VENDOR_HOST_PATTERNS: readonly RegExp[] = [
  /\.openai\.azure\.com$/,
  /\.services\.ai\.azure\.com$/,
  /\.cognitiveservices\.azure\.com$/,
  // Regional, FIPS, China and VPC-endpoint forms. Other `amazonaws.com` hosts are a tenant's own servers.
  /(^|\.)bedrock[a-z0-9-]*\.[a-z0-9.-]*amazonaws\.com(\.cn)?$/,
];

export function isKnownCloudVendorHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.+$/, '');
  return (
    CLOUD_VENDOR_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`)) ||
    CLOUD_VENDOR_HOST_PATTERNS.some((pattern) => pattern.test(host))
  );
}

/** The union of every cloud BYO provider name across all services. */
export type CloudByoProvider = (typeof CLOUD_BYO_PROVIDERS)[ProviderService][number];

/**
 * The three-state meaning of a connection row's `enabled` flag.
 *
 * ONE wording, referenced by the request DTO, the response DTO and the
 * controller's Swagger annotations, so the semantics cannot drift between the
 * surfaces an operator actually reads. The console's helper text mirrors it.
 */
export const CONNECTION_ENABLED_SEMANTICS =
  'Three states, per (service, provider), evaluated on your DEFAULT connection for that provider: NO ROW = no ' +
  'opinion, so the platform-provided credential may serve this provider (subject to the tenant holding the ' +
  'platform-default entitlement). ENABLED with a key = your own credential serves it. DISABLED = a VETO: this ' +
  'provider is blocked for your tenant entirely, INCLUDING the platform-provided key, and the call fails rather ' +
  'than falling through to another provider. Disabling is how a tenant refuses a shared vendor account; deleting ' +
  'the row instead returns it to "no opinion". A NON-DEFAULT sibling connection is never read by the ' +
  'provider-name cascade: disabling one disables the models bound to THAT connection (their candidate fails ' +
  'closed and the chain walks on) and vetoes nothing. A self-hosted `openai-compatible` connection has no platform ' +
  'default behind it, so disabling it only disables it and vetoes nothing either.';

/**
 * Whether `(service, provider)` is a CLOUD VENDOR. For "may a tenant hold this", ask
 * `mayTenantHold`: until TASK-1150 the two had one answer, and this one was asked for both.
 *
 * The 1-arg form is a `@deprecated` transition shim that assumes `service='llm'`
 * so the `text-proxy.controller` keeps compiling until it
 * repoints to the service-first form; do not use it in new code.
 */
export function isCloudByoProvider(service: ProviderService, provider: string): boolean;
/** @deprecated 1-arg form assumes `service='llm'`; kept for the text-proxy transition (removes it). */
export function isCloudByoProvider(provider: string): boolean;
export function isCloudByoProvider(a: string, b?: string): boolean {
  const service = (b === undefined ? 'llm' : a) as ProviderService;
  const provider = b === undefined ? a : b;
  return (CLOUD_BYO_PROVIDERS[service] ?? []).includes(provider);
}

// ===========================================================================
// TASK-890 §3.7 — the provider CLASS table
// ===========================================================================

/**
 * Providers that SERVE weights themselves: an engine process the platform runs
 * which hosts its own model store. Available whenever their (SYSTEM) connection
 * row is ENABLED — there is no credential to bring and no bucket to stage.
 *
 * Moved here from `agent.service.ts` (TASK-890 L1) because three surfaces read
 * it now — the tenant catalogue, the agent publish gate and the BYO model
 * declaration — and a predicate that decides "is this model usable" belongs with
 * the connection vocabulary it is derived from, not inside one consumer.
 *
 * `lmstudio` is the alias the seeded rows still carry beside `lm-studio`; both
 * are kept deliberately (TASK-890 §3.11 "kept deliberately").
 *
 * TASK-1166 AC-A6 — derived from `PROVIDER_TYPES` (`@arcaai/types`): every legacy engine id of every
 * provider type, aliases included. Never spell the list again here.
 */
export const ENGINE_SERVED_PROVIDERS: ReadonlySet<string> = new Set<string>(LEGACY_ENGINE_PROVIDER_IDS);

/**
 * The SENTINEL provider meaning "one of the platform's OWN services loads these
 * weights from the models bucket" (`apps/stt`, `apps/nlp`, `apps/tts`) —
 * 23 of the 33 seeded rows carry it (§2.7 #13). It is deliberately in NEITHER
 * `ENGINE_SERVED_PROVIDERS` nor `CLOUD_BYO_PROVIDERS`: it is neither an engine
 * with its own store nor a vendor account, so its usability is the MEASURED
 * `AiModel.availability`, never a connection.
 */
export const PLATFORM_SELF_HOST_MODEL_PROVIDER = 'built-in';

/** The one non-BYO group id in the tenant catalogue (OD-L: "Hope provider", exactly one entry). */
export const PROVIDER_GROUP_HOPE = 'hope';

/**
 * Which HALF of the tenant catalogue a provider entry belongs to (§3.7).
 * A DTO label only: `AiModel.provider` keeps the engine/vendor id that routing
 * and the usage ledger are keyed on — `hope` is never a provider id.
 */
export type ProviderGroup = 'byo' | typeof PROVIDER_GROUP_HOPE;

/**
 * How a model row is SERVED, which is what decides whether it is usable and how
 * its readiness is measured (§3.7 class table):
 *
 *   `cloud-byo`          the tenant's own vendor account (its own `AiModel` row)
 *   `tenant-self-host`   the tenant's own OpenAI-compatible service (its own `AiModel` row)
 *   `cloud-platform`     the platform's vendor account, subject to the cascade + entitlement
 *   `engine-served`      an engine the platform runs which hosts its own weights
 *   `platform-self-host` weights the platform's own services load from the bucket
 */
export type ProviderClass = 'cloud-byo' | 'tenant-self-host' | 'cloud-platform' | 'engine-served' | 'platform-self-host';

/**
 * `AiModel.taskType` → the connection SERVICE that governs it, or `null` when no
 * connection plane governs that task at all (the NLP classification family is
 * served by `apps/nlp` from the bucket, with no vendor account and no engine).
 *
 * Declared as a total map over the enum so a new task type is a COMPILE error
 * here rather than a silently unclassified catalogue row.
 */
export const MODEL_TASK_TYPE_SERVICE: Readonly<Record<ModelTaskType, ProviderService | null>> = Object.freeze(
  Object.values(ModelTaskType).reduce(
    (acc, taskType) => {
      acc[taskType] = acc[taskType] ?? null;
      return acc;
    },
    {
      [ModelTaskType.TEXT_GENERATION]: 'llm',
      [ModelTaskType.TEXT2TEXT_GENERATION]: 'llm',
      [ModelTaskType.SUMMARIZATION]: 'llm',
      [ModelTaskType.TRANSLATION]: 'llm',
      // The guardrail screen IS an LLM (§2.7 #13 — the Hub tags it text-generation).
      [ModelTaskType.GUARDRAIL]: 'llm',
      [ModelTaskType.FEATURE_EXTRACTION]: 'embeddings',
      [ModelTaskType.SENTENCE_SIMILARITY]: 'embeddings',
      [ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION]: 'stt',
      [ModelTaskType.VOICE_ACTIVITY_DETECTION]: 'stt',
      [ModelTaskType.SPEAKER_DIARIZATION]: 'stt',
      [ModelTaskType.SPEAKER_EMBEDDING]: 'stt',
      [ModelTaskType.AUDIO_CLASSIFICATION]: 'stt',
      [ModelTaskType.AUDIO_TO_AUDIO]: 'stt',
      [ModelTaskType.TEXT_TO_SPEECH]: 'tts',
      [ModelTaskType.TEXT_TO_AUDIO]: 'tts',
    } as Record<ModelTaskType, ProviderService | null>,
  ),
);

/**
 * The class of ONE catalogue row (§3.7). `null` = the row names no provider this
 * platform can serve: hidden from tenants, counted for a super admin
 * (`unassignedProviderCount`) so an unassigned row is visible to the person who
 * can fix it rather than silently absent for everyone.
 *
 * Order matters. A TENANT-owned row on the tenant self-host provider is
 * `tenant-self-host` (TASK-1150, owner decision 2026-11-04). Any other TENANT-owned row is
 * `cloud-byo` whatever its provider says: the tenant plane owns no platform engines and
 * stages no weights, so such a row can only be its own vendor account (§2.7 #9: a tenant
 * `AiModel` row IS the BYO declaration). Only SYSTEM rows reach the three platform classes.
 * TASK-1166 (OD-1) — a SYSTEM row on the self-hosted provider (`openai-compatible`, llm/stt/tts) is
 * `engine-served`: a server the platform operates, usable while its connection is enabled. Its
 * connection is the one the row names (`sourceConnectionId`), never one found by provider name.
 */
export function providerClassOf(
  service: ProviderService | null,
  provider: string | null | undefined,
  row: { tenantId: string },
): ProviderClass | null {
  if (row.tenantId !== SYSTEM_TENANT_ID) {
    return service && provider && isTenantSelfHostProvider(service, provider) ? 'tenant-self-host' : 'cloud-byo';
  }
  if (!provider) return null;
  if (provider === PLATFORM_SELF_HOST_MODEL_PROVIDER) return 'platform-self-host';
  // TASK-1021 — the engine check comes BEFORE the self-host list: `vllm` is on both
  // (`PLATFORM_SELF_HOST_PROVIDERS.stt` makes its connection SYSTEM-only and opens the ASR
  // credential gate), and its rows must be judged by that connection, not by the bucket (D-13).
  if (ENGINE_SERVED_PROVIDERS.has(provider)) return 'engine-served';
  if (service && isSlugAddressedSystemRow(service, provider)) return 'engine-served';
  if (service && isPlatformSelfHostProvider(service, provider)) return 'platform-self-host';
  if (service && isCloudByoProvider(service, provider)) return 'cloud-platform';
  return null;
}

// ===========================================================================
// TASK-958 — multiplicity: several connections of one provider per tenant
// ===========================================================================

/**
 * Every provider id this platform RECOGNISES, across every service.
 *
 * Used for ONE decision: when a tenant PUTs `admin/providers/:service/:slug`
 * with no `provider` in the body, is the slug itself a provider id?
 *
 *  - YES → the write is the pre-TASK-958 shape (`PUT llm/openai`), the provider
 *    is the slug, and the existing governance answers it: a cloud BYO pair is
 *    allowed, a platform-managed one is the same 403 it always was.
 *  - NO → the caller means a NAMED sibling and must say which vendor it is
 *    (400 `CONNECTION_PROVIDER_REQUIRED`).
 *
 * DELIBERATELY SERVICE-AGNOSTIC. `openai` is a real provider id that a tenant
 * may not hold under `tts`; answering "unknown slug, name your provider" there
 * would replace today's 403 with a 400 and tell an operator the wrong thing.
 * The privilege boundary is `assertWriteAllowed`'s to draw, per (service,
 * provider); this set only decides whether a provider was NAMED at all.
 *
 * The literals are the platform-managed planes that have a SYSTEM row but no BYO
 * entry anywhere (`model-registry:{huggingface,s3}`, `rerank:tei`, `deployment:gitlab`), so no
 * other list above carries them. They are spelled here rather than imported
 * from `built-in-defaults.ts` because that module imports this one.
 */
export const KNOWN_PROVIDER_IDS: ReadonlySet<string> = new Set<string>([
  ...Object.values(CLOUD_BYO_PROVIDERS).flatMap((ids) => [...ids]),
  ...Object.values(PLATFORM_SELF_HOST_PROVIDERS).flatMap((ids) => [...(ids ?? [])]),
  ...Object.values(TENANT_SELF_HOST_PROVIDERS).flatMap((ids) => [...(ids ?? [])]),
  ...Object.values(PLATFORM_IN_PROCESS_ENGINE_PROVIDERS).flatMap((ids) => [...(ids ?? [])]),
  ...ENGINE_SERVED_PROVIDERS,
  PLATFORM_SELF_HOST_MODEL_PROVIDER,
  'huggingface',
  's3',
  'tei',
  // TASK-1165 — `deployment:gitlab`, the vLLM placement service's deployment-repo token.
  'gitlab',
]);

/** Whether `provider` names a serving provider this platform knows — see `KNOWN_PROVIDER_IDS`. */
export function isKnownProviderId(provider: string): boolean {
  return KNOWN_PROVIDER_IDS.has(provider);
}

/**
 * Connection names that are already spoken for by the ROUTE, not by a vendor.
 *
 * `GET admin/providers/:service/platform-defaults` is declared BEFORE
 * `:service/:slug` (Nest matches in declaration order), so a row actually named
 * `platform-defaults` could be written and deleted but never read back — the
 * literal segment wins. A name whose row cannot be read is a trap, so it is
 * refused at the one place it can be: the write.
 *
 * Kept beside `KNOWN_PROVIDER_IDS` because the two halves answer the same
 * question ("may this string be a connection's name?") and a reader who finds
 * one must find the other.
 */
export const RESERVED_CONNECTION_SLUGS: ReadonlySet<string> = new Set<string>(['platform-defaults']);

/**
 * The named refusals of the connection plane (TASK-958 §4.1).
 *
 * Codes, not prose: a console dialog and an SDK caller both branch on these,
 * and both would otherwise have to match on a message. Every one is thrown as
 * `new BadRequestException({ code, message, ...detail })` /
 * `new ConflictException(...)`, the `BYO_SLUG_SHADOWS_PLATFORM` shape.
 */
export const CONNECTION_ERROR_CODES = Object.freeze({
  /** 400 — the slug fails `AiProviderConnectionEntity.SLUG_PATTERN`. */
  SLUG_INVALID: 'CONNECTION_SLUG_INVALID',
  /** 400 — a new slug that is not itself a provider id, with no `provider` in the body. */
  PROVIDER_REQUIRED: 'CONNECTION_PROVIDER_REQUIRED',
  /**
   * 400 — the slug names something that is not this connection's to be called:
   * ANOTHER vendor's provider id (`PUT tts/azure {provider:'sarvam'}`), or a
   * literal route segment (`platform-defaults`).
   *
   * The first half is a SECURITY refusal, not a tidiness one: a connection's
   * slug is its `connection_key` on the TTS/STT wire and the prefix of every
   * model slug it mints, so a row named after a provider it does not serve
   * aliases that provider's credential for every reader that folds by key.
   * `detail.reason` is `provider-id` or `route-segment`.
   */
  SLUG_RESERVED: 'CONNECTION_SLUG_RESERVED',
  /** 400 — a NON-DEFAULT row on a service that serves no per-tenant model rows (D-9). */
  MULTIPLICITY_UNSUPPORTED: 'CONNECTION_MULTIPLICITY_UNSUPPORTED',
  /**
   * 400 — the platform (SYSTEM) tier is one row per CLOUD provider: `slug === provider`, always the default.
   * TASK-1166 (OD-1) — self-hosted SYSTEM rows (`openai-compatible`) are slug-addressed siblings instead.
   */
  PLATFORM_ONE_PER_PROVIDER: 'PLATFORM_CONNECTION_PER_PROVIDER',
  /**
   * 400 — `isDefault: false` on the row that IS (or would be) the default.
   *
   * Not in §4.1's table, which named the rule without naming a code: a provider
   * group with no default is unresolvable by every consumer that binds by
   * provider name, so the refusal needs a code the console can branch on just
   * like its siblings. Re-point the default by sending `isDefault: true` on the
   * row that should hold it — that flip clears the old one atomically.
   */
  DEFAULT_REQUIRED: 'CONNECTION_DEFAULT_REQUIRED',
  /** 409 — PUT on an existing slug naming a different provider (slug and provider are both immutable). */
  PROVIDER_IMMUTABLE: 'CONNECTION_PROVIDER_IMMUTABLE',
  /** 409 — DELETE of the default while siblings live (OQ-6: refuse, never auto-promote). */
  IS_DEFAULT: 'CONNECTION_IS_DEFAULT',
  /** 409 — a declared model's slug is already minted by another connection of this tenant. */
  BYO_SLUG_TAKEN: 'BYO_SLUG_TAKEN',
  /** 409 — a declared model's slug would shadow a platform row (pre-existing, P-29). */
  BYO_SLUG_SHADOWS_PLATFORM: 'BYO_SLUG_SHADOWS_PLATFORM',
  /**
   * 400 — a tenant's test-connection falls back to the PLATFORM credential and the
   * body names a different endpoint (`baseUrl`/`region`/`apiVersion`/`deploymentName`).
   * The platform key is presented only to the endpoint the platform stored.
   */
  PLATFORM_KEY_ENDPOINT_LOCKED: 'PLATFORM_KEY_ENDPOINT_LOCKED',
  /**
   * 400 — the self-hosted provider on a service that does not serve it (embeddings and the integration
   * planes, AC-A5). Since TASK-1166 a SYSTEM `openai-compatible` row on llm/stt/tts is allowed.
   */
  TENANT_SELF_HOST_ONLY: 'CONNECTION_TENANT_SELF_HOST_ONLY',
  /** 400 — a tenant self-host connection with no `baseUrl`: nothing else says where it is. */
  ENDPOINT_REQUIRED: 'CONNECTION_ENDPOINT_REQUIRED',
  /** 400 — a tenant self-host connection on a known vendor's host, which would label it local. */
  CLOUD_VENDOR_HOST: 'CONNECTION_CLOUD_VENDOR_HOST',
  /** 400 — `apiKey` sent with `extraJson.authMode: none`. */
  AUTH_MODE_KEY_CONFLICT: 'CONNECTION_AUTH_MODE_KEY_CONFLICT',
  /** 400 — TASK-1166 AC-A1: a SYSTEM self-hosted connection must say which provider type it is. */
  PROVIDER_TYPE_REQUIRED: 'CONNECTION_PROVIDER_TYPE_REQUIRED',
  /** 400 — TASK-1166: `providerType` on a provider that has no type (a cloud vendor, an engine row). */
  PROVIDER_TYPE_NOT_APPLICABLE: 'CONNECTION_PROVIDER_TYPE_NOT_APPLICABLE',
  /** 409 — TASK-1166 AC-A2: a create on a SYSTEM self-hosted slug already taken; carries `suggestedSlug`. */
  SLUG_TAKEN: 'CONNECTION_SLUG_TAKEN',
  /** 403 — a platform admin switched tenant self-hosted inference off for this tenant. */
  TENANT_SELF_HOSTED_INFERENCE_DISABLED: 'TENANT_SELF_HOSTED_INFERENCE_DISABLED',
} as const);

/**
 * The entitlement key bounding how many connections one tenant may hold, across
 * every service (D-8 / OQ-4). `null` = unbounded, which is every plan today.
 */
export const MAX_AI_PROVIDER_CONNECTIONS_KEY = 'maxAiProviderConnections' as const;
