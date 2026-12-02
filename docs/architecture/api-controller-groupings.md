# apps/api controllers — grouped views

The same 173 controllers as [api-controller-inventory.md](./api-controller-inventory.md), grouped by business capability and by plane.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [api-controller-inventory.md](./api-controller-inventory.md) · [api-design-conformance-review.md](./api-design-conformance-review.md)

Contents: [View A — by capability](#view-a--by-capability) · [View B — by plane](#view-b--by-plane) · [Super-admin carve-outs](#super-admin-carve-outs)

Counts come from [`apps/api/route-manifest.json`](../../apps/api/route-manifest.json) plus the two dev-only Prisma Studio routes. Each controller appears once per view. The capability of a controller is assigned by its `apps/api/src/modules/<module>/` folder, with the cross-cutting `streaming/` and `internal/` controllers assigned one by one.

## View A — by capability

### STT — speech-to-text

Batch transcription jobs, the STT worker callbacks and voice profiles. Live audio streams over the `/ws/stt/stream` gateway (see the inventory).

_5 controllers · 43 routes_

| Controller | Prefix | Routes | Plane | API key |
|---|---|--:|---|---|
| [`TranscriptionJobController`](../../apps/api/src/modules/streaming/transcription-job.controller.ts) | `/audio/transcription-jobs` | 19 | BUSINESS | `stt:transcription:write` |
| [`SttInternalController`](../../apps/api/src/modules/internal/stt-internal.controller.ts) | `/internal/stt` | 13 | MACHINE | `internal:stt:worker` |
| [`VoiceProfileController`](../../apps/api/src/modules/voice-profile/voice-profile.controller.ts) | `/voice-profiles` | 6 | BUSINESS | forbidden |
| [`AdminTranscriptionJobController`](../../apps/api/src/modules/streaming/admin-transcription-job.controller.ts) | `/admin/audio/transcription-jobs` | 4 | ADMIN | forbidden |
| [`SttSessionTranscriptInternalController`](../../apps/api/src/modules/internal/stt-session-transcript-internal.controller.ts) | `/internal/stt/sessions` | 1 | MACHINE | public |

### Text — generation, summarization, prompts and writing style

Standalone text generation, NLP/guardrail analysis proxies, prompt templates, composed and governed prompts, document templates and DNA writing style.

_21 controllers · 103 routes_

| Controller | Prefix | Routes | Plane | API key |
|---|---|--:|---|---|
| [`PromptManagementController`](../../apps/api/src/modules/prompt-management/prompt-management.controller.ts) | `/admin/prompt-templates` | 18 | ADMIN | forbidden |
| [`DnaWritingStyleController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style.controller.ts) | `/dna-writing-styles` | 14 | BUSINESS | forbidden |
| [`DocumentTemplateAdminController`](../../apps/api/src/modules/document-template/document-template.controller.ts) | `/admin/document-templates` | 10 | ADMIN | forbidden |
| [`DnaWritingStyleAdminController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-admin.controller.ts) | `/admin/dna-writing-styles` | 9 | ADMIN | forbidden |
| [`TextProxyController`](../../apps/api/src/modules/streaming/text-proxy.controller.ts) | `/text-generations` | 7 | BUSINESS | `consultation:report:write` |
| [`DnaHouseStyleController`](../../apps/api/src/modules/dna-writing-style/house-style.controller.ts) | `/admin/dna-writing-styles/house-styles` | 6 | ADMIN | forbidden |
| [`DnaWritingStyleMemoryAdminController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-memory-admin.controller.ts) | `/admin/dna-writing-styles` | 6 | ADMIN | forbidden |
| [`AdminDocumentTemplateAssignmentController`](../../apps/api/src/modules/document-template-assignment/admin-document-template-assignment.controller.ts) | `/admin/document-template-assignments` | 6 | ADMIN | forbidden |
| [`PromptTemplateController`](../../apps/api/src/modules/prompt-management/prompt-template.controller.ts) | `/prompt-templates` | 5 | BUSINESS | `prompt:template:read` |
| [`AiInferenceController`](../../apps/api/src/modules/ai-inference/ai-inference.controller.ts) | `/text-analyses` | 4 | BUSINESS | `ai:inference:write` |
| [`DocumentTemplatePreferenceController`](../../apps/api/src/modules/document-template-preference/document-template-preference.controller.ts) | `/users/me/document-template-assignments` | 4 | BUSINESS | `document-template:preference:read`, `document-template:preference:write` |
| [`ComposedPromptAdminController`](../../apps/api/src/modules/prompt-inspector/composed-prompt-admin.controller.ts) | `/admin/composed-prompts` | 2 | ADMIN | forbidden |
| [`NlpTaskInstructionsAdminController`](../../apps/api/src/modules/nlp-task-instructions/nlp-task-instructions-admin.controller.ts) | `/admin/nlp-task-instructions` | 2 | ADMIN | forbidden |
| [`TextGenerationAdminController`](../../apps/api/src/modules/streaming/text-generation-admin.controller.ts) | `/admin/text-generations` | 2 | ADMIN | forbidden |
| [`DnaWritingStyleIngestController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-ingest.controller.ts) | `/dna-writing-styles/ingest` | 2 | BUSINESS | `dna-writing-style:ingest` |
| [`PromptPreviewController`](../../apps/api/src/modules/prompt-inspector/prompt-preview.controller.ts) | `/admin/consultations` | 1 | ADMIN | forbidden |
| [`ComposedPromptInternalController`](../../apps/api/src/modules/internal/composed-prompt-internal.controller.ts) | `/internal/composed-prompts` | 1 | MACHINE | public |
| [`GovernedPromptInternalController`](../../apps/api/src/modules/governed-prompt/governed-prompt-internal.controller.ts) | `/internal/governed-prompts` | 1 | MACHINE | public |
| [`SafetyCheckController`](../../apps/api/src/modules/ai-inference/safety-check.controller.ts) | `/safety-checks` | 1 | BUSINESS | `ai:inference:write` |
| [`MyTenantDocumentTemplateController`](../../apps/api/src/modules/document-template/document-template.controller.ts) | `/tenants/me/document-template` | 1 | BUSINESS | `tenant:document-template:read` |
| [`MyTenantDocumentTemplatesController`](../../apps/api/src/modules/document-template/document-template.controller.ts) | `/tenants/me/document-templates` | 1 | BUSINESS | `tenant:document-template:read` |

### TTS — speech synthesis

The speech proxy and the harness TTS callback. Streaming synthesis uses the `/ws/tts/stream` gateway.

_2 controllers · 3 routes_

| Controller | Prefix | Routes | Plane | API key |
|---|---|--:|---|---|
| [`SpeechProxyController`](../../apps/api/src/modules/speech/speech-proxy.controller.ts) | `/speech` | 2 | BUSINESS | `tts:speech:write` |
| [`HarnessTtsInternalController`](../../apps/api/src/modules/speech/harness-tts-internal.controller.ts) | `/internal/harness/tts` | 1 | MACHINE | public |

### Consultation, agents and workflows

The consultation session, the harness, agents and their assignments, workflow definitions/runs, knowledge, MCP servers and patient consent.

_42 controllers · 298 routes_

| Controller | Prefix | Routes | Plane | API key |
|---|---|--:|---|---|
| [`ConsultationController`](../../apps/api/src/modules/consultation/consultation.controller.ts) | `/consultations` | 65 | BUSINESS | `consultation:report:read`, `consultation:report:write`, `consultation:session:read`, `consultation:session:write` |
| [`HarnessAdminController`](../../apps/api/src/modules/harness-admin/harness-admin.controller.ts) | `/admin/harness` | 29 | ADMIN | forbidden |
| [`HarnessInternalController`](../../apps/api/src/modules/consultation/harness-internal.controller.ts) | `/internal/harness` | 28 | MACHINE | public |
| [`AgentAdminController`](../../apps/api/src/modules/agent-admin/agent-admin.controller.ts) | `/admin/agents` | 22 | ADMIN | forbidden |
| [`WorkflowDefinitionController`](../../apps/api/src/modules/workflow-definition/workflow-definition.controller.ts) | `/admin/workflow-definitions` | 22 | ADMIN | forbidden |
| [`AdminConsultationHistoryController`](../../apps/api/src/modules/consultation-history/admin-consultation-history.controller.ts) | `/admin/consultations` | 12 | ADMIN | forbidden |
| [`AgentController`](../../apps/api/src/modules/agent/agent.controller.ts) | `/agents` | 11 | BUSINESS | `agent:definition:read`, `agent:invocation:write` |
| [`WorkflowsController`](../../apps/api/src/modules/workflows/workflows.controller.ts) | `/workflows` | 11 | BUSINESS | `workflow:definition:read`, `workflow:run:read`, `workflow:run:write` |
| [`ConsultationContextSchemaAdminController`](../../apps/api/src/modules/consultation-context-schema/consultation-context-schema.controller.ts) | `/admin/consultation-context-schemas` | 9 | ADMIN | forbidden |
| [`WorkflowAssignmentController`](../../apps/api/src/modules/workflow-assignment/workflow-assignment.controller.ts) | `/admin/workflow-assignments` | 6 | ADMIN | forbidden |
| [`AgentAssignmentAdminController`](../../apps/api/src/modules/agent-admin/agent-assignment-admin.controller.ts) | `/admin/agent-assignments` | 5 | ADMIN | forbidden |
| [`KnowledgeController`](../../apps/api/src/modules/knowledge/knowledge.controller.ts) | `/admin/knowledge/documents` | 5 | ADMIN | forbidden |
| [`McpAdminController`](../../apps/api/src/modules/mcp-admin/mcp-admin.controller.ts) | `/admin/mcp-servers` | 5 | ADMIN | forbidden |
| [`WorkflowInvariantRuleController`](../../apps/api/src/modules/workflow-invariant-rule/workflow-invariant-rule.controller.ts) | `/admin/workflow-invariant-rules` | 5 | ADMIN | forbidden |
| [`WorkflowRunController`](../../apps/api/src/modules/workflow-run/workflow-run.controller.ts) | `/admin/workflow-runs` | 5 | ADMIN | forbidden |
| [`WorkflowTestFixtureController`](../../apps/api/src/modules/workflow-test-fixture/workflow-test-fixture.controller.ts) | `/admin/workflow-test-fixtures` | 5 | ADMIN | forbidden |
| [`ConsultationAttachmentController`](../../apps/api/src/modules/consultation/consultation-attachment.controller.ts) | `/consultations` | 5 | BUSINESS | `consultation:session:write` |
| [`WorkflowSandboxRunController`](../../apps/api/src/modules/workflow-sandbox-run/workflow-sandbox-run.controller.ts) | `/admin/workflow-definitions/:definitionId/sandbox-runs` | 4 | ADMIN | forbidden |
| [`ConsultationHistoryController`](../../apps/api/src/modules/consultation-history/consultation-history.controller.ts) | `/consultations` | 4 | BUSINESS | `consultation:report:read`, `consultation:session:read` |
| [`AgentPromotionController`](../../apps/api/src/modules/agent-promotion/agent-promotion.controller.ts) | `/admin/agent-promotions` | 3 | ADMIN | forbidden |
| [`AgentTrajectoryController`](../../apps/api/src/modules/agent-trajectory/agent-trajectory.controller.ts) | `/admin/agent-trajectory` | 3 | ADMIN | forbidden |
| [`ConsentGrantController`](../../apps/api/src/modules/consent/consent.controller.ts) | `/admin/consent-grants` | 3 | ADMIN | forbidden |
| [`AdminConsultationController`](../../apps/api/src/modules/consultation/admin-consultation.controller.ts) | `/admin/consultations` | 3 | ADMIN | forbidden |
| [`AdminConsultationLiveController`](../../apps/api/src/modules/consultation/admin-consultation-live.controller.ts) | `/admin/consultations` | 3 | ADMIN | forbidden |
| [`ConsultationFeedbackController`](../../apps/api/src/modules/consultation/consultation-feedback.controller.ts) | `/consultations` | 3 | BUSINESS | `consultation:session:write` |
| [`ConsultationJobController`](../../apps/api/src/modules/consultation/consultation-job.controller.ts) | `/consultations/jobs` | 3 | BUSINESS | `consultation:session:read` |
| [`AgentRunHistoryController`](../../apps/api/src/modules/agent-admin/agent-run-history.controller.ts) | `/admin/agents` | 2 | ADMIN | forbidden |
| [`ConsultationWorkflowRunsController`](../../apps/api/src/modules/workflows/consultation-workflow-runs.controller.ts) | `/consultations/:consultationId/workflows` | 2 | BUSINESS | `workflows:execute` |
| [`AgentInternalController`](../../apps/api/src/modules/internal/agent-internal.controller.ts) | `/internal/agents` | 2 | MACHINE | public |
| [`AgenticAdminController`](../../apps/api/src/modules/agentic-admin/agentic-admin.controller.ts) | `/admin/agentic` | 1 | ADMIN | forbidden |
| [`AgentPromoteToSystemController`](../../apps/api/src/modules/agent-promotion/agent-promote-to-system.controller.ts) | `/admin/agents` | 1 | ADMIN | forbidden |
| [`ConsultationTelemetryController`](../../apps/api/src/modules/consultation/consultation-telemetry.controller.ts) | `/admin/consultations` | 1 | ADMIN | forbidden |
| [`AdminFeedbackRollupController`](../../apps/api/src/modules/consultation/admin-feedback-rollup.controller.ts) | `/admin/feedback` | 1 | ADMIN | forbidden |
| [`WorkflowNodeController`](../../apps/api/src/modules/workflow-node/workflow-node.controller.ts) | `/admin/workflow-nodes` | 1 | ADMIN | forbidden |
| [`WorkflowRunTraceController`](../../apps/api/src/modules/workflows/workflow-run-trace.controller.ts) | `/admin/workflow-runs` | 1 | ADMIN | forbidden |
| [`ConsultationLifecycleEventsController`](../../apps/api/src/modules/consultation/consultation-lifecycle-events.controller.ts) | `/consultations` | 1 | BUSINESS | `consultation:session:write` |
| [`WorkflowHooksController`](../../apps/api/src/modules/workflows/workflow-hooks.controller.ts) | `/hooks/workflows` | 1 | PUBLIC | public |
| [`AgentVersionInternalController`](../../apps/api/src/modules/internal/agent-version-internal.controller.ts) | `/internal/agents` | 1 | MACHINE | public |
| [`ConsentInternalController`](../../apps/api/src/modules/consultation/consent-internal.controller.ts) | `/internal/consent` | 1 | MACHINE | public |
| [`HarnessNotePlanController`](../../apps/api/src/modules/consultation/harness-internal.controller.ts) | `/internal/consultations` | 1 | MACHINE | public |
| [`ConsultationReadInternalController`](../../apps/api/src/modules/consultation/consultation-read-internal.controller.ts) | `/internal/consultations` | 1 | MACHINE | public |
| [`MyTenantContextSchemaController`](../../apps/api/src/modules/consultation-context-schema/consultation-context-schema.controller.ts) | `/tenants/me/context-schema` | 1 | BUSINESS | `tenant:context-schema:read` |

### Guardrail and safety

Guardrail policy, model selection, tenant rules, availability and evaluation notices.

_9 controllers · 36 routes_

| Controller | Prefix | Routes | Plane | API key |
|---|---|--:|---|---|
| [`GuardrailPolicyController`](../../apps/api/src/modules/guardrail-policy/guardrail-policy.controller.ts) | `/admin/guardrail` | 13 | ADMIN | forbidden |
| [`GuardrailMetricsController`](../../apps/api/src/modules/guardrail-policy/guardrail-metrics.controller.ts) | `/admin/guardrail/metrics` | 5 | ADMIN | forbidden |
| [`GuardrailAvailabilityController`](../../apps/api/src/modules/guardrail-availability/guardrail-availability.controller.ts) | `/admin/guardrail/availability` | 4 | ADMIN | forbidden |
| [`GuardrailModelSelectionController`](../../apps/api/src/modules/guardrail-policy/guardrail-model-selection.controller.ts) | `/admin/guardrail/model-selection` | 4 | ADMIN | forbidden |
| [`AdminGuardrailEvaluationController`](../../apps/api/src/modules/guardrail-notice/admin-guardrail-evaluation.controller.ts) | `/admin/consultations` | 3 | ADMIN | forbidden |
| [`GuardrailNoticeController`](../../apps/api/src/modules/guardrail-notice/guardrail-notice.controller.ts) | `/consultations` | 3 | BUSINESS | `consultation:session:read`, `consultation:session:write` |
| [`GuardrailTenantPolicyController`](../../apps/api/src/modules/guardrail-tenant-policy/guardrail-tenant-policy.controller.ts) | `/admin/guardrail/policy` | 2 | ADMIN | forbidden |
| [`GuardrailRuleTestController`](../../apps/api/src/modules/guardrail-tenant-policy/guardrail-rule-test.controller.ts) | `/admin/guardrail` | 1 | ADMIN | forbidden |
| [`GuardrailEvaluationInternalController`](../../apps/api/src/modules/guardrail-evaluation-internal/guardrail-evaluation-internal.controller.ts) | `/internal/guardrail/evaluations` | 1 | MACHINE | public |

### AI runtime — models, providers, engines

The model catalogue, provider connections, routing policy, inference engines, model residency, spend caps and inference activity — the shared runtime the capabilities above resolve through.

_24 controllers · 120 routes_

| Controller | Prefix | Routes | Plane | API key |
|---|---|--:|---|---|
| [`AiModelAdminController`](../../apps/api/src/modules/ai-model/ai-model-admin.controller.ts) | `/admin/ai-models` | 19 | ADMIN | forbidden |
| [`AiRoutingPolicyAdminController`](../../apps/api/src/modules/ai-routing-policy/ai-routing-policy-admin.controller.ts) | `/admin/routing-policies` | 16 | ADMIN | forbidden |
| [`ModelResidencyController`](../../apps/api/src/modules/model-residency/model-residency.controller.ts) | `/admin/model-residency` | 14 | ADMIN | forbidden |
| [`AiServiceAdminController`](../../apps/api/src/modules/ai-service-admin/ai-service-admin.controller.ts) | `/admin/ai-services` | 10 | ADMIN | forbidden |
| [`VllmResidencyController`](../../apps/api/src/modules/model-residency/vllm-residency.controller.ts) | `/admin/model-residency/vllm` | 10 | ADMIN | forbidden |
| [`ProviderConnectionController`](../../apps/api/src/modules/ai-provider-connection/ai-provider-connection.controller.ts) | `/admin/providers` | 9 | ADMIN | forbidden |
| [`AiModelCatalogueController`](../../apps/api/src/modules/ai-model/ai-model-catalogue.controller.ts) | `/admin/ai-models` | 5 | ADMIN | forbidden |
| [`InferenceEngineRegistryController`](../../apps/api/src/modules/inference-engines/inference-engine-registry.controller.ts) | `/admin/inference-engines` | 5 | ADMIN | forbidden |
| [`ProviderSpendCapAdminController`](../../apps/api/src/modules/provider-spend-cap/provider-spend-cap-admin.controller.ts) | `/admin/tenants/:tenantId/spend-caps` | 5 | ADMIN | forbidden |
| [`InferenceActivityController`](../../apps/api/src/modules/ai-inference-activity/ai-inference-activity.controller.ts) | `/admin/inference-activity` | 4 | ADMIN | forbidden |
| [`AiModelRegistrationController`](../../apps/api/src/modules/ai-model/ai-model-registration.controller.ts) | `/admin/ai-models` | 3 | ADMIN | forbidden |
| [`ProviderGovernanceController`](../../apps/api/src/modules/ai-provider-governance/ai-provider-governance.controller.ts) | `/admin/providers` | 3 | ADMIN | forbidden |
| [`AiModelJobsController`](../../apps/api/src/modules/ai-model/ai-model-jobs.controller.ts) | `/admin/ai-models` | 2 | ADMIN | forbidden |
| [`AiModelDiscoveryController`](../../apps/api/src/modules/ai-model/ai-model-discovery.controller.ts) | `/admin/ai-models` | 2 | ADMIN | forbidden |
| [`InferenceEnginesController`](../../apps/api/src/modules/inference-engines/inference-engines.controller.ts) | `/admin/inference-engines/lm-studio` | 2 | ADMIN | forbidden |
| [`InferenceRequestController`](../../apps/api/src/modules/ai-inference-activity/ai-inference-activity.controller.ts) | `/admin/inference-requests` | 2 | ADMIN | forbidden |
| [`ModelResidencyOverviewController`](../../apps/api/src/modules/model-residency/model-residency-overview.controller.ts) | `/admin/model-residency` | 2 | ADMIN | forbidden |
| [`AiInferenceAttemptController`](../../apps/api/src/modules/ai-inference-attempt/ai-inference-attempt.controller.ts) | `/admin/inference-attempts` | 1 | ADMIN | forbidden |
| [`ModelResidencyHistoryController`](../../apps/api/src/modules/model-residency/model-residency-history.controller.ts) | `/admin/model-residency` | 1 | ADMIN | forbidden |
| [`EffectiveConfigController`](../../apps/api/src/modules/internal/effective-config.controller.ts) | `/internal/effective-config` | 1 | MACHINE | public |
| [`InferenceAttemptInternalController`](../../apps/api/src/modules/internal/inference-attempt-internal.controller.ts) | `/internal/inference-attempts` | 1 | MACHINE | public |
| [`ModelRegistryInternalController`](../../apps/api/src/modules/internal/model-registry-internal.controller.ts) | `/internal` | 1 | MACHINE | public |
| [`ModelServingInternalController`](../../apps/api/src/modules/internal/model-serving-internal.controller.ts) | `/internal/models` | 1 | MACHINE | public |
| [`MySpendCapsController`](../../apps/api/src/modules/provider-spend-cap/my-spend-caps.controller.ts) | `/tenants/me` | 1 | BUSINESS | `tenant:account:read` |

### Platform

Identity, tenancy, RBAC, settings, billing, storage, health, notifications and operations.

_70 controllers · 336 routes_

| Controller | Prefix | Routes | Plane | API key |
|---|---|--:|---|---|
| [`UserController`](../../apps/api/src/modules/user/user.controller.ts) | `/admin/users` | 21 | ADMIN | forbidden |
| [`TenantController`](../../apps/api/src/modules/tenant/tenant.controller.ts) | `/admin/tenants` | 15 | ADMIN | forbidden |
| [`RateLimitAdminController`](../../apps/api/src/modules/admin-rate-limit/rate-limit-admin.controller.ts) | `/admin/rate-limit` | 13 | ADMIN | forbidden |
| [`TenantBucketController`](../../apps/api/src/modules/tenant-bucket/tenant-bucket.controller.ts) | `/admin/tenants/storage/buckets` | 13 | ADMIN | forbidden |
| [`QueueAdminController`](../../apps/api/src/modules/queue-admin/queue-admin.controller.ts) | `/admin/queues` | 12 | ADMIN | forbidden |
| [`TenantCheckpointController`](../../apps/api/src/modules/tenant-checkpoint/tenant-checkpoint.controller.ts) | `/admin/tenants/:tenantId/checkpoints` | 12 | ADMIN | forbidden |
| [`DepartmentController`](../../apps/api/src/modules/department/department.controller.ts) | `/admin/departments` | 11 | ADMIN | forbidden |
| [`EntitlementsAdminController`](../../apps/api/src/modules/entitlements/entitlements-admin.controller.ts) | `/admin/entitlements` | 10 | ADMIN | forbidden |
| [`RolesController`](../../apps/api/src/modules/rbac/roles.controller.ts) | `/admin/rbac/roles` | 10 | ADMIN | forbidden |
| [`StorageController`](../../apps/api/src/modules/storage/storage.controller.ts) | `/storage` | 10 | BUSINESS | `media:file:write` |
| [`ApiKeyController`](../../apps/api/src/modules/api-key/api-key.controller.ts) | `/admin/api-keys` | 9 | ADMIN | forbidden |
| [`GlobalSettingController`](../../apps/api/src/modules/global-setting/global-setting.controller.ts) | `/admin/settings` | 8 | ADMIN | forbidden |
| [`TenantIdpConfigAdminController`](../../apps/api/src/modules/tenant-idp-config/tenant-idp-config-admin.controller.ts) | `/admin/tenant-idp-config` | 8 | ADMIN | forbidden |
| [`AuthController`](../../apps/api/src/modules/auth/auth.controller.ts) | `/auth` | 8 | BUSINESS | forbidden |
| [`BillingAdminController`](../../apps/api/src/modules/billing/billing-admin.controller.ts) | `/admin/billing/invoices` | 7 | ADMIN | forbidden |
| [`PoliciesController`](../../apps/api/src/modules/rbac/policies.controller.ts) | `/admin/rbac/policies` | 7 | ADMIN | forbidden |
| [`ServiceAccountController`](../../apps/api/src/modules/service-account/service-account.controller.ts) | `/admin/service-accounts` | 7 | ADMIN | forbidden |
| [`TenantCheckpointPlatformController`](../../apps/api/src/modules/tenant-checkpoint/tenant-checkpoint-platform.controller.ts) | `/admin/tenant-checkpoints` | 7 | ADMIN | forbidden |
| [`WebhookController`](../../apps/api/src/modules/webhook/webhook.controller.ts) | `/admin/webhooks` | 7 | ADMIN | forbidden |
| [`TenantAllowedOriginController`](../../apps/api/src/modules/tenant-allowed-origin/tenant-allowed-origin.controller.ts) | `/admin/allowed-origins` | 6 | ADMIN | forbidden |
| [`AuditLogController`](../../apps/api/src/modules/audit-log/audit-log.controller.ts) | `/admin/audit-logs` | 6 | ADMIN | forbidden |
| [`ResourceSubscriptionController`](../../apps/api/src/modules/resource-subscription/resource-subscription.controller.ts) | `/admin/resource-subscriptions` | 6 | ADMIN | forbidden |
| [`TenantStorageConfigAdminController`](../../apps/api/src/modules/tenant-storage-config/tenant-storage-config-admin.controller.ts) | `/admin/tenants/storage/config` | 6 | ADMIN | forbidden |
| [`AdminUsageController`](../../apps/api/src/modules/admin-usage/admin-usage.controller.ts) | `/admin/usage` | 6 | ADMIN | forbidden |
| [`NotificationInboxController`](../../apps/api/src/modules/notification/notification-inbox.controller.ts) | `/notifications` | 6 | BUSINESS | `notification:inbox:read`, `notification:inbox:write` |
| [`SchedulerAdminController`](../../apps/api/src/modules/queue-admin/scheduler-admin.controller.ts) | `/admin/schedulers` | 5 | ADMIN | forbidden |
| [`AuthSsoController`](../../apps/api/src/modules/auth/auth-sso.controller.ts) | `/auth/sso` | 5 | PUBLIC | public |
| [`ChangelogAdminController`](../../apps/api/src/modules/changelog/changelog-admin.controller.ts) | `/admin/changelog` | 4 | ADMIN | forbidden |
| [`MonitoringController`](../../apps/api/src/modules/monitoring/monitoring.controller.ts) | `/admin/monitoring` | 4 | ADMIN | forbidden |
| [`NotificationController`](../../apps/api/src/modules/notification/notification.controller.ts) | `/admin/notifications` | 4 | ADMIN | forbidden |
| [`UserDepartmentsController`](../../apps/api/src/modules/user/controllers/user-departments.controller.ts) | `/admin/users` | 4 | ADMIN | forbidden |
| [`ApiHealthController`](../../apps/api/src/modules/health/health.controller.ts) | `/health` | 4 | PUBLIC | public |
| [`MyUsageController`](../../apps/api/src/modules/admin-usage/my-usage.controller.ts) | `/tenants/me` | 4 | BUSINESS | `tenant:account:read` |
| [`RateCardAdminController`](../../apps/api/src/modules/billing/rate-card-admin.controller.ts) | `/admin/billing/rate-card` | 3 | ADMIN | forbidden |
| [`PlatformMetricsController`](../../apps/api/src/modules/platform-metrics/platform-metrics.controller.ts) | `/admin/platform` | 3 | ADMIN | forbidden |
| [`ServiceReleaseAdminController`](../../apps/api/src/modules/service-release/service-release-admin.controller.ts) | `/admin/service-releases` | 3 | ADMIN | forbidden |
| [`SettingsActionConfirmationsController`](../../apps/api/src/modules/settings-catalog/settings-action-confirmations.controller.ts) | `/admin/settings` | 3 | ADMIN | forbidden |
| [`SettingsFeaturesController`](../../apps/api/src/modules/settings-catalog/settings-features.controller.ts) | `/admin/settings` | 3 | ADMIN | forbidden |
| [`SettingsRegistryWriteController`](../../apps/api/src/modules/settings-catalog/settings-registry-write.controller.ts) | `/admin/settings` | 3 | ADMIN | forbidden |
| [`SettingsSummaryTriggerController`](../../apps/api/src/modules/settings-catalog/settings-summary-trigger.controller.ts) | `/admin/settings` | 3 | ADMIN | forbidden |
| [`StorageAccessKeyController`](../../apps/api/src/modules/storage-access-key/storage-access-key.controller.ts) | `/admin/tenants/storage/keys` | 3 | ADMIN | forbidden |
| [`ChangelogController`](../../apps/api/src/modules/changelog/changelog.controller.ts) | `/changelog` | 3 | BUSINESS | `platform:changelog:read` |
| [`MyTenantController`](../../apps/api/src/modules/tenant/my-tenant.controller.ts) | `/tenants/me` | 3 | BUSINESS | `tenant:profile:read`, `tenant:profile:write` |
| [`MyBillingController`](../../apps/api/src/modules/billing/my-billing.controller.ts) | `/tenants/me` | 3 | BUSINESS | `tenant:account:read` |
| [`AdminHealthServicesController`](../../apps/api/src/modules/health/admin-health-services.controller.ts) | `/admin/health/services` | 2 | ADMIN | forbidden |
| [`SecurityPolicyController`](../../apps/api/src/modules/security-policy/security-policy.controller.ts) | `/admin/security` | 2 | ADMIN | forbidden |
| [`SettingsCatalogController`](../../apps/api/src/modules/settings-catalog/settings-catalog.controller.ts) | `/admin/settings` | 2 | ADMIN | forbidden |
| [`TenantFrontendConfigAdminController`](../../apps/api/src/modules/tenant-frontend-config/tenant-frontend-config-admin.controller.ts) | `/admin/tenant-frontend-config` | 2 | ADMIN | forbidden |
| [`RegisterController`](../../apps/api/src/modules/auth/register.controller.ts) | `/auth` | 2 | PUBLIC | public |
| [`ServiceReleaseInternalController`](../../apps/api/src/modules/service-release/service-release-internal.controller.ts) | `/internal/service-releases` | 2 | MACHINE | public |
| [`MediaController`](../../apps/api/src/modules/media/media.controller.ts) | `/media` | 2 | BUSINESS | `media:write` |
| [`TelemetryController`](../../apps/api/src/modules/telemetry/telemetry.controller.ts) | `/telemetry` | 2 | BUSINESS | `telemetry:write` |
| [`UserPermissionCheckController`](../../apps/api/src/modules/rbac/permission-check.controller.ts) | `/users/:id/permission-checks` | 2 | BUSINESS | `user:profile:read` |
| [`UserPreferencesController`](../../apps/api/src/modules/user/controllers/user-preferences.controller.ts) | `/users/me/preferences` | 2 | BUSINESS | `user:preferences:write` |
| [`UserSettingsController`](../../apps/api/src/modules/user/controllers/user-settings.controller.ts) | `/users/me/settings` | 2 | BUSINESS | `user:settings:read`, `user:settings:write` |
| [`PrismaStudioController`](../../apps/api/src/modules/pstudio/pstudio.controller.ts) | `/admin/pstudio` | 2 | ADMIN | forbidden |
| [`PrismaStudioStatusController`](../../apps/api/src/modules/pstudio/pstudio-status.controller.ts) | `/admin/pstudio/status` | 1 | ADMIN | forbidden |
| [`SettingsNoteParallelController`](../../apps/api/src/modules/settings-catalog/settings-note-parallel.controller.ts) | `/admin/settings` | 1 | ADMIN | forbidden |
| [`TenantReferenceSetController`](../../apps/api/src/modules/tenant/tenant-reference-set.controller.ts) | `/admin/tenants` | 1 | ADMIN | forbidden |
| [`TenantProvisionController`](../../apps/api/src/modules/tenant/tenant-provision.controller.ts) | `/admin/tenants` | 1 | ADMIN | forbidden |
| [`AdminImpersonationController`](../../apps/api/src/modules/auth/admin-impersonation.controller.ts) | `/admin/users` | 1 | ADMIN | forbidden |
| [`ForgotPasswordController`](../../apps/api/src/modules/user/controllers/forgot-password.controller.ts) | `/auth` | 1 | PUBLIC | public |
| [`ServiceAccountTokenController`](../../apps/api/src/modules/service-account/service-account-token.controller.ts) | `/auth` | 1 | PUBLIC | public |
| [`PlatformAlertInternalController`](../../apps/api/src/modules/platform-alert/platform-alert-internal.controller.ts) | `/internal/alerts` | 1 | MACHINE | public |
| [`MyEntitlementsController`](../../apps/api/src/modules/entitlements/my-entitlements.controller.ts) | `/tenants/me` | 1 | BUSINESS | `tenant:account:read` |
| [`UserRolesController`](../../apps/api/src/modules/user/controllers/user-roles.controller.ts) | `/users` | 1 | BUSINESS | `user:profile:read` |
| [`UserDepartmentsMeController`](../../apps/api/src/modules/user/controllers/user-departments-me.controller.ts) | `/users/me/departments` | 1 | BUSINESS | `user:profile:read` |
| [`PermissionCheckController`](../../apps/api/src/modules/rbac/permission-check.controller.ts) | `/users/me/permission-checks` | 1 | BUSINESS | `user:profile:read` |
| [`PasswordResetController`](../../apps/api/src/modules/user/controllers/password-reset.controller.ts) | `/users/password-reset` | 1 | PUBLIC | public |
| `PrometheusController` | `/metrics` | 1 | PUBLIC | public |


## View B — by plane

The plane is derived from route paths: a controller is MACHINE when every route is under `/internal/*`, ADMIN when every route is under `/admin/*`, PUBLIC when every route is `@Public()`, and BUSINESS otherwise. Route counts are in brackets.

### PUBLIC

Every route is `@Public()` (no credential).

_8 controllers · 16 routes_

[`ForgotPasswordController`](../../apps/api/src/modules/user/controllers/forgot-password.controller.ts) (1), [`RegisterController`](../../apps/api/src/modules/auth/register.controller.ts) (2), [`ServiceAccountTokenController`](../../apps/api/src/modules/service-account/service-account-token.controller.ts) (1), [`AuthSsoController`](../../apps/api/src/modules/auth/auth-sso.controller.ts) (5), [`ApiHealthController`](../../apps/api/src/modules/health/health.controller.ts) (4), [`WorkflowHooksController`](../../apps/api/src/modules/workflows/workflow-hooks.controller.ts) (1), `PrometheusController` (1), [`PasswordResetController`](../../apps/api/src/modules/user/controllers/password-reset.controller.ts) (1)

### MACHINE

Every route is under `/internal/*` — Python services and workers (service token, or the STT worker API key).

_18 controllers · 59 routes_

[`ModelRegistryInternalController`](../../apps/api/src/modules/internal/model-registry-internal.controller.ts) (1), [`AgentVersionInternalController`](../../apps/api/src/modules/internal/agent-version-internal.controller.ts) (1), [`AgentInternalController`](../../apps/api/src/modules/internal/agent-internal.controller.ts) (2), [`PlatformAlertInternalController`](../../apps/api/src/modules/platform-alert/platform-alert-internal.controller.ts) (1), [`ComposedPromptInternalController`](../../apps/api/src/modules/internal/composed-prompt-internal.controller.ts) (1), [`ConsentInternalController`](../../apps/api/src/modules/consultation/consent-internal.controller.ts) (1), [`HarnessNotePlanController`](../../apps/api/src/modules/consultation/harness-internal.controller.ts) (1), [`ConsultationReadInternalController`](../../apps/api/src/modules/consultation/consultation-read-internal.controller.ts) (1), [`EffectiveConfigController`](../../apps/api/src/modules/internal/effective-config.controller.ts) (1), [`GovernedPromptInternalController`](../../apps/api/src/modules/governed-prompt/governed-prompt-internal.controller.ts) (1), [`GuardrailEvaluationInternalController`](../../apps/api/src/modules/guardrail-evaluation-internal/guardrail-evaluation-internal.controller.ts) (1), [`HarnessInternalController`](../../apps/api/src/modules/consultation/harness-internal.controller.ts) (28), [`HarnessTtsInternalController`](../../apps/api/src/modules/speech/harness-tts-internal.controller.ts) (1), [`InferenceAttemptInternalController`](../../apps/api/src/modules/internal/inference-attempt-internal.controller.ts) (1), [`ModelServingInternalController`](../../apps/api/src/modules/internal/model-serving-internal.controller.ts) (1), [`ServiceReleaseInternalController`](../../apps/api/src/modules/service-release/service-release-internal.controller.ts) (2), [`SttInternalController`](../../apps/api/src/modules/internal/stt-internal.controller.ts) (13), [`SttSessionTranscriptInternalController`](../../apps/api/src/modules/internal/stt-session-transcript-internal.controller.ts) (1)

### ADMIN

Every route is under `/admin/*` — the admin console plane; API keys are forbidden (policy A2).

_107 controllers · 637 routes_

[`AgentAssignmentAdminController`](../../apps/api/src/modules/agent-admin/agent-assignment-admin.controller.ts) (5), [`AgentPromotionController`](../../apps/api/src/modules/agent-promotion/agent-promotion.controller.ts) (3), [`AgentTrajectoryController`](../../apps/api/src/modules/agent-trajectory/agent-trajectory.controller.ts) (3), [`AgenticAdminController`](../../apps/api/src/modules/agentic-admin/agentic-admin.controller.ts) (1), [`AgentAdminController`](../../apps/api/src/modules/agent-admin/agent-admin.controller.ts) (22), [`AgentRunHistoryController`](../../apps/api/src/modules/agent-admin/agent-run-history.controller.ts) (2), [`AgentPromoteToSystemController`](../../apps/api/src/modules/agent-promotion/agent-promote-to-system.controller.ts) (1), [`AiModelAdminController`](../../apps/api/src/modules/ai-model/ai-model-admin.controller.ts) (19), [`AiModelJobsController`](../../apps/api/src/modules/ai-model/ai-model-jobs.controller.ts) (2), [`AiModelCatalogueController`](../../apps/api/src/modules/ai-model/ai-model-catalogue.controller.ts) (5), [`AiModelDiscoveryController`](../../apps/api/src/modules/ai-model/ai-model-discovery.controller.ts) (2), [`AiModelRegistrationController`](../../apps/api/src/modules/ai-model/ai-model-registration.controller.ts) (3), [`AiServiceAdminController`](../../apps/api/src/modules/ai-service-admin/ai-service-admin.controller.ts) (10), [`TenantAllowedOriginController`](../../apps/api/src/modules/tenant-allowed-origin/tenant-allowed-origin.controller.ts) (6), [`ApiKeyController`](../../apps/api/src/modules/api-key/api-key.controller.ts) (9), [`AdminTranscriptionJobController`](../../apps/api/src/modules/streaming/admin-transcription-job.controller.ts) (4), [`AuditLogController`](../../apps/api/src/modules/audit-log/audit-log.controller.ts) (6), [`BillingAdminController`](../../apps/api/src/modules/billing/billing-admin.controller.ts) (7), [`RateCardAdminController`](../../apps/api/src/modules/billing/rate-card-admin.controller.ts) (3), [`ChangelogAdminController`](../../apps/api/src/modules/changelog/changelog-admin.controller.ts) (4), [`ComposedPromptAdminController`](../../apps/api/src/modules/prompt-inspector/composed-prompt-admin.controller.ts) (2), [`ConsentGrantController`](../../apps/api/src/modules/consent/consent.controller.ts) (3), [`ConsultationContextSchemaAdminController`](../../apps/api/src/modules/consultation-context-schema/consultation-context-schema.controller.ts) (9), [`AdminConsultationController`](../../apps/api/src/modules/consultation/admin-consultation.controller.ts) (3), [`PromptPreviewController`](../../apps/api/src/modules/prompt-inspector/prompt-preview.controller.ts) (1), [`AdminConsultationHistoryController`](../../apps/api/src/modules/consultation-history/admin-consultation-history.controller.ts) (12), [`AdminGuardrailEvaluationController`](../../apps/api/src/modules/guardrail-notice/admin-guardrail-evaluation.controller.ts) (3), [`ConsultationTelemetryController`](../../apps/api/src/modules/consultation/consultation-telemetry.controller.ts) (1), [`AdminConsultationLiveController`](../../apps/api/src/modules/consultation/admin-consultation-live.controller.ts) (3), [`DepartmentController`](../../apps/api/src/modules/department/department.controller.ts) (11), [`DnaWritingStyleAdminController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-admin.controller.ts) (9), [`DnaWritingStyleMemoryAdminController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-memory-admin.controller.ts) (6), [`DnaHouseStyleController`](../../apps/api/src/modules/dna-writing-style/house-style.controller.ts) (6), [`AdminDocumentTemplateAssignmentController`](../../apps/api/src/modules/document-template-assignment/admin-document-template-assignment.controller.ts) (6), [`DocumentTemplateAdminController`](../../apps/api/src/modules/document-template/document-template.controller.ts) (10), [`EntitlementsAdminController`](../../apps/api/src/modules/entitlements/entitlements-admin.controller.ts) (10), [`AdminFeedbackRollupController`](../../apps/api/src/modules/consultation/admin-feedback-rollup.controller.ts) (1), [`GuardrailPolicyController`](../../apps/api/src/modules/guardrail-policy/guardrail-policy.controller.ts) (13), [`GuardrailRuleTestController`](../../apps/api/src/modules/guardrail-tenant-policy/guardrail-rule-test.controller.ts) (1), [`GuardrailAvailabilityController`](../../apps/api/src/modules/guardrail-availability/guardrail-availability.controller.ts) (4), [`GuardrailMetricsController`](../../apps/api/src/modules/guardrail-policy/guardrail-metrics.controller.ts) (5), [`GuardrailModelSelectionController`](../../apps/api/src/modules/guardrail-policy/guardrail-model-selection.controller.ts) (4), [`GuardrailTenantPolicyController`](../../apps/api/src/modules/guardrail-tenant-policy/guardrail-tenant-policy.controller.ts) (2), [`HarnessAdminController`](../../apps/api/src/modules/harness-admin/harness-admin.controller.ts) (29), [`AdminHealthServicesController`](../../apps/api/src/modules/health/admin-health-services.controller.ts) (2), [`InferenceActivityController`](../../apps/api/src/modules/ai-inference-activity/ai-inference-activity.controller.ts) (4), [`AiInferenceAttemptController`](../../apps/api/src/modules/ai-inference-attempt/ai-inference-attempt.controller.ts) (1), [`InferenceEngineRegistryController`](../../apps/api/src/modules/inference-engines/inference-engine-registry.controller.ts) (5), [`InferenceEnginesController`](../../apps/api/src/modules/inference-engines/inference-engines.controller.ts) (2), [`InferenceRequestController`](../../apps/api/src/modules/ai-inference-activity/ai-inference-activity.controller.ts) (2), [`KnowledgeController`](../../apps/api/src/modules/knowledge/knowledge.controller.ts) (5), [`McpAdminController`](../../apps/api/src/modules/mcp-admin/mcp-admin.controller.ts) (5), [`ModelResidencyController`](../../apps/api/src/modules/model-residency/model-residency.controller.ts) (14), [`ModelResidencyOverviewController`](../../apps/api/src/modules/model-residency/model-residency-overview.controller.ts) (2), [`ModelResidencyHistoryController`](../../apps/api/src/modules/model-residency/model-residency-history.controller.ts) (1), [`VllmResidencyController`](../../apps/api/src/modules/model-residency/vllm-residency.controller.ts) (10), [`MonitoringController`](../../apps/api/src/modules/monitoring/monitoring.controller.ts) (4), [`NlpTaskInstructionsAdminController`](../../apps/api/src/modules/nlp-task-instructions/nlp-task-instructions-admin.controller.ts) (2), [`NotificationController`](../../apps/api/src/modules/notification/notification.controller.ts) (4), [`PlatformMetricsController`](../../apps/api/src/modules/platform-metrics/platform-metrics.controller.ts) (3), [`PromptManagementController`](../../apps/api/src/modules/prompt-management/prompt-management.controller.ts) (18), [`ProviderConnectionController`](../../apps/api/src/modules/ai-provider-connection/ai-provider-connection.controller.ts) (9), [`ProviderGovernanceController`](../../apps/api/src/modules/ai-provider-governance/ai-provider-governance.controller.ts) (3), [`PrismaStudioController`](../../apps/api/src/modules/pstudio/pstudio.controller.ts) (2), [`PrismaStudioStatusController`](../../apps/api/src/modules/pstudio/pstudio-status.controller.ts) (1), [`QueueAdminController`](../../apps/api/src/modules/queue-admin/queue-admin.controller.ts) (12), [`RateLimitAdminController`](../../apps/api/src/modules/admin-rate-limit/rate-limit-admin.controller.ts) (13), [`PoliciesController`](../../apps/api/src/modules/rbac/policies.controller.ts) (7), [`RolesController`](../../apps/api/src/modules/rbac/roles.controller.ts) (10), [`ResourceSubscriptionController`](../../apps/api/src/modules/resource-subscription/resource-subscription.controller.ts) (6), [`AiRoutingPolicyAdminController`](../../apps/api/src/modules/ai-routing-policy/ai-routing-policy-admin.controller.ts) (16), [`SchedulerAdminController`](../../apps/api/src/modules/queue-admin/scheduler-admin.controller.ts) (5), [`SecurityPolicyController`](../../apps/api/src/modules/security-policy/security-policy.controller.ts) (2), [`ServiceAccountController`](../../apps/api/src/modules/service-account/service-account.controller.ts) (7), [`ServiceReleaseAdminController`](../../apps/api/src/modules/service-release/service-release-admin.controller.ts) (3), [`GlobalSettingController`](../../apps/api/src/modules/global-setting/global-setting.controller.ts) (8), [`SettingsActionConfirmationsController`](../../apps/api/src/modules/settings-catalog/settings-action-confirmations.controller.ts) (3), [`SettingsCatalogController`](../../apps/api/src/modules/settings-catalog/settings-catalog.controller.ts) (2), [`SettingsFeaturesController`](../../apps/api/src/modules/settings-catalog/settings-features.controller.ts) (3), [`SettingsNoteParallelController`](../../apps/api/src/modules/settings-catalog/settings-note-parallel.controller.ts) (1), [`SettingsRegistryWriteController`](../../apps/api/src/modules/settings-catalog/settings-registry-write.controller.ts) (3), [`SettingsSummaryTriggerController`](../../apps/api/src/modules/settings-catalog/settings-summary-trigger.controller.ts) (3), [`TenantCheckpointPlatformController`](../../apps/api/src/modules/tenant-checkpoint/tenant-checkpoint-platform.controller.ts) (7), [`TenantFrontendConfigAdminController`](../../apps/api/src/modules/tenant-frontend-config/tenant-frontend-config-admin.controller.ts) (2), [`TenantIdpConfigAdminController`](../../apps/api/src/modules/tenant-idp-config/tenant-idp-config-admin.controller.ts) (8), [`TenantController`](../../apps/api/src/modules/tenant/tenant.controller.ts) (15), [`TenantReferenceSetController`](../../apps/api/src/modules/tenant/tenant-reference-set.controller.ts) (1), [`TenantProvisionController`](../../apps/api/src/modules/tenant/tenant-provision.controller.ts) (1), [`TenantCheckpointController`](../../apps/api/src/modules/tenant-checkpoint/tenant-checkpoint.controller.ts) (12), [`ProviderSpendCapAdminController`](../../apps/api/src/modules/provider-spend-cap/provider-spend-cap-admin.controller.ts) (5), [`TenantBucketController`](../../apps/api/src/modules/tenant-bucket/tenant-bucket.controller.ts) (13), [`TenantStorageConfigAdminController`](../../apps/api/src/modules/tenant-storage-config/tenant-storage-config-admin.controller.ts) (6), [`StorageAccessKeyController`](../../apps/api/src/modules/storage-access-key/storage-access-key.controller.ts) (3), [`TextGenerationAdminController`](../../apps/api/src/modules/streaming/text-generation-admin.controller.ts) (2), [`AdminUsageController`](../../apps/api/src/modules/admin-usage/admin-usage.controller.ts) (6), [`UserController`](../../apps/api/src/modules/user/user.controller.ts) (21), [`UserDepartmentsController`](../../apps/api/src/modules/user/controllers/user-departments.controller.ts) (4), [`AdminImpersonationController`](../../apps/api/src/modules/auth/admin-impersonation.controller.ts) (1), [`WebhookController`](../../apps/api/src/modules/webhook/webhook.controller.ts) (7), [`WorkflowAssignmentController`](../../apps/api/src/modules/workflow-assignment/workflow-assignment.controller.ts) (6), [`WorkflowDefinitionController`](../../apps/api/src/modules/workflow-definition/workflow-definition.controller.ts) (22), [`WorkflowSandboxRunController`](../../apps/api/src/modules/workflow-sandbox-run/workflow-sandbox-run.controller.ts) (4), [`WorkflowInvariantRuleController`](../../apps/api/src/modules/workflow-invariant-rule/workflow-invariant-rule.controller.ts) (5), [`WorkflowNodeController`](../../apps/api/src/modules/workflow-node/workflow-node.controller.ts) (1), [`WorkflowRunController`](../../apps/api/src/modules/workflow-run/workflow-run.controller.ts) (5), [`WorkflowRunTraceController`](../../apps/api/src/modules/workflows/workflow-run-trace.controller.ts) (1), [`WorkflowTestFixtureController`](../../apps/api/src/modules/workflow-test-fixture/workflow-test-fixture.controller.ts) (5)

### BUSINESS

Everything else — the clinician / integration plane (JWT, and API key where the route declares scopes), including mixed controllers such as `AuthController`.

_40 controllers · 227 routes_

[`AgentController`](../../apps/api/src/modules/agent/agent.controller.ts) (11), [`TranscriptionJobController`](../../apps/api/src/modules/streaming/transcription-job.controller.ts) (19), [`AuthController`](../../apps/api/src/modules/auth/auth.controller.ts) (8), [`ChangelogController`](../../apps/api/src/modules/changelog/changelog.controller.ts) (3), [`ConsultationController`](../../apps/api/src/modules/consultation/consultation.controller.ts) (65), [`ConsultationAttachmentController`](../../apps/api/src/modules/consultation/consultation-attachment.controller.ts) (5), [`ConsultationHistoryController`](../../apps/api/src/modules/consultation-history/consultation-history.controller.ts) (4), [`ConsultationLifecycleEventsController`](../../apps/api/src/modules/consultation/consultation-lifecycle-events.controller.ts) (1), [`ConsultationFeedbackController`](../../apps/api/src/modules/consultation/consultation-feedback.controller.ts) (3), [`GuardrailNoticeController`](../../apps/api/src/modules/guardrail-notice/guardrail-notice.controller.ts) (3), [`ConsultationWorkflowRunsController`](../../apps/api/src/modules/workflows/consultation-workflow-runs.controller.ts) (2), [`ConsultationJobController`](../../apps/api/src/modules/consultation/consultation-job.controller.ts) (3), [`DnaWritingStyleController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style.controller.ts) (14), [`DnaWritingStyleIngestController`](../../apps/api/src/modules/dna-writing-style/dna-writing-style-ingest.controller.ts) (2), [`MediaController`](../../apps/api/src/modules/media/media.controller.ts) (2), [`NotificationInboxController`](../../apps/api/src/modules/notification/notification-inbox.controller.ts) (6), [`PromptTemplateController`](../../apps/api/src/modules/prompt-management/prompt-template.controller.ts) (5), [`SafetyCheckController`](../../apps/api/src/modules/ai-inference/safety-check.controller.ts) (1), [`SpeechProxyController`](../../apps/api/src/modules/speech/speech-proxy.controller.ts) (2), [`StorageController`](../../apps/api/src/modules/storage/storage.controller.ts) (10), [`TelemetryController`](../../apps/api/src/modules/telemetry/telemetry.controller.ts) (2), [`MyTenantController`](../../apps/api/src/modules/tenant/my-tenant.controller.ts) (3), [`MyUsageController`](../../apps/api/src/modules/admin-usage/my-usage.controller.ts) (4), [`MyEntitlementsController`](../../apps/api/src/modules/entitlements/my-entitlements.controller.ts) (1), [`MyBillingController`](../../apps/api/src/modules/billing/my-billing.controller.ts) (3), [`MySpendCapsController`](../../apps/api/src/modules/provider-spend-cap/my-spend-caps.controller.ts) (1), [`MyTenantContextSchemaController`](../../apps/api/src/modules/consultation-context-schema/consultation-context-schema.controller.ts) (1), [`MyTenantDocumentTemplateController`](../../apps/api/src/modules/document-template/document-template.controller.ts) (1), [`MyTenantDocumentTemplatesController`](../../apps/api/src/modules/document-template/document-template.controller.ts) (1), [`AiInferenceController`](../../apps/api/src/modules/ai-inference/ai-inference.controller.ts) (4), [`TextProxyController`](../../apps/api/src/modules/streaming/text-proxy.controller.ts) (7), [`UserRolesController`](../../apps/api/src/modules/user/controllers/user-roles.controller.ts) (1), [`UserPermissionCheckController`](../../apps/api/src/modules/rbac/permission-check.controller.ts) (2), [`UserDepartmentsMeController`](../../apps/api/src/modules/user/controllers/user-departments-me.controller.ts) (1), [`DocumentTemplatePreferenceController`](../../apps/api/src/modules/document-template-preference/document-template-preference.controller.ts) (4), [`PermissionCheckController`](../../apps/api/src/modules/rbac/permission-check.controller.ts) (1), [`UserPreferencesController`](../../apps/api/src/modules/user/controllers/user-preferences.controller.ts) (2), [`UserSettingsController`](../../apps/api/src/modules/user/controllers/user-settings.controller.ts) (2), [`VoiceProfileController`](../../apps/api/src/modules/voice-profile/voice-profile.controller.ts) (6), [`WorkflowsController`](../../apps/api/src/modules/workflows/workflows.controller.ts) (11)


## Super-admin carve-outs

Whether an admin route is super-admin-only cannot be read from its decorators: CASL expresses `action + subject`, not "super admins only" or "the row's owner only". Those gates are enforced in the service (`isSuperAdmin` in [`tenant-guards.ts`](../../packages/applications/src/common/tenant-guards.ts)) and every such handler carries an `// AUTH-NOTE:` marker. Find them with `rg -n "AUTH-NOTE:" apps/api/src`; the inventory's Notes column flags each controller that has one. The rules behind them are in [development-patterns-and-standards.md](./development-patterns-and-standards.md#61-multi-tenancy-enforcement-points).
