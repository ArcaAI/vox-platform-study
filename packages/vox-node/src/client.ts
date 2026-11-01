/**
 * `HopeClient` — the top-level entry point for `@arcaai/vox-node`. Wires one
 * `core/transport.ts#Transport` instance (connection-level config: base URL,
 * credentials, retry/timeout defaults) into every resource
 * (`src/resources/**`), which is the only thing this module does — no
 * request logic lives here.
 *
 * Named `HopeClient` (a client for the HOPE gateway), not `VoxNodeClient` —
 * by design, the package brand (`@arcaai/vox-node`) and the
 * client class name are deliberately different: the package name carries
 * brand continuity with the browser `@arcaai/vox` SDK, while the class name
 * says what it actually talks to.
 */

import { ServiceAccountTokenProvider } from './core/service-account-token';
import type { ServiceAccountCredentials } from './core/service-account-token';
import { Telemetry, instrumentResource, loggerFromEnv } from './core/telemetry';
import type { HopeHooks, HopeLogger } from './core/telemetry';
import { Transport } from './core/transport';
import {
  AdminNamespace,
  AgentsResource,
  ConsultationsResource,
  DnaWritingStyleResource,
  DocumentTemplatesResource,
  JobsResource,
  NotificationsResource,
  SttResource,
  TenantsResource,
  WorkflowsResource,
} from './resources';

export type { HopeHooks, HopeLogger, HopeRequestHookContext } from './core/telemetry';

/** Constructor options for {@link HopeClient}. */
export interface HopeClientOptions {
  /** e.g. `http://localhost:8868`. */
  baseUrl: string;
  /** Sent as `X-API-Key` on every request. Mutually exclusive with {@link serviceAccount}. */
  apiKey?: string;
  /**
   * Authenticate as a SERVICE ACCOUNT — HOPE's machine credential, and the
   * only machine path to the `/api/v1/admin/*` plane (a tenant API key is
   * refused there by policy, not by omission).
   *
   * The SDK exchanges `(clientId, clientSecret)` for a short-lived opaque
   * token on first use and keeps it fresh; you never handle the token.
   *
   * **`workingTenantId` binds at TOKEN EXCHANGE, not per request** — unlike
   * `tenantId`, which travels on every API-key request. One client acts on one
   * working tenant for its lifetime; construct a second client to act on
   * another. Full rationale in `core/service-account-token.ts`.
   *
   * Mutually exclusive with both {@link apiKey} (the gateway refuses two
   * credential classes on one request) and {@link tenantId} (which would be a
   * second, conflicting statement of tenancy). Both combinations throw at
   * construction.
   */
  serviceAccount?: ServiceAccountCredentials;
  /** Sent as `X-Tenant-Id` on every request — super-admin API keys only. Not used with {@link serviceAccount}. */
  tenantId?: string;
  /** Default `2`. */
  maxRetries?: number;
  /** Per-request timeout in ms. Default `60_000`. */
  timeout?: number;
  /** Injectable for tests/proxies; defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /**
   * Structured logger (TASK-1071) — `{ debug, info, warn, error }(message, fields)`, pino/console
   * compatible, every method optional. Receives one line per attempt (`hope.request` /
   * `hope.response` at debug), per retry and per final failure (`hope.retry` / `hope.error` at warn),
   * with method, URL TEMPLATE, attempt, request id, status, duration and error class — never a body.
   * Default: silent, unless `HOPE_LOG=debug|info|warn|error` is set, which logs to `console`.
   */
  logger?: HopeLogger;
  /**
   * Request lifecycle hooks (TASK-1071): `onRequest` / `onResponse` / `onRetry` / `onError`, each
   * given `{ operation, method, urlTemplate, attempt, requestId, status?, durationMs?, error? }`.
   * Synchronous; a hook that throws is logged and ignored, never failing the request.
   */
  hooks?: HopeHooks;
  /**
   * `false` stops the SDK opening its own CLIENT span per HTTP attempt — set it when the host
   * already auto-instruments `fetch`/`undici`, to avoid duplicate HTTP spans. The logical
   * `hope.<resource>.<op>` spans and the `traceparent` header are unaffected. Default `true`.
   * Without `@opentelemetry/api` installed and an SDK registered by the host, no span is created
   * either way.
   */
  instrumentHttp?: boolean;
}

/**
 * The HOPE Node SDK client. Construction never touches the network — it only
 * builds the shared `Transport` and the resource instances hanging off it.
 *
 * ```ts
 * const hope = new HopeClient({ baseUrl: process.env.HOPE_API_URL!, apiKey: process.env.HOPE_API_KEY! });
 * const consultation = await hope.consultations.open({ patientId: 'p-1' });
 * const { jobId } = await hope.consultations.summaries.generateAsync(consultation.id, {});
 * const summary = await hope.jobs.waitFor(jobId);
 * ```
 */
export class HopeClient {
  /**
   * The CONSULTATION plane: `open` a consultation, drive its `recording`, read
   * its four live `streams`, write `addContext` items, and read its
   * `summaries`. `workflows` runs a published workflow against it.
   *
   * TASK-933 turned this from a read into the realtime lifecycle. A
   * service-account client must name the clinician it acts for on `open` — see
   * {@link ConsultationsResource.open}.
   */
  readonly consultations: ConsultationsResource;
  /** P0.5 — async job get/cancel/stream/subscribe/waitFor. */
  readonly jobs: JobsResource;
  /**
   * The STT STREAMING-SESSION plane (TASK-933): open a session, keep its
   * single-use ticket fresh, close it, and build the
   * {@link RealtimeSttSocket} that streams PCM16 to `/ws/stt/stream`.
   *
   * This is a socket client for a wire protocol, NOT an audio pipeline: no
   * capture, no VAD, no denoise, no model. Which ASR runs is the tenant's
   * published `SPEECH_TO_TEXT` agent, resolved by the gateway.
   */
  readonly stt: SttResource;
  /**
   * The caller's OWN tenant (`/api/v1/tenants/me/*`) — read-only, business
   * plane. Today: consultation context-schema discovery, the bundle a
   * schema-aware {@link ConsultationsResource.addContext} write pins against.
   */
  readonly tenants: TenantsResource;
  /**
   * The WORKFLOW INVOCATION plane — run a tenant's published
   * workflows as products, async / blocking / streaming.
   *
   * API-key credential ONLY: `route-manifest.json` records `svcScopes: []` on
   * every route here, so a service-account client is refused at the call site
   * with an explanation rather than a 403 no grant can fix. That makes this
   * the exact mirror of {@link admin}, which is service-account only.
   *
   * To run a workflow AGAINST a consultation, use
   * `hope.consultations.workflows` — a different plane, with its own ability
   * and its own scope.
   */
  readonly workflows: WorkflowsResource;
  /**
   * The published-AGENT invocation plane (TASK-865, over the TASK-863 routes):
   * list/get a tenant's published agents, invoke an LLM agent (blocking or
   * streaming), synthesize speech, submit a batch transcription. Same
   * credential rule as {@link workflows}: API key only.
   */
  readonly agents: AgentsResource;
  /**
   * `hope.dnaWritingStyle` (TASK-974) — submit a clinician's time-ordered
   * writing samples so the platform's hidden `dna-writing-style-analyst`
   * agent can regenerate their writing-style report, and track the
   * resulting job (`ingest` / `getIngestJob` / `waitForIngestJob`).
   *
   * Business plane, reachable by BOTH machine credential classes — unlike
   * {@link workflows}/{@link agents}, no credential class is refused here.
   */
  readonly dnaWritingStyle: DnaWritingStyleResource;
  /**
   * `hope.documentTemplates` (TASK-1102) — the tenant's selectable document templates and a
   * clinician's own per-visit-type bindings (`listSelectable`, `preferences.list/get/set/clear`).
   * A service-account client must name `clinicianUserId` on every `preferences.*` call.
   */
  readonly documentTemplates: DocumentTemplatesResource;
  /**
   * `hope.notifications` (TASK-1104) — the clinician notification inbox: `list` / `iterate` /
   * `unreadCount` / `markRead` / `markAllRead`, plus `subscribe` (one clinician) and
   * `subscribeTenant` (service account, the whole working tenant). A service-account client must
   * name `clinicianUserId` on every owner-scoped call.
   */
  readonly notifications: NotificationsResource;
  /**
   * The `/api/v1/admin/**` administration plane — 48 areas, one property per
   * `svc:admin:*` scope.
   *
   * Requires a {@link HopeClientOptions.serviceAccount} credential. The plane
   * refuses a tenant API key by POLICY, not by omission (`@ForbidApiKey()` on
   * every admin controller), so an api-key client that reaches for
   * `hope.admin` gets 401/403 from the gateway, not a missing method. The
   * namespace is still constructed either way: which credential is on the wire
   * is a transport concern, and pretending the surface does not exist would
   * only turn a clear runtime refusal into a confusing `undefined`.
   */
  readonly admin: AdminNamespace;

  constructor(options: HopeClientOptions) {
    if (!options.baseUrl) {
      throw new Error('HopeClient requires a non-empty `baseUrl` (e.g. "http://localhost:8868").');
    }
    // The gateway rejects a request presenting two credential classes
    // (`UnifiedAuthGuard`), and would rather 401 than silently prefer one.
    // Failing HERE turns that runtime refusal into a programming error the
    // integrator sees on the first construction rather than the first call.
    if (options.apiKey && options.serviceAccount) {
      throw new Error(
        'HopeClient accepts exactly one credential: `apiKey` OR `serviceAccount`, never both — the gateway rejects a request carrying two credential classes.',
      );
    }
    // Not an oversight to be lenient about: an integrator setting `tenantId`
    // alongside a service account is acting on the API-key intuition that
    // tenancy is per-request. It is not — it is bound at token exchange — so
    // this option would be silently ignored, which is the worst outcome.
    if (options.tenantId && options.serviceAccount) {
      throw new Error(
        '`tenantId` is not used with a service account: the working tenant is bound at TOKEN EXCHANGE, not per request. Set `serviceAccount.workingTenantId` instead.',
      );
    }

    // One telemetry context for the client and its token-exchange transport (TASK-1071).
    const telemetry = new Telemetry({
      logger: options.logger ?? loggerFromEnv(),
      hooks: options.hooks,
      instrumentHttp: options.instrumentHttp,
      credentialClass: options.serviceAccount ? 'service_account' : options.apiKey ? 'api_key' : 'none',
    });

    const serviceAccountTokens = options.serviceAccount
      ? new ServiceAccountTokenProvider({
          // A SEPARATE, credential-less transport for the exchange call, given
          // the RAW `fetch` rather than the 401-recovering wrapper below — an
          // exchange that 401s must surface as "bad credentials", never
          // trigger another exchange.
          transport: new Transport({
            baseUrl: options.baseUrl,
            maxRetries: options.maxRetries,
            timeoutMs: options.timeout,
            fetch: options.fetch,
            telemetry,
          }),
          credentials: options.serviceAccount,
        })
      : undefined;

    const transport = new Transport({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      getServiceAccountToken: serviceAccountTokens && (() => serviceAccountTokens.getToken()),
      tenantId: options.tenantId,
      maxRetries: options.maxRetries,
      timeoutMs: options.timeout,
      // The wrapper re-exchanges once and retries once on a 401 — the
      // mid-flight-revocation path; see `ServiceAccountTokenProvider.authenticatedFetch`.
      fetch: serviceAccountTokens ? serviceAccountTokens.authenticatedFetch(options.fetch ?? fetch) : options.fetch,
      // A signed result URL is not the gateway: fetch it WITHOUT the wrapper above, whose 401
      // recovery (re-exchange, retry) is gateway-specific. Credentials are never sent either way —
      // they are added by `Transport`, which `fetchExternal` bypasses.
      rawFetch: options.fetch ?? fetch,
      telemetry,
    });

    // Which credential class this client carries is fixed at construction (the
    // two are mutually exclusive, enforced above), so it is passed down once
    // rather than re-derived per call. The workflow plane is the only surface
    // that acts on it — see `resources/workflows.ts#assertApiKeyPlane`.
    const isServiceAccount = options.serviceAccount !== undefined;

    // Every resource method runs as the logical operation `hope.<resource>.<method>` — the INTERNAL
    // span that parents its HTTP spans and the `operation` its hooks report. See
    // `core/telemetry.ts#instrumentResource`.
    const instrument = <R extends object>(name: string, resource: R): R => instrumentResource(telemetry, `hope.${name}`, resource);
    this.consultations = instrument('consultations', new ConsultationsResource(transport, isServiceAccount, { fetch: options.fetch ?? fetch }));
    this.jobs = instrument('jobs', new JobsResource(transport));
    this.stt = instrument('stt', new SttResource(transport));
    this.tenants = instrument('tenants', new TenantsResource(transport));
    this.workflows = instrument('workflows', new WorkflowsResource(transport, isServiceAccount));
    this.agents = instrument('agents', new AgentsResource(transport));
    this.dnaWritingStyle = instrument('dnaWritingStyle', new DnaWritingStyleResource(transport));
    this.documentTemplates = instrument('documentTemplates', new DocumentTemplatesResource(transport, isServiceAccount));
    this.notifications = instrument('notifications', new NotificationsResource(transport, isServiceAccount));
    this.admin = instrument('admin', new AdminNamespace(transport));
  }
}
