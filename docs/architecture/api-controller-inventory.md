# apps/api controller inventory

Every HTTP controller class and WebSocket gateway in the NestJS gateway (`apps/api`), with its route count and credential surface.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [api-controller-groupings.md](./api-controller-groupings.md) · [api-request-pipeline.md](./api-request-pipeline.md) · [overview.md](./overview.md)

Contents: [Source of truth](#source-of-truth) · [How to read auth](#how-to-read-auth) · [Headline stats](#headline-stats) · [WebSocket gateways](#websocket-gateways) · [SSE routes](#sse-routes) · [Controllers](#controllers)

## Source of truth

The per-route authorization surface (path, verb, API-key scopes, service-account scopes, CASL permissions, `@Public`, `@RequiresIfMatch`) is the committed manifest [`apps/api/route-manifest.json`](../../apps/api/route-manifest.json), emitted by [`emit-route-manifest.ts`](../../apps/api/src/scripts/emit-route-manifest.ts) with the same `Reflector` walk the boot audits use. Regenerate it with `pnpm api:route-manifest`; `pnpm api:openapi:check` cross-checks it against `apps/api/openapi.json`. The tables below roll that manifest up per controller; read the manifest when you need one route.

The global prefix is `api/v1` (`API_GLOBAL_PREFIX` in [`global-prefix.config.ts`](../../apps/api/src/global-prefix.config.ts)); only `/metrics` is excluded. WebSocket paths are not under `api/v1`.

## How to read auth

Routes are authenticated by default: the global `UnifiedAuthGuard` ([`unified-auth.guard.ts`](../../packages/applications/src/authorization/unified-auth.guard.ts)) denies anything that is not `@Public()`. Nest metadata is method over class (`Reflector.getAllAndOverride([handler, class])`): a method decorator replaces the class value for the same key.

| Signal | Meaning |
|---|---|
| `@Public()` | `UnifiedAuthGuard` returns immediately. Internal controllers pair it with a token guard (`InternalServiceTokenGuard`, `HarnessServiceTokenGuard`, `ServiceReleaseTokenGuard`, `ServiceAccountTokenGuard`, `AlertmanagerWebhookTokenGuard`). |
| `@Authorize` / `@CanXxx` | JWT (or stream ticket) required; CASL is checked when the permission list is non-empty. An empty `@Authorize()` means any authenticated user. |
| `@RequiredScopes('…')` | API keys may call the route if they hold a matching scope and the key's bound user passes the same CASL check. |
| `@ForbidApiKey()` | API keys never reach the route. Every `/admin/*` controller carries it (policy A2). |
| `@RequiredSvcScopes('…')` / `@ForbidServiceAccount()` | The service-account credential class (`svc:*` scopes). |
| `// AUTH-NOTE:` | The decorator understates the real gate (super-admin-only action, owner-scoped write, SYSTEM vs tenant row). Read the service before widening the route. |

Decorators are defined in [`decorators.ts`](../../packages/applications/src/authorization/decorators.ts) and re-exported by [`apps/api/src/decorators/index.ts`](../../apps/api/src/decorators/index.ts).

**API key vs JWT.** If an API-key header is present (`apikey` / `api-key` / `x-api-key`), JWT is not tried; a bad key is 401.

**The STT worker carve-out.** `/internal/*` is `@Public()` plus a service-token guard, except [`SttInternalController`](../../apps/api/src/modules/internal/stt-internal.controller.ts), which stays on the API-key path with the reserved scope `internal:stt:worker` (`X-Internal-Service-Key`). This is the settled design, policed at boot by `RESERVED_INTERNAL_SCOPE_CONTROLLERS` in [`api-key-scope-audit.ts`](../../apps/api/src/bootstrap/api-key-scope-audit.ts); the controller carries an `// API-KEY-NOTE`. Do not "fix" it.

**Human-only business-plane controllers.** Outside `/admin/*`, only `AuthController`, `VoiceProfileController` and `DnaWritingStyleController` carry `@ForbidApiKey()`. The list is `BUSINESS_PLANE_KEY_FORBIDDEN` in [`business-plane-apikey-exemptions-audit.ts`](../../apps/api/src/bootstrap/business-plane-apikey-exemptions-audit.ts); an unlisted controller fails the boot.

**SSE** is still HTTP: Bearer JWT, or `?ticket=` when the handler has `@StreamScope`. Tickets are minted at `POST /api/v1/auth/stream-ticket` (`AuthController.issueStreamTicket`).

**WebSockets.** Nest `APP_GUARD` does not run; each gateway redeems a single-use stream ticket itself.

## Headline stats

| Stat | Count |
|---|--:|
| HTTP controller classes | 173 (in 166 `*.controller.ts` files) |
| Routes in `route-manifest.json` | 937 (incl. the vendored `PrometheusController` `GET /metrics`) |
| Dev-only routes outside the manifest | 2 (`PrismaStudioController`, mounted only when `shouldEnablePrismaStudio` allows it) |
| `@Sse()` handlers | 15 (plus hand-rolled streams, see [SSE routes](#sse-routes)) |
| API-key-reachable routes | 212 |
| `@Public()` routes (incl. service-token internal routes) | 64 |
| Routes with `@RequiresIfMatch` | 81 |
| Controllers whose file carries an `AUTH-NOTE` | 63 |
| WebSocket gateways | 3 |

By plane (classified from route paths): ADMIN 107 controllers / 637 routes · BUSINESS 40 controllers / 227 routes · MACHINE 18 controllers / 59 routes · PUBLIC 8 controllers / 16 routes.

`BaseProxyController` ([`base-proxy.controller.ts`](../../apps/api/src/shared/base-proxy.controller.ts)) is an abstract helper with no routes and no subclass outside its test.

## WebSocket gateways

| Gateway | Path | Ticket scope |
|---|---|---|
| [`SttWsGateway`](../../apps/api/src/modules/streaming/stt-ws.gateway.ts) | `/ws/stt/stream` | `stt_session:<sessionId>` (session from `POST /audio/transcription-jobs/stream/session`) |
| [`TtsWsGateway`](../../apps/api/src/modules/speech/tts-ws.gateway.ts) | `/ws/tts/stream` | single-use stream ticket bound to the caller's tenant; every rejection closes `4401` |
| [`WorkflowWsGateway`](../../apps/api/src/modules/streaming/workflow-ws.gateway.ts) | `/ws/workflows?slug=&runId=&ticket=` | `workflow_run:<runId>`; same frames as the run SSE route |

## SSE routes

`@Sse()` handlers (all `GET`, under `/api/v1`):

| Controller | Path | `@StreamScope` namespace |
|---|---|---|
| `ConsultationController` | `/consultations/{id}/{live-summary,live-assist,harness-progress,harness-assurance,trajectory,loop}/stream` | `consultation_<stream>` per stream |
| `ConsultationLifecycleEventsController` | `/consultations/{id}/events` | `consultation_lifecycle` |
| `ConsultationJobController` | `/consultations/jobs/{jobId}/stream` | `consultation_job` |
| `AdminConsultationLiveController` | `/admin/consultations/live/events`, `/admin/consultations/{id}/transcript/live` | live and live-transcript namespaces |
| `TranscriptionJobController` | `/audio/transcription-jobs/{id}/stream` | `transcription_job` |
| `DnaWritingStyleController`, `DnaWritingStyleAdminController` | `/dna-writing-styles/jobs/{jobId}/stream`, `/admin/dna-writing-styles/jobs/{jobId}/stream` | `dna_job` |
| `NotificationInboxController` | `/notifications/stream`, `/notifications/stream/{userId}` | none / `user_notifications` |

Hand-rolled streams (plain `@Get`, written as SSE): `TextProxyController.streamTaskEvents` (`/text-generations/tasks/{taskId}/stream`), `WorkflowsController.streamRunStatus` (`/workflows/{slug}/runs/{runId}/stream`), and the admin `WorkflowRunTraceController.streamTrace` and `WorkflowSandboxRunController.stream`. SSE ownership is re-checked by `TenantOwnedResourceSseGuard` (see [api-request-pipeline.md](./api-request-pipeline.md#32-guards)).

## Controllers

One row per controller, sorted by prefix. API key: `forbidden`, `public`, or the scopes that reach it. JWT permission: the CASL `action:Subject` most routes require. Notes: SSE handler count, `If-Match` route count, `AUTH-NOTE` present.

| Controller | Prefix (after `/api/v1`) | Routes | Plane | API key | Service account | JWT permission | Notes |
|---|---|--:|---|---|---|---|---|
| [`AgentAssignmentAdminController`](../../apps/api/src/modules/agent-admin/agent-assignment-admin.controller.ts) | `/admin/agent-assignments` | 5 | ADMIN | forbidden | `svc:admin:agent:manage` | manage:Agent | 2 If-Match |
| [`AgentPromotionController`](../../apps/api/src/modules/agent-promotion/agent-promotion.controller.ts) | `/admin/agent-promotions` | 3 | ADMIN | forbidden | `svc:admin:agent-promotion:manage` | manage:WorkflowDefinition | AUTH-NOTE |
| [`AgentTrajectoryController`](../../apps/api/src/modules/agent-trajectory/agent-trajectory.controller.ts) | `/admin/agent-trajectory` | 3 | ADMIN | forbidden | `svc:admin:agent-trajectory:read` | read:AgentTrajectory |  |
| [`AgenticAdminController`](../../apps/api/src/modules/agentic-admin/agentic-admin.controller.ts) | `/admin/agentic` | 1 | ADMIN | forbidden | `svc:admin:agentic:manage` | manage:HarnessPolicy |  |
| [`AgentAdminController`](../../apps/api/src/modules/agent-admin/agent-admin.controller.ts) | `/admin/agents` | 22 | ADMIN | forbidden | `svc:admin:agent:manage` | manage:Agent | 1 If-Match, AUTH-NOTE |
| [`AgentRunHistoryController`](../../apps/api/src/modules/agent-admin/agent-run-history.controller.ts) | `/admin/agents` | 2 | ADMIN | forbidden | `svc:admin:agent:manage` | manage:Agent |  |
| [`AgentPromoteToSystemController`](../../apps/api/src/modules/agent-promotion/agent-promote-to-system.controller.ts) | `/admin/agents` | 1 | ADMIN | forbidden | `svc:admin:agent:manage` | manage:Agent | AUTH-NOTE |
| [`AiModelAdminController`](../../apps/api/src/modules/ai-model/ai-model-admin.controller.ts) | `/admin/ai-models` | 19 | ADMIN | forbidden | `svc:admin:ai-model:manage` | manage:all | 3 If-Match, AUTH-NOTE |
| [`AiModelJobsController`](../../apps/api/src/modules/ai-model/ai-model-jobs.controller.ts) | `/admin/ai-models` | 2 | ADMIN | forbidden | `svc:admin:ai-model:manage` | manage:all | AUTH-NOTE |
| [`AiModelCatalogueController`](../../apps/api/src/modules/ai-model/ai-model-catalogue.controller.ts) | `/admin/ai-models` | 5 | ADMIN | forbidden | `svc:admin:ai-model:manage`, `svc:admin:ai-model:read` | read:AiModel (most routes; per-handler overrides) | AUTH-NOTE |
| [`AiModelDiscoveryController`](../../apps/api/src/modules/ai-model/ai-model-discovery.controller.ts) | `/admin/ai-models` | 2 | ADMIN | forbidden | `svc:admin:ai-model:manage` | manage:all |  |
| [`AiModelRegistrationController`](../../apps/api/src/modules/ai-model/ai-model-registration.controller.ts) | `/admin/ai-models` | 3 | ADMIN | forbidden | `svc:admin:ai-model:manage` | manage:all | AUTH-NOTE |
| [`AiServiceAdminController`](../../apps/api/src/modules/ai-service-admin/ai-service-admin.controller.ts) | `/admin/ai-services` | 10 | ADMIN | forbidden | `svc:admin:ai-service:manage` | manage:all |  |
| [`TenantAllowedOriginController`](../../apps/api/src/modules/tenant-allowed-origin/tenant-allowed-origin.controller.ts) | `/admin/allowed-origins` | 6 | ADMIN | forbidden | `svc:admin:allowed-origin:manage` | manage:TenantAllowedOrigin | 1 If-Match, AUTH-NOTE |
| [`ApiKeyController`](../../apps/api/src/modules/api-key/api-key.controller.ts) | `/admin/api-keys` | 9 | ADMIN | forbidden | `svc:admin:apikey:read`, `svc:admin:apikey:write` | read:ApiKey (most routes; per-handler overrides) | AUTH-NOTE |
| [`AdminTranscriptionJobController`](../../apps/api/src/modules/streaming/admin-transcription-job.controller.ts) | `/admin/audio/transcription-jobs` | 4 | ADMIN | forbidden | `svc:admin:transcription-job:read` | read:TranscriptionJob |  |
| [`AuditLogController`](../../apps/api/src/modules/audit-log/audit-log.controller.ts) | `/admin/audit-logs` | 6 | ADMIN | forbidden | `svc:admin:audit:read` | read:AuditLog |  |
| [`BillingAdminController`](../../apps/api/src/modules/billing/billing-admin.controller.ts) | `/admin/billing/invoices` | 7 | ADMIN | forbidden | `svc:admin:billing:manage` | manage:BillingInvoice | 2 If-Match, AUTH-NOTE |
| [`RateCardAdminController`](../../apps/api/src/modules/billing/rate-card-admin.controller.ts) | `/admin/billing/rate-card` | 3 | ADMIN | forbidden | `svc:admin:billing:manage` | manage:AiPriceBook | 1 If-Match, AUTH-NOTE |
| [`ChangelogAdminController`](../../apps/api/src/modules/changelog/changelog-admin.controller.ts) | `/admin/changelog` | 4 | ADMIN | forbidden | `svc:admin:changelog:manage` | manage:ChangelogEntry | 2 If-Match, AUTH-NOTE |
| [`ComposedPromptAdminController`](../../apps/api/src/modules/prompt-inspector/composed-prompt-admin.controller.ts) | `/admin/composed-prompts` | 2 | ADMIN | forbidden | `svc:admin:consultation-admin:manage` | read:Consultation | AUTH-NOTE |
| [`ConsentGrantController`](../../apps/api/src/modules/consent/consent.controller.ts) | `/admin/consent-grants` | 3 | ADMIN | forbidden | forbidden | manage:ConsentGrant (most routes; per-handler overrides) | 1 If-Match, AUTH-NOTE |
| [`ConsultationContextSchemaAdminController`](../../apps/api/src/modules/consultation-context-schema/consultation-context-schema.controller.ts) | `/admin/consultation-context-schemas` | 9 | ADMIN | forbidden | `svc:admin:consultation-context-schema:manage` | manage:ConsultationContextSchema | 1 If-Match |
| [`AdminConsultationController`](../../apps/api/src/modules/consultation/admin-consultation.controller.ts) | `/admin/consultations` | 3 | ADMIN | forbidden | `svc:admin:consultation-admin:manage` | manage:Consultation |  |
| [`PromptPreviewController`](../../apps/api/src/modules/prompt-inspector/prompt-preview.controller.ts) | `/admin/consultations` | 1 | ADMIN | forbidden | `svc:admin:consultation-admin:manage` | read:Consultation | AUTH-NOTE |
| [`AdminConsultationHistoryController`](../../apps/api/src/modules/consultation-history/admin-consultation-history.controller.ts) | `/admin/consultations` | 12 | ADMIN | forbidden | `svc:admin:consultation-admin:manage` | read:Consultation | AUTH-NOTE |
| [`AdminGuardrailEvaluationController`](../../apps/api/src/modules/guardrail-notice/admin-guardrail-evaluation.controller.ts) | `/admin/consultations` | 3 | ADMIN | forbidden | `svc:admin:consultation-admin:manage` | read:Consultation | AUTH-NOTE |
| [`ConsultationTelemetryController`](../../apps/api/src/modules/consultation/consultation-telemetry.controller.ts) | `/admin/consultations` | 1 | ADMIN | forbidden | `svc:admin:consultation-admin:manage` | manage:Consultation |  |
| [`AdminConsultationLiveController`](../../apps/api/src/modules/consultation/admin-consultation-live.controller.ts) | `/admin/consultations` | 3 | ADMIN | forbidden | forbidden | read:Consultation | 2 SSE, AUTH-NOTE |
| [`DepartmentController`](../../apps/api/src/modules/department/department.controller.ts) | `/admin/departments` | 11 | ADMIN | forbidden | `svc:admin:department:manage` | manage:Department (most routes; per-handler overrides) | 3 If-Match, AUTH-NOTE |
| [`DnaWritingStyleAdminController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-admin.controller.ts) | `/admin/dna-writing-styles` | 9 | ADMIN | forbidden | `svc:admin:dna-writing-style:manage` | manage:DnaWritingStyleReport | 1 SSE, 1 If-Match |
| [`DnaWritingStyleMemoryAdminController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-memory-admin.controller.ts) | `/admin/dna-writing-styles` | 6 | ADMIN | forbidden | `svc:admin:dna-writing-style:manage` | read:DnaWritingStyleReport (most routes; per-handler overrides) |  |
| [`DnaHouseStyleController`](../../apps/api/src/modules/dna-writing-style/house-style.controller.ts) | `/admin/dna-writing-styles/house-styles` | 6 | ADMIN | forbidden | `svc:admin:dna-writing-style:manage` | manage:DnaHouseStyle | 3 If-Match, AUTH-NOTE |
| [`AdminDocumentTemplateAssignmentController`](../../apps/api/src/modules/document-template-assignment/admin-document-template-assignment.controller.ts) | `/admin/document-template-assignments` | 6 | ADMIN | forbidden | `svc:admin:document-template:manage` | manage:DocumentTemplateAssignment | 2 If-Match |
| [`DocumentTemplateAdminController`](../../apps/api/src/modules/document-template/document-template.controller.ts) | `/admin/document-templates` | 10 | ADMIN | forbidden | `svc:admin:document-template:manage` | manage:DocumentTemplate | 1 If-Match |
| [`EntitlementsAdminController`](../../apps/api/src/modules/entitlements/entitlements-admin.controller.ts) | `/admin/entitlements` | 10 | ADMIN | forbidden | `svc:admin:entitlement:manage` | manage:all | 2 If-Match |
| [`AdminFeedbackRollupController`](../../apps/api/src/modules/consultation/admin-feedback-rollup.controller.ts) | `/admin/feedback` | 1 | ADMIN | forbidden | `svc:admin:consultation-admin:manage` | read:Consultation |  |
| [`GuardrailPolicyController`](../../apps/api/src/modules/guardrail-policy/guardrail-policy.controller.ts) | `/admin/guardrail` | 13 | ADMIN | forbidden | `svc:admin:guardrail:manage` | update:AiModel (most routes; per-handler overrides) | 2 If-Match, AUTH-NOTE |
| [`GuardrailRuleTestController`](../../apps/api/src/modules/guardrail-tenant-policy/guardrail-rule-test.controller.ts) | `/admin/guardrail` | 1 | ADMIN | forbidden | forbidden | read:TenantGuardrailPolicy | AUTH-NOTE |
| [`GuardrailAvailabilityController`](../../apps/api/src/modules/guardrail-availability/guardrail-availability.controller.ts) | `/admin/guardrail/availability` | 4 | ADMIN | forbidden | forbidden | read:Tenant (most routes; per-handler overrides) | 1 If-Match, AUTH-NOTE |
| [`GuardrailMetricsController`](../../apps/api/src/modules/guardrail-policy/guardrail-metrics.controller.ts) | `/admin/guardrail/metrics` | 5 | ADMIN | forbidden | `svc:admin:guardrail:manage` | read:AiModel | AUTH-NOTE |
| [`GuardrailModelSelectionController`](../../apps/api/src/modules/guardrail-policy/guardrail-model-selection.controller.ts) | `/admin/guardrail/model-selection` | 4 | ADMIN | forbidden | `svc:admin:guardrail:manage` | read:AiModel (most routes; per-handler overrides) | AUTH-NOTE |
| [`GuardrailTenantPolicyController`](../../apps/api/src/modules/guardrail-tenant-policy/guardrail-tenant-policy.controller.ts) | `/admin/guardrail/policy` | 2 | ADMIN | forbidden | forbidden | read:TenantGuardrailPolicy (most routes; per-handler overrides) | 1 If-Match, AUTH-NOTE |
| [`HarnessAdminController`](../../apps/api/src/modules/harness-admin/harness-admin.controller.ts) | `/admin/harness` | 29 | ADMIN | forbidden | `svc:admin:harness:manage` | manage:HarnessPolicy (most routes; per-handler overrides) | 2 If-Match |
| [`AdminHealthServicesController`](../../apps/api/src/modules/health/admin-health-services.controller.ts) | `/admin/health/services` | 2 | ADMIN | forbidden | forbidden | manage:all + read:TenantTelemetry |  |
| [`InferenceActivityController`](../../apps/api/src/modules/ai-inference-activity/ai-inference-activity.controller.ts) | `/admin/inference-activity` | 4 | ADMIN | forbidden | `svc:admin:agent-trajectory:read` | read:AgentTrajectory |  |
| [`AiInferenceAttemptController`](../../apps/api/src/modules/ai-inference-attempt/ai-inference-attempt.controller.ts) | `/admin/inference-attempts` | 1 | ADMIN | forbidden | `svc:admin:agent-trajectory:read` | read:AgentTrajectory |  |
| [`InferenceEngineRegistryController`](../../apps/api/src/modules/inference-engines/inference-engine-registry.controller.ts) | `/admin/inference-engines` | 5 | ADMIN | forbidden | `svc:admin:ai-model:manage` | read:AiModel | 1 If-Match, AUTH-NOTE |
| [`InferenceEnginesController`](../../apps/api/src/modules/inference-engines/inference-engines.controller.ts) | `/admin/inference-engines/lm-studio` | 2 | ADMIN | forbidden | `svc:admin:ai-model:manage` | manage:AiModel | AUTH-NOTE |
| [`InferenceRequestController`](../../apps/api/src/modules/ai-inference-activity/ai-inference-activity.controller.ts) | `/admin/inference-requests` | 2 | ADMIN | forbidden | `svc:admin:agent-trajectory:read` | read:AgentTrajectory |  |
| [`KnowledgeController`](../../apps/api/src/modules/knowledge/knowledge.controller.ts) | `/admin/knowledge/documents` | 5 | ADMIN | forbidden | `svc:admin:knowledge:manage` | manage:KnowledgeDocument (most routes; per-handler overrides) |  |
| [`McpAdminController`](../../apps/api/src/modules/mcp-admin/mcp-admin.controller.ts) | `/admin/mcp-servers` | 5 | ADMIN | forbidden | `svc:admin:mcp-server:manage` | manage:McpServer (most routes; per-handler overrides) | 2 If-Match, AUTH-NOTE |
| [`ModelResidencyController`](../../apps/api/src/modules/model-residency/model-residency.controller.ts) | `/admin/model-residency` | 14 | ADMIN | forbidden | `svc:admin:model-residency:manage` | manage:ModelResidencyPolicy | 1 If-Match, AUTH-NOTE |
| [`ModelResidencyOverviewController`](../../apps/api/src/modules/model-residency/model-residency-overview.controller.ts) | `/admin/model-residency` | 2 | ADMIN | forbidden | `svc:admin:model-residency:manage` | manage:ModelResidencyPolicy | AUTH-NOTE |
| [`ModelResidencyHistoryController`](../../apps/api/src/modules/model-residency/model-residency-history.controller.ts) | `/admin/model-residency` | 1 | ADMIN | forbidden | `svc:admin:model-residency:manage` | manage:ModelResidencyPolicy | AUTH-NOTE |
| [`VllmResidencyController`](../../apps/api/src/modules/model-residency/vllm-residency.controller.ts) | `/admin/model-residency/vllm` | 10 | ADMIN | forbidden | `svc:admin:model-residency:manage` | manage:ModelResidencyPolicy | AUTH-NOTE |
| [`MonitoringController`](../../apps/api/src/modules/monitoring/monitoring.controller.ts) | `/admin/monitoring` | 4 | ADMIN | forbidden | forbidden | manage:all + read:TenantTelemetry |  |
| [`NlpTaskInstructionsAdminController`](../../apps/api/src/modules/nlp-task-instructions/nlp-task-instructions-admin.controller.ts) | `/admin/nlp-task-instructions` | 2 | ADMIN | forbidden | `svc:admin:nlp-task-instructions:manage` | read:TenantNlpTaskInstructions (most routes; per-handler overrides) | 1 If-Match |
| [`NotificationController`](../../apps/api/src/modules/notification/notification.controller.ts) | `/admin/notifications` | 4 | ADMIN | forbidden | `svc:admin:notification:manage` | manage:Notification |  |
| [`PlatformMetricsController`](../../apps/api/src/modules/platform-metrics/platform-metrics.controller.ts) | `/admin/platform` | 3 | ADMIN | forbidden | `svc:admin:platform-metrics:read` | manage:PlatformMetrics |  |
| [`PromptManagementController`](../../apps/api/src/modules/prompt-management/prompt-management.controller.ts) | `/admin/prompt-templates` | 18 | ADMIN | forbidden | `svc:admin:prompt-template:manage` | manage:PromptTemplate (most routes; per-handler overrides) | 3 If-Match, AUTH-NOTE |
| [`ProviderConnectionController`](../../apps/api/src/modules/ai-provider-connection/ai-provider-connection.controller.ts) | `/admin/providers` | 9 | ADMIN | forbidden | `svc:admin:ai-provider:manage` | manage:GlobalSetting (most routes; per-handler overrides) | 1 If-Match, AUTH-NOTE |
| [`ProviderGovernanceController`](../../apps/api/src/modules/ai-provider-governance/ai-provider-governance.controller.ts) | `/admin/providers` | 3 | ADMIN | forbidden | `svc:admin:ai-provider:manage` | manage:GlobalSetting (most routes; per-handler overrides) | AUTH-NOTE |
| [`PrismaStudioController`](../../apps/api/src/modules/pstudio/pstudio.controller.ts) | `/admin/pstudio` | 2 | ADMIN | forbidden | — | manage:PrismaStudio | dev-only, not in manifest |
| [`PrismaStudioStatusController`](../../apps/api/src/modules/pstudio/pstudio-status.controller.ts) | `/admin/pstudio/status` | 1 | ADMIN | forbidden | `svc:admin:pstudio:manage` | manage:PrismaStudio |  |
| [`QueueAdminController`](../../apps/api/src/modules/queue-admin/queue-admin.controller.ts) | `/admin/queues` | 12 | ADMIN | forbidden | `svc:admin:queue:manage` | manage:all |  |
| [`RateLimitAdminController`](../../apps/api/src/modules/admin-rate-limit/rate-limit-admin.controller.ts) | `/admin/rate-limit` | 13 | ADMIN | forbidden | `svc:admin:rate-limit:manage` | manage:all | 1 If-Match |
| [`PoliciesController`](../../apps/api/src/modules/rbac/policies.controller.ts) | `/admin/rbac/policies` | 7 | ADMIN | forbidden | `svc:admin:rbac-policy:write` | manage:Policy (most routes; per-handler overrides) |  |
| [`RolesController`](../../apps/api/src/modules/rbac/roles.controller.ts) | `/admin/rbac/roles` | 10 | ADMIN | forbidden | `svc:admin:role:read`, `svc:admin:role:write` | read:Role + manage:Role (most routes; per-handler overrides) | AUTH-NOTE |
| [`ResourceSubscriptionController`](../../apps/api/src/modules/resource-subscription/resource-subscription.controller.ts) | `/admin/resource-subscriptions` | 6 | ADMIN | forbidden | `svc:admin:resource-subscription:manage` | manage:ResourceSubscription |  |
| [`AiRoutingPolicyAdminController`](../../apps/api/src/modules/ai-routing-policy/ai-routing-policy-admin.controller.ts) | `/admin/routing-policies` | 16 | ADMIN | forbidden | forbidden | manage:GlobalSetting (most routes; per-handler overrides) | 4 If-Match, AUTH-NOTE |
| [`SchedulerAdminController`](../../apps/api/src/modules/queue-admin/scheduler-admin.controller.ts) | `/admin/schedulers` | 5 | ADMIN | forbidden | `svc:admin:scheduler:manage` | manage:all |  |
| [`SecurityPolicyController`](../../apps/api/src/modules/security-policy/security-policy.controller.ts) | `/admin/security` | 2 | ADMIN | forbidden | `svc:admin:settings:manage` | read:GlobalSetting (most routes; per-handler overrides) | AUTH-NOTE |
| [`ServiceAccountController`](../../apps/api/src/modules/service-account/service-account.controller.ts) | `/admin/service-accounts` | 7 | ADMIN | forbidden | forbidden | manage:ServiceAccount (most routes; per-handler overrides) | 1 If-Match, AUTH-NOTE |
| [`ServiceReleaseAdminController`](../../apps/api/src/modules/service-release/service-release-admin.controller.ts) | `/admin/service-releases` | 3 | ADMIN | forbidden | `svc:admin:service-release:manage` | manage:all + read:TenantTelemetry |  |
| [`GlobalSettingController`](../../apps/api/src/modules/global-setting/global-setting.controller.ts) | `/admin/settings` | 8 | ADMIN | forbidden | `svc:admin:settings:manage` | read:GlobalSetting (most routes; per-handler overrides) | 2 If-Match |
| [`SettingsActionConfirmationsController`](../../apps/api/src/modules/settings-catalog/settings-action-confirmations.controller.ts) | `/admin/settings` | 3 | ADMIN | forbidden | `svc:admin:settings:manage` | read:GlobalSetting (most routes; per-handler overrides) | AUTH-NOTE |
| [`SettingsCatalogController`](../../apps/api/src/modules/settings-catalog/settings-catalog.controller.ts) | `/admin/settings` | 2 | ADMIN | forbidden | `svc:admin:settings:manage` | read:GlobalSetting |  |
| [`SettingsFeaturesController`](../../apps/api/src/modules/settings-catalog/settings-features.controller.ts) | `/admin/settings` | 3 | ADMIN | forbidden | `svc:admin:settings:manage` | read:GlobalSetting (most routes; per-handler overrides) | AUTH-NOTE |
| [`SettingsNoteParallelController`](../../apps/api/src/modules/settings-catalog/settings-note-parallel.controller.ts) | `/admin/settings` | 1 | ADMIN | forbidden | `svc:admin:settings:manage` | read:GlobalSetting | AUTH-NOTE |
| [`SettingsRegistryWriteController`](../../apps/api/src/modules/settings-catalog/settings-registry-write.controller.ts) | `/admin/settings` | 3 | ADMIN | forbidden | `svc:admin:settings:manage` | manage:GlobalSetting (most routes; per-handler overrides) |  |
| [`SettingsSummaryTriggerController`](../../apps/api/src/modules/settings-catalog/settings-summary-trigger.controller.ts) | `/admin/settings` | 3 | ADMIN | forbidden | `svc:admin:settings:manage` | manage:GlobalSetting + manage:Agent + manage:WorkflowDefinition (most routes; per-handler overrides) |  |
| [`TenantCheckpointPlatformController`](../../apps/api/src/modules/tenant-checkpoint/tenant-checkpoint-platform.controller.ts) | `/admin/tenant-checkpoints` | 7 | ADMIN | forbidden | forbidden | manage:Tenant |  |
| [`TenantFrontendConfigAdminController`](../../apps/api/src/modules/tenant-frontend-config/tenant-frontend-config-admin.controller.ts) | `/admin/tenant-frontend-config` | 2 | ADMIN | forbidden | `svc:admin:tenant-frontend-config:manage` | manage:Tenant + update:Tenant |  |
| [`TenantIdpConfigAdminController`](../../apps/api/src/modules/tenant-idp-config/tenant-idp-config-admin.controller.ts) | `/admin/tenant-idp-config` | 8 | ADMIN | forbidden | `svc:admin:tenant-idp-config:manage` | manage:TenantIdentityProvider (most routes; per-handler overrides) | 2 If-Match |
| [`TenantController`](../../apps/api/src/modules/tenant/tenant.controller.ts) | `/admin/tenants` | 15 | ADMIN | forbidden | `svc:admin:tenant:read`, `svc:admin:tenant:write` | manage:Tenant + update:Tenant + read:AdminTenantDirectory (most routes; per-handler overrides) | 2 If-Match, AUTH-NOTE |
| [`TenantReferenceSetController`](../../apps/api/src/modules/tenant/tenant-reference-set.controller.ts) | `/admin/tenants` | 1 | ADMIN | forbidden | `svc:admin:tenant:write` | manage:Tenant |  |
| [`TenantProvisionController`](../../apps/api/src/modules/tenant/tenant-provision.controller.ts) | `/admin/tenants` | 1 | ADMIN | forbidden | `svc:admin:tenant:write` | manage:Tenant |  |
| [`TenantCheckpointController`](../../apps/api/src/modules/tenant-checkpoint/tenant-checkpoint.controller.ts) | `/admin/tenants/:tenantId/checkpoints` | 12 | ADMIN | forbidden | forbidden | read:TenantCheckpoint (most routes; per-handler overrides) | AUTH-NOTE |
| [`ProviderSpendCapAdminController`](../../apps/api/src/modules/provider-spend-cap/provider-spend-cap-admin.controller.ts) | `/admin/tenants/:tenantId/spend-caps` | 5 | ADMIN | forbidden | `svc:admin:entitlement:manage` | manage:ProviderSpendCap (most routes; per-handler overrides) | 1 If-Match, AUTH-NOTE |
| [`TenantBucketController`](../../apps/api/src/modules/tenant-bucket/tenant-bucket.controller.ts) | `/admin/tenants/storage/buckets` | 13 | ADMIN | forbidden | `svc:admin:tenant-storage:manage` | read:Storage (most routes; per-handler overrides) |  |
| [`TenantStorageConfigAdminController`](../../apps/api/src/modules/tenant-storage-config/tenant-storage-config-admin.controller.ts) | `/admin/tenants/storage/config` | 6 | ADMIN | forbidden | `svc:admin:tenant-storage:manage` | read:Storage (most routes; per-handler overrides) | 1 If-Match, AUTH-NOTE |
| [`StorageAccessKeyController`](../../apps/api/src/modules/storage-access-key/storage-access-key.controller.ts) | `/admin/tenants/storage/keys` | 3 | ADMIN | forbidden | `svc:admin:storage-key:manage` | read:Storage (most routes; per-handler overrides) |  |
| [`TextGenerationAdminController`](../../apps/api/src/modules/streaming/text-generation-admin.controller.ts) | `/admin/text-generations` | 2 | ADMIN | forbidden | forbidden | manage:all | AUTH-NOTE |
| [`AdminUsageController`](../../apps/api/src/modules/admin-usage/admin-usage.controller.ts) | `/admin/usage` | 6 | ADMIN | forbidden | `svc:admin:usage:manage` | manage:UsageAnalytics |  |
| [`UserController`](../../apps/api/src/modules/user/user.controller.ts) | `/admin/users` | 21 | ADMIN | forbidden | `svc:admin:user:read`, `svc:admin:user:write` | manage:User (most routes; per-handler overrides) |  |
| [`UserDepartmentsController`](../../apps/api/src/modules/user/controllers/user-departments.controller.ts) | `/admin/users` | 4 | ADMIN | forbidden | `svc:admin:user:write` | manage:User | 1 If-Match |
| [`AdminImpersonationController`](../../apps/api/src/modules/auth/admin-impersonation.controller.ts) | `/admin/users` | 1 | ADMIN | forbidden | forbidden | manage:all |  |
| [`WebhookController`](../../apps/api/src/modules/webhook/webhook.controller.ts) | `/admin/webhooks` | 7 | ADMIN | forbidden | `svc:webhook:event:read`, `svc:webhook:event:write` | manage:Webhook (most routes; per-handler overrides) | 2 If-Match |
| [`WorkflowAssignmentController`](../../apps/api/src/modules/workflow-assignment/workflow-assignment.controller.ts) | `/admin/workflow-assignments` | 6 | ADMIN | forbidden | `svc:admin:workflow-definition:manage` | manage:WorkflowAssignment | 3 If-Match, AUTH-NOTE |
| [`WorkflowDefinitionController`](../../apps/api/src/modules/workflow-definition/workflow-definition.controller.ts) | `/admin/workflow-definitions` | 22 | ADMIN | forbidden | `svc:admin:workflow-definition:manage` | manage:WorkflowDefinition | 2 If-Match, AUTH-NOTE |
| [`WorkflowSandboxRunController`](../../apps/api/src/modules/workflow-sandbox-run/workflow-sandbox-run.controller.ts) | `/admin/workflow-definitions/:definitionId/sandbox-runs` | 4 | ADMIN | forbidden | `svc:admin:workflow-definition:manage` | read:WorkflowRun (most routes; per-handler overrides) |  |
| [`WorkflowInvariantRuleController`](../../apps/api/src/modules/workflow-invariant-rule/workflow-invariant-rule.controller.ts) | `/admin/workflow-invariant-rules` | 5 | ADMIN | forbidden | forbidden | manage:WorkflowInvariantRule | 1 If-Match, AUTH-NOTE |
| [`WorkflowNodeController`](../../apps/api/src/modules/workflow-node/workflow-node.controller.ts) | `/admin/workflow-nodes` | 1 | ADMIN | forbidden | `svc:admin:workflow-node:read` | read:WorkflowDefinition |  |
| [`WorkflowRunController`](../../apps/api/src/modules/workflow-run/workflow-run.controller.ts) | `/admin/workflow-runs` | 5 | ADMIN | forbidden | `svc:admin:workflow-run:read` | read:WorkflowRun (most routes; per-handler overrides) | AUTH-NOTE |
| [`WorkflowRunTraceController`](../../apps/api/src/modules/workflows/workflow-run-trace.controller.ts) | `/admin/workflow-runs` | 1 | ADMIN | forbidden | forbidden | read:WorkflowRun | AUTH-NOTE |
| [`WorkflowTestFixtureController`](../../apps/api/src/modules/workflow-test-fixture/workflow-test-fixture.controller.ts) | `/admin/workflow-test-fixtures` | 5 | ADMIN | forbidden | `svc:admin:workflow-test-fixture:manage` | manage:WorkflowTestFixture | 1 If-Match |
| [`AgentController`](../../apps/api/src/modules/agent/agent.controller.ts) | `/agents` | 11 | BUSINESS | `agent:definition:read`, `agent:invocation:write` | `svc:agent:definition:read`, `svc:agent:invocation:write` | any authenticated |  |
| [`TranscriptionJobController`](../../apps/api/src/modules/streaming/transcription-job.controller.ts) | `/audio/transcription-jobs` | 19 | BUSINESS | `stt:transcription:write` | `svc:stt:transcription:write` | any authenticated | 1 SSE, AUTH-NOTE |
| [`ForgotPasswordController`](../../apps/api/src/modules/user/controllers/forgot-password.controller.ts) | `/auth` | 1 | PUBLIC | public | — | `@Public()` |  |
| [`AuthController`](../../apps/api/src/modules/auth/auth.controller.ts) | `/auth` | 8 | BUSINESS | forbidden | — | any authenticated; some `@Public()` |  |
| [`RegisterController`](../../apps/api/src/modules/auth/register.controller.ts) | `/auth` | 2 | PUBLIC | public | — | `@Public()` |  |
| [`ServiceAccountTokenController`](../../apps/api/src/modules/service-account/service-account-token.controller.ts) | `/auth` | 1 | PUBLIC | public | — | `@Public()` |  |
| [`AuthSsoController`](../../apps/api/src/modules/auth/auth-sso.controller.ts) | `/auth/sso` | 5 | PUBLIC | public | — | `@Public()` |  |
| [`ChangelogController`](../../apps/api/src/modules/changelog/changelog.controller.ts) | `/changelog` | 3 | BUSINESS | `platform:changelog:read` | — | any authenticated |  |
| [`ConsultationController`](../../apps/api/src/modules/consultation/consultation.controller.ts) | `/consultations` | 65 | BUSINESS | `consultation:report:read`, `consultation:report:write`, `consultation:session:read`, `consultation:session:write` | `svc:consultation:report:read`, `svc:consultation:report:write`, `svc:consultation:session:read`, `svc:consultation:session:write` | any authenticated (most routes; per-handler overrides) | 6 SSE, 9 If-Match, AUTH-NOTE |
| [`ConsultationAttachmentController`](../../apps/api/src/modules/consultation/consultation-attachment.controller.ts) | `/consultations` | 5 | BUSINESS | `consultation:session:write` | `svc:consultation:session:read`, `svc:consultation:session:write` | any authenticated | AUTH-NOTE |
| [`ConsultationHistoryController`](../../apps/api/src/modules/consultation-history/consultation-history.controller.ts) | `/consultations` | 4 | BUSINESS | `consultation:report:read`, `consultation:session:read` | `svc:consultation:report:read`, `svc:consultation:session:read` | any authenticated |  |
| [`ConsultationLifecycleEventsController`](../../apps/api/src/modules/consultation/consultation-lifecycle-events.controller.ts) | `/consultations` | 1 | BUSINESS | `consultation:session:write` | `svc:consultation:session:write` | any authenticated | 1 SSE |
| [`ConsultationFeedbackController`](../../apps/api/src/modules/consultation/consultation-feedback.controller.ts) | `/consultations` | 3 | BUSINESS | `consultation:session:write` | `svc:consultation:session:read`, `svc:consultation:session:write` | any authenticated |  |
| [`GuardrailNoticeController`](../../apps/api/src/modules/guardrail-notice/guardrail-notice.controller.ts) | `/consultations` | 3 | BUSINESS | `consultation:session:read`, `consultation:session:write` | `svc:consultation:session:read`, `svc:consultation:session:write` | any authenticated | 2 If-Match, AUTH-NOTE |
| [`ConsultationWorkflowRunsController`](../../apps/api/src/modules/workflows/consultation-workflow-runs.controller.ts) | `/consultations/:consultationId/workflows` | 2 | BUSINESS | `workflows:execute` | `svc:workflows:execute` | execute:ConsultationWorkflow |  |
| [`ConsultationJobController`](../../apps/api/src/modules/consultation/consultation-job.controller.ts) | `/consultations/jobs` | 3 | BUSINESS | `consultation:session:read` | `svc:consultation:report:read`, `svc:consultation:session:write` | any authenticated | 1 SSE |
| [`DnaWritingStyleController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style.controller.ts) | `/dna-writing-styles` | 14 | BUSINESS | forbidden | — | any authenticated | 1 SSE, 3 If-Match, AUTH-NOTE |
| [`DnaWritingStyleIngestController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-ingest.controller.ts) | `/dna-writing-styles/ingest` | 2 | BUSINESS | `dna-writing-style:ingest` | `svc:dna-writing-style:ingest` | any authenticated | AUTH-NOTE |
| [`ApiHealthController`](../../apps/api/src/modules/health/health.controller.ts) | `/health` | 4 | PUBLIC | public | — | `@Public()` |  |
| [`WorkflowHooksController`](../../apps/api/src/modules/workflows/workflow-hooks.controller.ts) | `/hooks/workflows` | 1 | PUBLIC | public | — | `@Public()` |  |
| [`ModelRegistryInternalController`](../../apps/api/src/modules/internal/model-registry-internal.controller.ts) | `/internal` | 1 | MACHINE | public | — | `@Public()` |  |
| [`AgentVersionInternalController`](../../apps/api/src/modules/internal/agent-version-internal.controller.ts) | `/internal/agents` | 1 | MACHINE | public | — | `@Public()` |  |
| [`AgentInternalController`](../../apps/api/src/modules/internal/agent-internal.controller.ts) | `/internal/agents` | 2 | MACHINE | public | — | `@Public()` |  |
| [`PlatformAlertInternalController`](../../apps/api/src/modules/platform-alert/platform-alert-internal.controller.ts) | `/internal/alerts` | 1 | MACHINE | public | — | `@Public()` |  |
| [`ComposedPromptInternalController`](../../apps/api/src/modules/internal/composed-prompt-internal.controller.ts) | `/internal/composed-prompts` | 1 | MACHINE | public | — | `@Public()` |  |
| [`ConsentInternalController`](../../apps/api/src/modules/consultation/consent-internal.controller.ts) | `/internal/consent` | 1 | MACHINE | public | — | `@Public()` |  |
| [`HarnessNotePlanController`](../../apps/api/src/modules/consultation/harness-internal.controller.ts) | `/internal/consultations` | 1 | MACHINE | public | — | `@Public()` |  |
| [`ConsultationReadInternalController`](../../apps/api/src/modules/consultation/consultation-read-internal.controller.ts) | `/internal/consultations` | 1 | MACHINE | public | — | `@Public()` |  |
| [`EffectiveConfigController`](../../apps/api/src/modules/internal/effective-config.controller.ts) | `/internal/effective-config` | 1 | MACHINE | public | — | `@Public()` |  |
| [`GovernedPromptInternalController`](../../apps/api/src/modules/governed-prompt/governed-prompt-internal.controller.ts) | `/internal/governed-prompts` | 1 | MACHINE | public | — | `@Public()` |  |
| [`GuardrailEvaluationInternalController`](../../apps/api/src/modules/guardrail-evaluation-internal/guardrail-evaluation-internal.controller.ts) | `/internal/guardrail/evaluations` | 1 | MACHINE | public | — | `@Public()` |  |
| [`HarnessInternalController`](../../apps/api/src/modules/consultation/harness-internal.controller.ts) | `/internal/harness` | 28 | MACHINE | public | — | `@Public()` |  |
| [`HarnessTtsInternalController`](../../apps/api/src/modules/speech/harness-tts-internal.controller.ts) | `/internal/harness/tts` | 1 | MACHINE | public | — | `@Public()` |  |
| [`InferenceAttemptInternalController`](../../apps/api/src/modules/internal/inference-attempt-internal.controller.ts) | `/internal/inference-attempts` | 1 | MACHINE | public | — | `@Public()` |  |
| [`ModelServingInternalController`](../../apps/api/src/modules/internal/model-serving-internal.controller.ts) | `/internal/models` | 1 | MACHINE | public | — | `@Public()` |  |
| [`ServiceReleaseInternalController`](../../apps/api/src/modules/service-release/service-release-internal.controller.ts) | `/internal/service-releases` | 2 | MACHINE | public | — | `@Public()` |  |
| [`SttInternalController`](../../apps/api/src/modules/internal/stt-internal.controller.ts) | `/internal/stt` | 13 | MACHINE | `internal:stt:worker` | — | any authenticated | AUTH-NOTE |
| [`SttSessionTranscriptInternalController`](../../apps/api/src/modules/internal/stt-session-transcript-internal.controller.ts) | `/internal/stt/sessions` | 1 | MACHINE | public | — | `@Public()` |  |
| [`MediaController`](../../apps/api/src/modules/media/media.controller.ts) | `/media` | 2 | BUSINESS | `media:write` | `svc:media:write` | create:Media (most routes; per-handler overrides) |  |
| `PrometheusController` | `/metrics` | 1 | PUBLIC | public | — | `@Public()` |  |
| [`NotificationInboxController`](../../apps/api/src/modules/notification/notification-inbox.controller.ts) | `/notifications` | 6 | BUSINESS | `notification:inbox:read`, `notification:inbox:write` | `svc:notification:inbox:read`, `svc:notification:inbox:write` | read:Notification (most routes; per-handler overrides) | 2 SSE, AUTH-NOTE |
| [`PromptTemplateController`](../../apps/api/src/modules/prompt-management/prompt-template.controller.ts) | `/prompt-templates` | 5 | BUSINESS | `prompt:template:read` | — | read:PromptTemplate | 1 If-Match, AUTH-NOTE |
| [`SafetyCheckController`](../../apps/api/src/modules/ai-inference/safety-check.controller.ts) | `/safety-checks` | 1 | BUSINESS | `ai:inference:write` | — | any authenticated |  |
| [`SpeechProxyController`](../../apps/api/src/modules/speech/speech-proxy.controller.ts) | `/speech` | 2 | BUSINESS | `tts:speech:write` | — | any authenticated |  |
| [`StorageController`](../../apps/api/src/modules/storage/storage.controller.ts) | `/storage` | 10 | BUSINESS | `media:file:write` | — | read:Storage (most routes; per-handler overrides) |  |
| [`TelemetryController`](../../apps/api/src/modules/telemetry/telemetry.controller.ts) | `/telemetry` | 2 | BUSINESS | `telemetry:write` | `svc:telemetry:write` | any authenticated |  |
| [`MyTenantController`](../../apps/api/src/modules/tenant/my-tenant.controller.ts) | `/tenants/me` | 3 | BUSINESS | `tenant:profile:read`, `tenant:profile:write` | — | any authenticated (most routes; per-handler overrides) | 1 If-Match |
| [`MyUsageController`](../../apps/api/src/modules/admin-usage/my-usage.controller.ts) | `/tenants/me` | 4 | BUSINESS | `tenant:account:read` | — | read:Tenant |  |
| [`MyEntitlementsController`](../../apps/api/src/modules/entitlements/my-entitlements.controller.ts) | `/tenants/me` | 1 | BUSINESS | `tenant:account:read` | — | read:Tenant |  |
| [`MyBillingController`](../../apps/api/src/modules/billing/my-billing.controller.ts) | `/tenants/me` | 3 | BUSINESS | `tenant:account:read` | — | read:Tenant |  |
| [`MySpendCapsController`](../../apps/api/src/modules/provider-spend-cap/my-spend-caps.controller.ts) | `/tenants/me` | 1 | BUSINESS | `tenant:account:read` | — | read:Tenant |  |
| [`MyTenantContextSchemaController`](../../apps/api/src/modules/consultation-context-schema/consultation-context-schema.controller.ts) | `/tenants/me/context-schema` | 1 | BUSINESS | `tenant:context-schema:read` | `svc:tenant:context-schema:read` | any authenticated |  |
| [`MyTenantDocumentTemplateController`](../../apps/api/src/modules/document-template/document-template.controller.ts) | `/tenants/me/document-template` | 1 | BUSINESS | `tenant:document-template:read` | `svc:tenant:document-template:read` | any authenticated |  |
| [`MyTenantDocumentTemplatesController`](../../apps/api/src/modules/document-template/document-template.controller.ts) | `/tenants/me/document-templates` | 1 | BUSINESS | `tenant:document-template:read` | `svc:tenant:document-template:read` | any authenticated |  |
| [`AiInferenceController`](../../apps/api/src/modules/ai-inference/ai-inference.controller.ts) | `/text-analyses` | 4 | BUSINESS | `ai:inference:write` | — | any authenticated |  |
| [`TextProxyController`](../../apps/api/src/modules/streaming/text-proxy.controller.ts) | `/text-generations` | 7 | BUSINESS | `consultation:report:write` | `svc:consultation:report:write` | any authenticated |  |
| [`UserRolesController`](../../apps/api/src/modules/user/controllers/user-roles.controller.ts) | `/users` | 1 | BUSINESS | `user:profile:read` | — | any authenticated |  |
| [`UserPermissionCheckController`](../../apps/api/src/modules/rbac/permission-check.controller.ts) | `/users/:id/permission-checks` | 2 | BUSINESS | `user:profile:read` | — | any authenticated |  |
| [`UserDepartmentsMeController`](../../apps/api/src/modules/user/controllers/user-departments-me.controller.ts) | `/users/me/departments` | 1 | BUSINESS | `user:profile:read` | — | any authenticated |  |
| [`DocumentTemplatePreferenceController`](../../apps/api/src/modules/document-template-preference/document-template-preference.controller.ts) | `/users/me/document-template-assignments` | 4 | BUSINESS | `document-template:preference:read`, `document-template:preference:write` | `svc:document-template:preference:read`, `svc:document-template:preference:write` | read:DocumentTemplate | AUTH-NOTE |
| [`PermissionCheckController`](../../apps/api/src/modules/rbac/permission-check.controller.ts) | `/users/me/permission-checks` | 1 | BUSINESS | `user:profile:read` | — | any authenticated |  |
| [`UserPreferencesController`](../../apps/api/src/modules/user/controllers/user-preferences.controller.ts) | `/users/me/preferences` | 2 | BUSINESS | `user:preferences:write` | — | any authenticated |  |
| [`UserSettingsController`](../../apps/api/src/modules/user/controllers/user-settings.controller.ts) | `/users/me/settings` | 2 | BUSINESS | `user:settings:read`, `user:settings:write` | — | any authenticated |  |
| [`PasswordResetController`](../../apps/api/src/modules/user/controllers/password-reset.controller.ts) | `/users/password-reset` | 1 | PUBLIC | public | — | `@Public()` |  |
| [`VoiceProfileController`](../../apps/api/src/modules/voice-profile/voice-profile.controller.ts) | `/voice-profiles` | 6 | BUSINESS | forbidden | — | read:UserVoiceProfile (most routes; per-handler overrides) |  |
| [`WorkflowsController`](../../apps/api/src/modules/workflows/workflows.controller.ts) | `/workflows` | 11 | BUSINESS | `workflow:definition:read`, `workflow:run:read`, `workflow:run:write` | `svc:workflow:definition:read`, `svc:workflow:run:read`, `svc:workflow:run:write` | read:WorkflowRun (most routes; per-handler overrides) |  |
