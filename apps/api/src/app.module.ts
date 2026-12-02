import {
  AgentTrajectoryRetentionServiceModule,
  // exports IApiKeyService so `TieredThrottlerGuard` (APP_GUARD
  // below) can resolve an API key's tenant from this module's injector.
  ApiKeyServiceModule,
  AuditLogServiceModule,
  AuditRetentionServiceModule,
  AuthServiceModule,
  AuthorizationModule,
  BlobStorageModule,
  CommonServiceModule,
  ConfigModule,
  // Consent & ABAC. Exports IConsultationConsentService — the
  // `assertConsent` choke point `PatientConsentGuard` (APP_GUARD below)
  // resolves from THIS module's injector, same reason
  // OriginRegistryServiceModule is imported at root instead of only inside
  // a feature module.
  ConsentServiceModule,
  ConsultationTimeoutSweepServiceModule,
  ConsultationLifecycleModule,
  ConsultationAttachmentServiceModule,
  FactLedgerServiceModule,
  FeedbackRollupServiceModule,
  SttJobReaperServiceModule,
  // scheduled hard-delete of soft-deleted DNA
  // writing-style profiles past their retention window ("purge later").
  DnaProfileRetentionServiceModule,
  EntitlementsServiceModule,
  JWT_AUTH_GUARD,
  SERVICE_ACCOUNT_AUTHENTICATOR,
  ServiceAccountService,
  ServiceAccountServiceModule,
  LoggingServiceModule,
  ObservabilityModule,
  OriginRegistryServiceModule,
  RateLimitServiceModule,
  RedisServiceModule,
  StorageSnapshotServiceModule,
  SysEventServiceModule,
  // TASK-1025 G2 — scheduled purge of deleted tenants' retained buckets.
  TenantStoragePurgeServiceModule,
  RecordingRetentionServiceModule,
  UnifiedAuthGuard,
  UsageLedgerServiceModule,
  TenantLockModule,
  DocumentTemplateResolutionModule,
} from '@arcaai/applications';
import { CoreDatabaseModule, JobQueue } from '@arcaai/domains';
import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { RequiresIfMatchGuard } from './decorators/requiresIfMatch.guard';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ClsGuard, ClsModule } from 'nestjs-cls';
import { GLOBAL_EXCEPTION_FILTERS } from './filters/global-filters';
import { CLS_MODULE_OPTIONS } from './request-id';
import { JwtAuthGuard, OriginTenantBindingGuard, PatientConsentGuard } from './guards';
import { ContextInterceptor, ExceptionInterceptor, ImpersonationAuditInterceptor, MaintenanceInterceptor, MetricsInterceptor } from './interceptors';
import { TenantOwnedResourceModule, TenantOwnedResourceSseGuard } from './common';
import { GracefulShutdownModule } from './services';
import { TenantContextProviderModule } from './database/tenant-context.provider';
import { VaultPrismaFactoryModule } from './vault-prisma.module';
import { VaultRotationWorkerModule } from './workers/vault-rotation.worker.module';
import { ThrottleConfigModule, TieredThrottlerGuard } from './modules/throttle';

// Feature modules
import { RateLimitAdminModule } from './modules/admin-rate-limit/rate-limit-admin.module';
// /admin/ai-services read-only Guardrail/NLP proxy plane.
import { AiInferenceModule } from './modules/ai-inference/ai-inference.module';
import { AiProviderConnectionModule } from './modules/ai-provider-connection/ai-provider-connection.module';
import { AiProviderGovernanceModule } from './modules/ai-provider-governance/ai-provider-governance.module';
import { AiRoutingPolicyModule } from './modules/ai-routing-policy/ai-routing-policy.module';
import { AiServiceAdminModule } from './modules/ai-service-admin/ai-service-admin.module';
import { NlpTaskInstructionsModule } from './modules/nlp-task-instructions/nlp-task-instructions.module';
import { ApiKeyModule } from './modules/api-key/api-key.module';
import { ServiceAccountModule } from './modules/service-account/service-account.module';
import { AuditLogModule } from './modules/audit-log/audit-log.module';
import { AuthModule } from './modules/auth/auth.module';
// /admin/settings global-settings CRUD (super-admin tier).
import { GlobalSettingModule } from './modules/global-setting/global-setting.module';
// /admin/settings/catalog capability inventory (registered
// BEFORE GlobalSettingModule so the static route wins over admin/settings/:id).
import { PlatformKnobsModule } from './modules/platform-knobs/platform-knobs.module';
import { SecurityPolicyModule } from './modules/security-policy/security-policy.module';
import { SettingsCatalogModule } from './modules/settings-catalog/settings-catalog.module';
import { ConsultationModule } from './modules/consultation/consultation.module';
import { GovernedPromptModule } from './modules/governed-prompt/governed-prompt.module';
import { ConsentModule } from './modules/consent/consent.module';
import { ChangelogModule } from './modules/changelog/changelog.module';
import { DepartmentModule } from './modules/department/department.module';
import { TenantAllowedOriginModule } from './modules/tenant-allowed-origin/tenant-allowed-origin.module';
import { ConsultationContextSchemaModule } from './modules/consultation-context-schema/consultation-context-schema.module';
import { DocumentTemplateModule } from './modules/document-template/document-template.module';
import { DocumentTemplateAssignmentModule } from './modules/document-template-assignment/document-template-assignment.module';
import { KnowledgeModule } from './modules/knowledge/knowledge.module';
import { AgentPromotionModule } from './modules/agent-promotion/agent-promotion.module';
import { DnaWritingStyleModule } from './modules/dna-writing-style/dna-writing-style.module';
import { PromptInspectorModule } from './modules/prompt-inspector/prompt-inspector.module';
import { EntitlementsApiModule } from './modules/entitlements/entitlements.module';
import { ProviderSpendCapApiModule } from './modules/provider-spend-cap/provider-spend-cap.module';
// billing: SELL rate card + invoice lifecycle + tenant self-service reads.
import { BillingApiModule } from './modules/billing/billing.module';
// usage analytics: admin/global + tenant self-service reads over the ledger rollups.
import { AdminUsageApiModule } from './modules/admin-usage/admin-usage.module';
import { AiInferenceAttemptApiModule } from './modules/ai-inference-attempt/ai-inference-attempt.module';
import { AiInferenceActivityApiModule } from './modules/ai-inference-activity/ai-inference-activity.module';
// harness administration & observability console (/admin/harness/*).
import { HarnessAdminModule } from './modules/harness-admin/harness-admin.module';
// ordered agentic-session trajectory read plane (/admin/agent-trajectory/*).
import { AgentTrajectoryModule } from './modules/agent-trajectory/agent-trajectory.module';
// Phase 3A item 6 — read-only agentic instruction inventory (/admin/agentic/*).
import { AgenticAdminModule } from './modules/agentic-admin/agentic-admin.module';
import { McpAdminModule } from './modules/mcp-admin/mcp-admin.module';
// tenant-scoped external identity provider (OIDC) admin surface.
import { TenantIdpConfigModule } from './modules/tenant-idp-config/tenant-idp-config.module';
import { HealthModule } from './modules/health/health.module';
import { InternalModule } from './modules/internal/internal.module';
import { ServiceReleaseModule } from './modules/service-release/service-release.module';
import { PlatformAlertModule } from './modules/platform-alert/platform-alert.module';
import { MonitoringModule } from './modules/monitoring/monitoring.module';
// /admin/notifications (read/update/delete over system-emitted rows).
import { NotificationModule } from './modules/notification/notification.module';
import { PlatformMetricsModule } from './modules/platform-metrics/platform-metrics.module';
import { AiModelModule } from './modules/ai-model/ai-model.module';
import { InferenceEnginesModule } from './modules/inference-engines/inference-engines.module';
import { ModelResidencyModule } from './modules/model-residency/model-residency.module';
import { GuardrailPolicyModule } from './modules/guardrail-policy/guardrail-policy.module';
import { PromptManagementModule } from './modules/prompt-management/prompt-management.module';
import { PrismaStudioModule, shouldEnablePrismaStudio } from './modules/pstudio/pstudio.module';
import { PrismaStudioStatusModule } from './modules/pstudio/pstudio-status.module';
import { QueueAdminModule } from './modules/queue-admin/queue-admin.module';
import { RbacModule } from './modules/rbac/rbac.module';
// /admin/resource-subscriptions (CRUD + toggle).
import { ResourceSubscriptionModule } from './modules/resource-subscription/resource-subscription.module';
import { StorageAccessKeyModule } from './modules/storage-access-key/storage-access-key.module';
import { StorageModule } from './modules/storage/storage.module';
import { MediaModule } from './modules/media/media.module';
import { StreamingModule } from './modules/streaming/streaming.module';
import { SpeechModule } from './modules/speech/speech.module';
import { TenantBucketModule } from './modules/tenant-bucket/tenant-bucket.module';
import { TenantCheckpointModule } from './modules/tenant-checkpoint/tenant-checkpoint.module';
import { TenantLockGuard } from './guards/tenant-lock.guard';
import { TenantFrontendConfigModule } from './modules/tenant-frontend-config/tenant-frontend-config.module';
import { GuardrailAvailabilityModule } from './modules/guardrail-availability/guardrail-availability.module';
import { TenantStorageConfigModule } from './modules/tenant-storage-config/tenant-storage-config.module';
import { TenantModule } from './modules/tenant/tenant.module';
import { UserModule } from './modules/user/user.module';
import { TelemetryModule } from './modules/telemetry/telemetry.module';
import { VoiceProfileModule } from './modules/voice-profile/voice-profile.module';
// /admin/webhooks (CRUD + delivery-log reads).
import { WebhookModule } from './modules/webhook/webhook.module';
// TASK-863 — /agents (business plane) + /admin/agents, /admin/agent-assignments.
import { AgentModule } from './modules/agent/agent.module';
import { AgentAdminModule } from './modules/agent-admin/agent-admin.module';
import { WorkflowDefinitionModule } from './modules/workflow-definition/workflow-definition.module';
import { WorkflowInvariantRuleModule } from './modules/workflow-invariant-rule/workflow-invariant-rule.module';
import { WorkflowAssignmentModule } from './modules/workflow-assignment/workflow-assignment.module';
import { WorkflowNodeModule } from './modules/workflow-node/workflow-node.module';
import { WorkflowRunModule } from './modules/workflow-run/workflow-run.module';
import { WorkflowSandboxRunModule } from './modules/workflow-sandbox-run/workflow-sandbox-run.module';
import { WorkflowTestFixtureModule } from './modules/workflow-test-fixture/workflow-test-fixture.module';
import { WorkflowsModule } from './modules/workflows/workflows.module';
import { RateLimitHeadersInterceptor } from './modules/throttle/rate-limit-headers.interceptor';
import { ConsultationHistoryModule } from './modules/consultation-history/consultation-history.module';
import { DocumentTemplatePreferenceModule } from './modules/document-template-preference/document-template-preference.module';

const interceptors = [
  {
    provide: APP_INTERCEPTOR,
    useClass: MetricsInterceptor,
  },
  {
    // Advertises the applied rate-limit policy. Reads only what
    // `TieredThrottlerGuard` stashed on the request, so it costs nothing on a
    // route the guard skipped.
    provide: APP_INTERCEPTOR,
    useClass: RateLimitHeadersInterceptor,
  },
  {
    provide: APP_INTERCEPTOR,
    useClass: ContextInterceptor,
  },
  {
    provide: APP_INTERCEPTOR,
    useClass: ExceptionInterceptor,
  },
  {
    provide: APP_INTERCEPTOR,
    useClass: MaintenanceInterceptor,
  },
  {
    provide: APP_INTERCEPTOR,
    useClass: ImpersonationAuditInterceptor,
  },
];

// Guards execute in declaration order. UnifiedAuthGuard MUST come first
// so authentication is established before any concurrency / ownership
// check that depends on the resolved CLS user / tenant context.
//
// UnifiedAuthGuard registers as APP_GUARD so the application default is
// deny. `@Public()` is the explicit opt-out (read via SKIP_AUTH_KEY
// metadata); `@Authorize()` / `@CanXxx()` decorators continue to gate
// per-route authorization on top of the unified auth pass.
//
// RequiresIfMatchGuard is the global guard that propagates the
// `@RequiresIfMatch()` marker onto `req._requiresIfMatch`. The companion
// `@ExpectedVersion()` param decorator then throws `428 Precondition
// Required` if the inbound `If-Match` header is absent on an annotated
// route. Non-annotated routes pay only one `Reflector.getAllAndOverride`
// call per request — effectively free.
const guards = [
  // TieredThrottlerGuard runs FIRST (before auth resolution) so
  // brute-force / DoS protection rejects abusive traffic before the heavier
  // authentication + tenant/CLS resolution work executes. Only the `default`
  // tier gates every route; strict/heavy/relaxed are opt-in per route.
  {
    provide: APP_GUARD,
    useClass: TieredThrottlerGuard,
  },
  {
    provide: APP_GUARD,
    useClass: ClsGuard,
  },
  {
    provide: APP_GUARD,
    useClass: UnifiedAuthGuard,
  },
  // Tenant restore lock. MUST run AFTER UnifiedAuthGuard (it reads the
  // resolved CLS tenant) and before anything that could write: while a
  // TenantCheckpointRestore holds the tenant, every request in that tenant's
  // context is 423 TENANT_RESTORE_IN_PROGRESS except handlers marked
  // @TenantLockExempt(). Fails closed (503) when the lock state is unreadable.
  {
    provide: APP_GUARD,
    useClass: TenantLockGuard,
  },
  // Consent & ABAC. MUST run AFTER UnifiedAuthGuard (needs the
  // resolved CLS tenant/user) and BEFORE RequiresIfMatchGuard (a consent
  // denial must never let a request reach the OCC check). Enforcement is ON
  // BY DEFAULT and unconditional — see PatientConsentGuard's own doc
  // comment for why there is deliberately no kill-switch here. A no-op on
  // every route without `@RequiresConsent(...)`; the boot-time
  // `consent-route-coverage-audit` (main.ts), not this guard, is what
  // refuses to start over a route that should carry the decorator but
  // doesn't.
  {
    provide: APP_GUARD,
    useClass: PatientConsentGuard,
  },
  // Runs AFTER UnifiedAuthGuard so the CLS tenantId is populated.
  // Closes the @Sse() cross-tenant leak: the global
  // TenantOwnedResourceInterceptor throws 404 too late for SSE (the stream has
  // already opened), so this guard re-runs the ownership assertion BEFORE the
  // handler executes. No-op on every non-SSE route.
  {
    provide: APP_GUARD,
    useClass: TenantOwnedResourceSseGuard,
  },
  // Binds a browser `Origin` to the tenant that registered it.
  // MUST stay AFTER UnifiedAuthGuard, for the same reason as the guard above:
  // it reads the CLS tenantId. Placed EARLIER in this array it does not throw
  // and does not fail any test — the CLS tenant is simply always empty, its
  // "no resolved tenant → pass through" rule fires on every request, and the
  // guard silently degrades to a no-op while looking installed. Ordering here
  // is the enforcement; do not reorder without re-reading that rule.
  //
  // CORS decides WHICH ORIGINS may talk to the gateway at all; this decides
  // WHOSE DATA a given origin may touch. CORS alone is advisory browser
  // behavior and provides no isolation — this guard is the control.
  {
    provide: APP_GUARD,
    useClass: OriginTenantBindingGuard,
  },
  {
    provide: APP_GUARD,
    useClass: RequiresIfMatchGuard,
  },
];

// Global exception filters — the terminal stage of the error pipeline. Each
// exception lands on exactly ONE of them, and that filter writes both the
// response body (the unified `{statusCode, code, message, correlationId}`
// envelope) and the request's single failure line (`filters/failure-log.ts`).
//
// ORDER IS LOAD-BEARING: with several `APP_FILTER` providers Nest consults the
// LAST-registered matching filter first, so `GLOBAL_EXCEPTION_FILTERS` runs from
// the widest net to the narrowest:
//   1. `AllExceptionsFilter` (`@Catch()`) — anything nothing else claims: a
//      TypeError in a handler, a non-HTTP error from a guard. Generic 500
//      `INTERNAL.UNEXPECTED`; the detail goes to the log, never the body.
//   2. `HttpExceptionEnvelopeFilter` (`@Catch(HttpException)`) — every
//      HttpException, including the guards' 401/403/429 (guards run BEFORE
//      interceptors, so `ExceptionInterceptor` never sees those) and every
//      error `ExceptionInterceptor` mapped to an HttpException.
//   3. `DataNotFoundExceptionFilter` — the generic 404 that withholds the model
//      name and row id.
//   4. `ConsentExceptionFilter` — `PatientConsentGuard`'s verdicts (403/503),
//      thrown from a guard and therefore also invisible to the interceptor.
const filters = GLOBAL_EXCEPTION_FILTERS.map((useClass) => ({ provide: APP_FILTER, useClass }));

// Define all queue names to be used in the application
const queueNames = Object.values(JobQueue);

/**
 * JwtAuthGuardModule — registers JWT_AUTH_GUARD globally so that
 * UnifiedAuthGuard (in AuthorizationModule) can resolve it across
 * every feature module that uses @Authorize().
 *
 * Must be listed BEFORE AuthorizationModule in the imports array
 * so the guard token is available when UnifiedAuthGuard is created.
 */
@Global()
@Module({
  imports: [AuthServiceModule],
  providers: [{ provide: JWT_AUTH_GUARD, useClass: JwtAuthGuard }],
  exports: [JWT_AUTH_GUARD, AuthServiceModule],
})
class JwtAuthGuardModule {}

/**
 * ServiceAccountAuthenticatorModule — registers SERVICE_ACCOUNT_AUTHENTICATOR
 * globally so `UnifiedAuthGuard`'s third branch can resolve it.
 *
 * Same shape and same reason as `JwtAuthGuardModule` directly above: the guard
 * is constructed once as an `APP_GUARD` and must be able to resolve the
 * authenticator from every feature module. The guard's injection is
 * `@Optional()`, so WITHOUT this module a presented machine token would simply
 * fall through to the ordinary 401 rather than being honoured — fail closed,
 * never fail open.
 */
@Global()
@Module({
  imports: [ServiceAccountServiceModule],
  providers: [{ provide: SERVICE_ACCOUNT_AUTHENTICATOR, useExisting: ServiceAccountService }],
  exports: [SERVICE_ACCOUNT_AUTHENTICATOR, ServiceAccountServiceModule],
})
class ServiceAccountAuthenticatorModule {}

const common = [
  LoggingServiceModule, // Add the logger service
  GracefulShutdownModule, // Graceful shutdown coordination
  ConfigModule.forRoot(),
  // The request id: ONE value per request, `cls.getId()`, taken from a safe
  // inbound `x-request-id` or minted as a uuidv7; the middleware's `setup`
  // aliases it onto `request.requestId`, the CLS `correlationId` key and the
  // `X-Request-Id` response header before any guard runs. See `request-id.ts`.
  ClsModule.forRoot(CLS_MODULE_OPTIONS),
  // Registers the global ThrottlerModule (named throttlers + Redis/
  // in-memory storage) and exports TieredThrottlerGuard so the APP_GUARD wired
  // in `guards[]` below can be constructed via DI. Placed early so the guard's
  // dependencies resolve before the feature modules load.
  ThrottleConfigModule,
  // The origin→owner-tenant index. Root-level because
  // `OriginTenantBindingGuard` is an APP_GUARD and resolves from this module's
  // injector; `PlatformKnobsModule` imports it separately for the CORS resolver.
  OriginRegistryServiceModule,
  // Consent & ABAC. Root-level for the same reason as
  // OriginRegistryServiceModule above: `PatientConsentGuard` (APP_GUARD)
  // resolves `ConsultationRepository` from this module's injector to load a
  // consultation's `patientId` when a route only carries `:id`.
  CoreDatabaseModule,
  // Exports IConsultationConsentService — the `assertConsent` choke point
  // `PatientConsentGuard` (APP_GUARD above) resolves from this module's
  // injector.
  ConsentServiceModule,
  // DB-backed rate-limit settings. Exports IRateLimitSettingsService
  // so the TieredThrottlerGuard (APP_GUARD above) resolves live limits from the
  // GlobalSetting cache, and IRateLimitAdminService for the admin endpoint.
  RateLimitServiceModule,
  // Exports IEntitlementsService so the TieredThrottlerGuard
  // (APP_GUARD above) can resolve per-tenant plan rate-limit tiers on the hot
  // path. Placed alongside RateLimitServiceModule (its sibling guard dep).
  EntitlementsServiceModule,
  // the machine-credential tenant lanes. `TieredThrottlerGuard`
  // is constructed in THIS module's injector, so a module imported only by a
  // feature module is invisible to it: the `@Optional()` injections would
  // resolve to `undefined` and both lanes would be a silent no-op that still
  // compiles and still passes every test. Registered root-level for the same
  // reason OriginRegistryServiceModule and ConsentServiceModule are.
  ApiKeyServiceModule,
  ServiceAccountServiceModule,
  ScheduleModule.forRoot(),
  EventEmitterModule.forRoot(),
  SysEventServiceModule,
  CommonServiceModule,
  // @Global() provider-agnostic blob storage. Registered once
  // here (after CommonServiceModule provides AppSettings) so there is exactly
  // ONE BlobStorageProviderFactory app-wide; required for tenant provider-cache
  // coherence between the read path and TenantStorageConfigService.invalidate().
  BlobStorageModule.forRoot(),
  RedisServiceModule.register(queueNames),
  ObservabilityModule,
  AuditLogServiceModule, // Event-driven audit logging (replaces Kafka audit topics)
  AuditRetentionServiceModule, // scheduled AuditLog retention purge (bounds growth)
  TenantStoragePurgeServiceModule, // TASK-1025 G2 — purge deleted tenants' buckets after the retention window
  RecordingRetentionServiceModule, // TASK-1153 — the daily sweep of session audio past its retention window
  AgentTrajectoryRetentionServiceModule, // scheduled AgentTrajectoryStep hard-retention prune (opt-in)
  //  — scheduled session-timeout sweep:
  // auto-closes idle (or past the daily close time) consultations through the lifecycle
  // `close` command. On by default (no `enabled` gate — see the service's own doc comment).
  ConsultationTimeoutSweepServiceModule,
  // The consultation lifecycle commands + the event publisher behind the lifecycle SSE.
  ConsultationLifecycleModule,
  // Attachment intents, processors, the batch-transcript sink and the scheduled intent reaper.
  ConsultationAttachmentServiceModule,
  // Fact ledger + encounter recap extraction (EncounterStopped / FullTranscriptRebuilt listener).
  FactLedgerServiceModule,
  // Scheduled daily consultation-feedback rollup.
  FeedbackRollupServiceModule,
  // Consultation activity feed, item version history and encounter recap (business + admin).
  ConsultationHistoryModule,
  // TASK-992 — scheduled stranded-STT-batch-job reaper: fails a PROCESSING
  // transcription job whose worker died and whose Dramatiq message was never
  // redelivered, so it can never be reclaimed. On by default (no `enabled`
  // gate — see the service's own doc comment for why).
  SttJobReaperServiceModule,
  // (owner ruling, 2026-08-20) — scheduled hard-delete of
  // DnaWritingStyleReport/…Version rows already soft-deleted by
  // resetMyDnaProfile/deleteReport, past their retention window. Opt-in
  // (defaults OFF — see the service's own doc comment for why).
  DnaProfileRetentionServiceModule,
  // AI usage metering: exports IUsageLedgerService for the emitter lanes and
  // hosts the outbox drainer (BullMQ tick -> rate -> append -> roll up). Its
  // queue registers its own name rather than a `JobQueue` member, so it is not
  // covered by `RedisServiceModule.register(queueNames)` above; the global
  // BullMQ root config supplies the connection either way. Placed here, beside
  // the other background workers, so the drainer starts with them.
  UsageLedgerServiceModule,
  // TASK-959 §5.2 — the nightly per-(tenant, storage class) GB-day snapshot.
  // Beside the ledger it emits into, and beside the other background workers.
  // Unlike the metering reconcile it ships ENABLED: it is the only writer of a
  // measure that cannot be recomputed for a past day, so a night it does not
  // run is a day that is permanently unbilled.
  StorageSnapshotServiceModule,
  JwtAuthGuardModule, // JWT guard — before AuthorizationModule
  // Machine-identity authenticator — same ordering requirement as the line
  // above: UnifiedAuthGuard resolves the token when it is constructed.
  ServiceAccountAuthenticatorModule,
  AuthorizationModule, // Policy-based authorization (RBAC)
  // Vault prisma factory. Self-guards via SECRETS_PROVIDER=vault +
  // PG_DYNAMIC_CREDS=true, so it's safe to import unconditionally; when
  // off it provides a `null`-returning factory that CoreDatabaseService's
  // @Optional inject treats as absent.
  VaultPrismaFactoryModule,
  // Vault rotation worker. Self-guards via SECRETS_PROVIDER=vault +
  // VAULT_AUDIT_LOG_PATH + Redis leader-lock, so it's safe to import
  // unconditionally.
  VaultRotationWorkerModule,
  // Wires ClsService → tenantScopeFilter Prisma
  // extension at app bootstrap. Until this module is loaded, the
  // extension treats every query as super-admin pass-through (the
  // safe default for CLI / seed scripts that run without CLS).
  TenantContextProviderModule,
  // Registers the global TenantOwnedResourceInterceptor as
  // APP_INTERCEPTOR. Runs AFTER the existing auth chain so the CLS
  // tenantId is already populated. The interceptor is a no-op for any
  // handler not annotated with `@TenantOwnedResource(...)`.
  TenantOwnedResourceModule,
  // TASK-1102 — the one document-template resolver (@Global: every consumer injects it @Optional()).
  DocumentTemplateResolutionModule,
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const featureModules: any[] = [
  RateLimitAdminModule,
  AiServiceAdminModule,
  AiInferenceModule,
  // /admin/inference-engines/lm-studio — platform control over the shared GPU
  // serving engine: runtime + per-device VRAM read, and the super-admin
  // load/unload surface. Separate from the READ-ONLY /admin/ai-services plane
  // on purpose (owner decision D-1): a write here can evict the text,
  // guardrail and STT workloads from time-sliced cards that give no memory
  // isolation.
  InferenceEnginesModule,
  // /admin/model-residency — the one control plane for which models are resident
  // on stt, nlp and LM Studio (load / unload / pin / policies, shadow-mode
  // recommendations). Platform-admin only; shares InferenceEnginesModule's
  // LM Studio client so both surfaces hold one load lock per engine.
  ModelResidencyModule,
  GuardrailPolicyModule,
  // /admin/nlp-task-instructions (tenant-writable nlp.topic/nlp.intent
  // instruction content — separate subject from AiRoutingPolicy). The
  // /admin/ai-task-defaults surface this module used to carry was retired by TASK-881.
  NlpTaskInstructionsModule,
  // The config-plane core surface: /admin/providers (provider endpoints +
  // BYO credentials + connection ceilings + test-connection). TASK-862 removed
  // `/admin/ai-runtime-profiles` (ceilings moved onto the connection row,
  // hyper-parameters onto the Agent) and the `/admin/ai-providers` alias.
  AiProviderConnectionModule,
  // TASK-1166 (D-2) — platform suspend / restore / history of a tenant's own endpoint.
  AiProviderGovernanceModule,
  // /admin/routing-policies — the ordered N-way candidate chain
  // over those two: which providers serve a task, in what order, and what may
  // happen on failure. Super-admin-authored, enforced imperatively.
  AiRoutingPolicyModule,
  ApiKeyModule,
  // /admin/service-accounts + POST /auth/service-token — the third
  // credential class: platform-issued machine identity for administration.
  ServiceAccountModule,
  AuthModule,
  AuditLogModule,
  ConsultationModule,
  // TASK-1047 L12 — `internal/governed-prompts/verify` (the harness's governed-system-prompt check).
  GovernedPromptModule,
  // /admin/consent-grants — admin CRUD over ConsentGrant.
  ConsentModule,
  // Curated release notes: reader surface + super-admin authoring.
  ChangelogModule,
  DepartmentModule,
  // Super-admin CRUD over the browser-origin allow-list.
  TenantAllowedOriginModule,
  // Tenant-declared consultation context schemas: admin CRUD +
  // publish/pin at /admin/consultation-context-schemas, and the client
  // discovery bundle at /tenants/me/context-schema.
  ConsultationContextSchemaModule,
  // the clinical-document SHAPE catalog: which sections a generated
  // document has, and the strict schema compiled from that shape.
  DocumentTemplateModule,
  DocumentTemplateAssignmentModule,
  // Admin/agent-promotions: promote an immutable WorkflowDefinition version
  // from one tenant to another ( moved the promotable off
  // DepartmentAgent). Its own module because AgentPromotion is its own
  // immutable resource, not another verb on a workflow definition.
  AgentPromotionModule,
  DnaWritingStyleModule,
  // The Prompt Inspector (`admin/consultations/:id/prompt-preview`) + composed-prompt records (`admin/composed-prompts`).
  PromptInspectorModule,
  // /admin/entitlements/* (super-admin matrix/override/kill-switch/downgrade)
  // + /tenants/me/entitlements (tenant self-snapshot). All entitlements endpoints live here.
  EntitlementsApiModule,
  // TASK-1188 C-4 — /admin/tenants/:tenantId/spend-caps (platform-governed provider spend caps)
  // + /tenants/me/spend-caps (the tenant's own read).
  ProviderSpendCapApiModule,
  // /admin/billing/rate-card + /admin/billing/invoices + /tenants/me/{invoices,spend} —
  // SELL rate card (supersede-only) and the invoice engine.
  BillingApiModule,
  // /admin/usage/* + /tenants/me/usage-{summary,burndown} — usage-analytics reads over the ledger
  // rollups.
  AdminUsageApiModule,
  // /admin/inference-attempts — the per-attempt inference record (not a cost source).
  AiInferenceAttemptApiModule,
  AiInferenceActivityApiModule,
  // Applies the pre-bootstrap platform knob (`logLevel`, from the settings
  // cascade) and installs the CORS origin registry resolver
  // . No controllers; a binder only.
  PlatformKnobsModule,
  // /admin/settings/catalog. MUST precede GlobalSettingModule
  // so the static `catalog` route registers before `admin/settings/:id`.
  SecurityPolicyModule,
  SettingsCatalogModule,
  // /admin/settings (global-settings CRUD; wires the existing service).
  GlobalSettingModule,
  // Institutional-RAG knowledge (BullMQ ingestion worker +
  // admin/knowledge/documents REST surface —).
  KnowledgeModule,
  HealthModule,
  InternalModule,
  ServiceReleaseModule,
  // TASK-1188 G1 — POST /internal/alerts/alertmanager (Alertmanager → platform-admin inbox).
  PlatformAlertModule,
  MonitoringModule,
  // /admin/notifications (read/update/delete; no admin POST).
  NotificationModule,
  // /admin/platform/{metrics,sockets,consumption} (super-admin).
  PlatformMetricsModule,
  PromptManagementModule,
  // /admin/harness/* (policy, observe, workflow ops).
  HarnessAdminModule,
  // /admin/agent-trajectory/* (ordered session trajectory read plane).
  AgentTrajectoryModule,
  // Phase 3A item 6 — /admin/agentic/* (read-only effective instruction inventory).
  AgenticAdminModule,
  // /admin/mcp-servers/* (MCP external-tools registry; super-admin CRUD + registry read).
  McpAdminModule,
  // /admin/tenant-idp-config (tenant-scoped external OIDC identity provider).
  TenantIdpConfigModule,
  QueueAdminModule,
  // Always-on availability probe for the dev-only Prisma Studio
  // shell (the shell module below stays conditionally registered).
  PrismaStudioStatusModule,
  RbacModule,
  // /admin/resource-subscriptions (CRUD + toggle).
  ResourceSubscriptionModule,
  StorageModule,
  // TASK-1038 (F1) — `POST /media`: the tenant media upload a run's attachments / audio blobs reference.
  MediaModule,
  StorageAccessKeyModule,
  StreamingModule,
  SpeechModule,
  // TASK-1071 — /telemetry/v1/{traces,logs}: SDK OTLP/HTTP JSON ingest, relayed to the collector.
  TelemetryModule,
  AiModelModule,
  TenantModule,
  TenantBucketModule,
  TenantCheckpointModule,
  TenantLockModule,
  GuardrailAvailabilityModule,
  TenantStorageConfigModule,
  TenantFrontendConfigModule,
  UserModule,
  VoiceProfileModule,
  // /admin/webhooks (CRUD + delivery-log reads).
  WebhookModule,
  // TASK-863 — /admin/agents + /admin/agent-assignments: the first-class Agent authoring
  // lifecycle and the department -> tenant -> SYSTEM assignment cascade.
  AgentAdminModule,
  // TASK-863 — /agents/**: the Agent business plane (list / describe / invoke / speech /
  // transcriptions), API key or JWT.
  AgentModule,
  // /admin/workflow-definitions — WorkflowDefinition CRUD + compile/validate/publish.
  WorkflowDefinitionModule,
  WorkflowInvariantRuleModule,
  // /admin/workflow-assignments — WHICH definition governs a
  // tenant/department for a palette (department -> tenant -> platform default).
  WorkflowAssignmentModule,
  // /admin/workflow-nodes — read-only WORKFLOW_NODE_REGISTRY projection.
  WorkflowNodeModule,
  // /admin/workflow-runs — tenant-scoped runs/observability read plane.
  WorkflowRunModule,
  // /admin/workflow-definitions/:definitionId/sandbox-runs — the Workbench's
  // run surface: start/status/stream/cancel a sandbox run of ANY (DRAFT or published) version.
  WorkflowSandboxRunModule,
  // /admin/workflow-test-fixtures — per-tenant saved synthetic
  // Workbench test inputs.
  WorkflowTestFixtureModule,
  // /workflows/:slug/… — the public exposure plane: invoke / status / stream /
  // cancel / list over a tenant's PUBLISHED workflow versions. Gated OFF by default
  // (WORKFLOW_EXPOSURE_ENABLED, R-1) until API-key-scope precondition is recorded
  // satisfied and the kill-switch is explicitly flipped.
  WorkflowsModule,
  // TASK-1102 — users/me/document-template-assignments + tenants/me/document-templates; also
  // provides (globally) the sticky template choice the consultation routes use.
  DocumentTemplatePreferenceModule,
];

// Embedded Prisma Studio is
// production-capable but fail-closed — the module registers only when the
// operator explicitly sets ENABLE_PRISMA_STUDIO=true, and every route is
// additionally guarded by the dedicated `manage:PrismaStudio` permission.
if (shouldEnablePrismaStudio({ NODE_ENV: process.env.NODE_ENV, ENABLE_PRISMA_STUDIO: process.env.ENABLE_PRISMA_STUDIO })) {
  featureModules.push(PrismaStudioModule);
}

@Module({
  imports: [...common, ...featureModules],
  providers: [...interceptors, ...guards, ...filters],
})
export class AppModule {}
