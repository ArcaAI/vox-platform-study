/** Generated from apps/api/route-manifest.json by `pnpm --filter @arcaai/mcp catalog:generate`. Do not edit. */
import type { HopeAction } from './types.js';

export const HOPE_ACTIONS: readonly HopeAction[] = [
  {
    "id": "delete_admin_agent_assignments_id",
    "method": "DELETE",
    "path": "/api/v1/admin/agent-assignments/{id}",
    "controller": "AgentAssignmentAdminController",
    "handler": "remove",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_agents_id",
    "method": "DELETE",
    "path": "/api/v1/admin/agents/{id}",
    "controller": "AgentAdminController",
    "handler": "remove",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_ai_models_id",
    "method": "DELETE",
    "path": "/api/v1/admin/ai-models/{id}",
    "controller": "AiModelAdminController",
    "handler": "delete",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_allowed_origins_id",
    "method": "DELETE",
    "path": "/api/v1/admin/allowed-origins/{id}",
    "controller": "TenantAllowedOriginController",
    "handler": "deleteById",
    "area": "allowed-origin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:allowed-origin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantAllowedOrigin"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_api_keys_id",
    "method": "DELETE",
    "path": "/api/v1/admin/api-keys/{id}",
    "controller": "ApiKeyController",
    "handler": "delete",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "delete:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_consultation_context_schemas_id",
    "method": "DELETE",
    "path": "/api/v1/admin/consultation-context-schemas/{id}",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "deleteById",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_departments_id",
    "method": "DELETE",
    "path": "/api/v1/admin/departments/{id}",
    "controller": "DepartmentController",
    "handler": "delete",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_dna_writing_styles_doctor_doctorid",
    "method": "DELETE",
    "path": "/api/v1/admin/dna-writing-styles/doctor/{doctorId}",
    "controller": "DnaWritingStyleAdminController",
    "handler": "resetDoctorProfile",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_dna_writing_styles_house_styles_id",
    "method": "DELETE",
    "path": "/api/v1/admin/dna-writing-styles/house-styles/{id}",
    "controller": "DnaHouseStyleController",
    "handler": "remove",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:DnaHouseStyle"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_dna_writing_styles_memory_id",
    "method": "DELETE",
    "path": "/api/v1/admin/dna-writing-styles/memory/{id}",
    "controller": "DnaWritingStyleMemoryAdminController",
    "handler": "deleteMemory",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_document_template_assignments_id",
    "method": "DELETE",
    "path": "/api/v1/admin/document-template-assignments/{id}",
    "controller": "AdminDocumentTemplateAssignmentController",
    "handler": "remove",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:DocumentTemplateAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_document_templates_id",
    "method": "DELETE",
    "path": "/api/v1/admin/document-templates/{id}",
    "controller": "DocumentTemplateAdminController",
    "handler": "deleteById",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_entitlements_tenants_tenantid_override",
    "method": "DELETE",
    "path": "/api/v1/admin/entitlements/tenants/{tenantId}/override",
    "controller": "EntitlementsAdminController",
    "handler": "clearOverride",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_knowledge_documents_id",
    "method": "DELETE",
    "path": "/api/v1/admin/knowledge/documents/{id}",
    "controller": "KnowledgeController",
    "handler": "deleteById",
    "area": "knowledge",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:knowledge:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:KnowledgeDocument"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_mcp_servers_id",
    "method": "DELETE",
    "path": "/api/v1/admin/mcp-servers/{id}",
    "controller": "McpAdminController",
    "handler": "remove",
    "area": "mcp-server",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:mcp-server:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:McpServer"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_model_residency_policies_id",
    "method": "DELETE",
    "path": "/api/v1/admin/model-residency/policies/{id}",
    "controller": "ModelResidencyController",
    "handler": "deletePolicy",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_model_residency_vllm_pools_pool",
    "method": "DELETE",
    "path": "/api/v1/admin/model-residency/vllm/pools/{pool}",
    "controller": "VllmResidencyController",
    "handler": "deletePool",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_notifications_id",
    "method": "DELETE",
    "path": "/api/v1/admin/notifications/{id}",
    "controller": "NotificationController",
    "handler": "delete",
    "area": "notification",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:notification:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Notification"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_prompt_templates_id",
    "method": "DELETE",
    "path": "/api/v1/admin/prompt-templates/{id}",
    "controller": "PromptManagementController",
    "handler": "remove",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "delete:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_providers_service_slug",
    "method": "DELETE",
    "path": "/api/v1/admin/providers/{service}/{slug}",
    "controller": "ProviderConnectionController",
    "handler": "remove",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_queues_queuename_jobs_jobid",
    "method": "DELETE",
    "path": "/api/v1/admin/queues/{queueName}/jobs/{jobId}",
    "controller": "QueueAdminController",
    "handler": "removeJob",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_rate_limit_rules_id",
    "method": "DELETE",
    "path": "/api/v1/admin/rate-limit/rules/{id}",
    "controller": "RateLimitAdminController",
    "handler": "deleteRule",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_rbac_policies_id",
    "method": "DELETE",
    "path": "/api/v1/admin/rbac/policies/{id}",
    "controller": "PoliciesController",
    "handler": "remove",
    "area": "rbac-policy",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rbac-policy:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Policy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_rbac_roles_id",
    "method": "DELETE",
    "path": "/api/v1/admin/rbac/roles/{id}",
    "controller": "RolesController",
    "handler": "remove",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "delete:Role",
      "manage:Role"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "delete_admin_rbac_roles_roleid_policies_policyid",
    "method": "DELETE",
    "path": "/api/v1/admin/rbac/roles/{roleId}/policies/{policyId}",
    "controller": "RolesController",
    "handler": "removePolicy",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:RolePolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_resource_subscriptions_id",
    "method": "DELETE",
    "path": "/api/v1/admin/resource-subscriptions/{id}",
    "controller": "ResourceSubscriptionController",
    "handler": "delete",
    "area": "resource-subscription",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:resource-subscription:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ResourceSubscription"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_settings_id",
    "method": "DELETE",
    "path": "/api/v1/admin/settings/{id}",
    "controller": "GlobalSettingController",
    "handler": "delete",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "delete:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_settings_registry_key",
    "method": "DELETE",
    "path": "/api/v1/admin/settings/registry/{key}",
    "controller": "SettingsRegistryWriteController",
    "handler": "resetSetting",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_settings_summary_trigger",
    "method": "DELETE",
    "path": "/api/v1/admin/settings/summary-trigger",
    "controller": "SettingsSummaryTriggerController",
    "handler": "resetSetting",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting",
      "manage:Agent",
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "delete_admin_tenant_idp_config_id",
    "method": "DELETE",
    "path": "/api/v1/admin/tenant-idp-config/{id}",
    "controller": "TenantIdpConfigAdminController",
    "handler": "remove",
    "area": "tenant-idp-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-idp-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantIdentityProvider"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_tenants_id",
    "method": "DELETE",
    "path": "/api/v1/admin/tenants/{id}",
    "controller": "TenantController",
    "handler": "delete",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_tenants_storage_buckets_id",
    "method": "DELETE",
    "path": "/api/v1/admin/tenants/storage/buckets/{id}",
    "controller": "TenantBucketController",
    "handler": "deleteBucket",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "delete:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_tenants_storage_buckets_id_objects",
    "method": "DELETE",
    "path": "/api/v1/admin/tenants/storage/buckets/{id}/objects",
    "controller": "TenantBucketController",
    "handler": "deleteObject",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "delete:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_tenants_storage_config_id",
    "method": "DELETE",
    "path": "/api/v1/admin/tenants/storage/config/{id}",
    "controller": "TenantStorageConfigAdminController",
    "handler": "deleteConfig",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "delete:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_tenants_storage_keys_id",
    "method": "DELETE",
    "path": "/api/v1/admin/tenants/storage/keys/{id}",
    "controller": "StorageAccessKeyController",
    "handler": "revokeKey",
    "area": "storage-key",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:storage-key:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "delete:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_tenants_tenantid_spend_caps_capid",
    "method": "DELETE",
    "path": "/api/v1/admin/tenants/{tenantId}/spend-caps/{capId}",
    "controller": "ProviderSpendCapAdminController",
    "handler": "remove",
    "area": "entitlement",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ProviderSpendCap"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_users_bulk",
    "method": "DELETE",
    "path": "/api/v1/admin/users/bulk",
    "controller": "UserController",
    "handler": "bulkDelete",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_users_id",
    "method": "DELETE",
    "path": "/api/v1/admin/users/{id}",
    "controller": "UserController",
    "handler": "delete",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_users_id_departments_assignmentid",
    "method": "DELETE",
    "path": "/api/v1/admin/users/{id}/departments/{assignmentId}",
    "controller": "UserDepartmentsController",
    "handler": "unassign",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_users_id_roles_assignmentid",
    "method": "DELETE",
    "path": "/api/v1/admin/users/{id}/roles/{assignmentId}",
    "controller": "UserController",
    "handler": "removeRole",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_webhooks_id",
    "method": "DELETE",
    "path": "/api/v1/admin/webhooks/{id}",
    "controller": "WebhookController",
    "handler": "delete",
    "area": "webhook",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:webhook:event:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Webhook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_workflow_assignments_id",
    "method": "DELETE",
    "path": "/api/v1/admin/workflow-assignments/{id}",
    "controller": "WorkflowAssignmentController",
    "handler": "remove",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:WorkflowAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_workflow_definitions_id",
    "method": "DELETE",
    "path": "/api/v1/admin/workflow-definitions/{id}",
    "controller": "WorkflowDefinitionController",
    "handler": "delete",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_admin_workflow_test_fixtures_id",
    "method": "DELETE",
    "path": "/api/v1/admin/workflow-test-fixtures/{id}",
    "controller": "WorkflowTestFixtureController",
    "handler": "delete",
    "area": "workflow-test-fixture",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-test-fixture:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowTestFixture"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_consultations_id_context_contextid",
    "method": "DELETE",
    "path": "/api/v1/consultations/{id}/context/{contextId}",
    "controller": "ConsultationController",
    "handler": "deleteContext",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "delete_consultations_id_highlights_highlightid",
    "method": "DELETE",
    "path": "/api/v1/consultations/{id}/highlights/{highlightId}",
    "controller": "ConsultationController",
    "handler": "deleteHighlight",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "delete_consultations_id_summary_contextitemid_tags_tagid",
    "method": "DELETE",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/tags/{tagId}",
    "controller": "ConsultationController",
    "handler": "deleteSummaryTag",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "delete_prompt_templates_id",
    "method": "DELETE",
    "path": "/api/v1/prompt-templates/{id}",
    "controller": "PromptTemplateController",
    "handler": "deletePersonal",
    "area": "prompt",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "prompt:template:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_storage_buckets_name",
    "method": "DELETE",
    "path": "/api/v1/storage/buckets/{name}",
    "controller": "StorageController",
    "handler": "deleteBucket",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "delete:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_storage_buckets_name_files_key",
    "method": "DELETE",
    "path": "/api/v1/storage/buckets/{name}/files/{key}",
    "controller": "StorageController",
    "handler": "deleteFile",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "delete:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "delete_users_me_document_template_assignments_visittypekey",
    "method": "DELETE",
    "path": "/api/v1/users/me/document-template-assignments/{visitTypeKey}",
    "controller": "DocumentTemplatePreferenceController",
    "handler": "remove",
    "area": "document-template",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:document-template:preference:write"
    ],
    "apiKeyScopes": [
      "document-template:preference:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agent_assignments",
    "method": "GET",
    "path": "/api/v1/admin/agent-assignments",
    "controller": "AgentAssignmentAdminController",
    "handler": "fetchAll",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agent_assignments_id",
    "method": "GET",
    "path": "/api/v1/admin/agent-assignments/{id}",
    "controller": "AgentAssignmentAdminController",
    "handler": "fetchById",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agent_promotions",
    "method": "GET",
    "path": "/api/v1/admin/agent-promotions",
    "controller": "AgentPromotionController",
    "handler": "list",
    "area": "agent-promotion",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-promotion:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agent_promotions_id",
    "method": "GET",
    "path": "/api/v1/admin/agent-promotions/{id}",
    "controller": "AgentPromotionController",
    "handler": "getById",
    "area": "agent-promotion",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-promotion:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agent_trajectory_metrics_generation",
    "method": "GET",
    "path": "/api/v1/admin/agent-trajectory/metrics/generation",
    "controller": "AgentTrajectoryController",
    "handler": "aggregateGenerationStats",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agent_trajectory_sessions",
    "method": "GET",
    "path": "/api/v1/admin/agent-trajectory/sessions",
    "controller": "AgentTrajectoryController",
    "handler": "listSessions",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agent_trajectory_sessions_sessionid_steps",
    "method": "GET",
    "path": "/api/v1/admin/agent-trajectory/sessions/{sessionId}/steps",
    "controller": "AgentTrajectoryController",
    "handler": "listSteps",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agentic_instructions",
    "method": "GET",
    "path": "/api/v1/admin/agentic/instructions",
    "controller": "AgenticAdminController",
    "handler": "getInstructions",
    "area": "agentic",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agentic:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents",
    "method": "GET",
    "path": "/api/v1/admin/agents",
    "controller": "AgentAdminController",
    "handler": "fetchAll",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents_id",
    "method": "GET",
    "path": "/api/v1/admin/agents/{id}",
    "controller": "AgentAdminController",
    "handler": "fetchById",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents_id_versions",
    "method": "GET",
    "path": "/api/v1/admin/agents/{id}/versions",
    "controller": "AgentAdminController",
    "handler": "fetchVersions",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents_lineages",
    "method": "GET",
    "path": "/api/v1/admin/agents/lineages",
    "controller": "AgentAdminController",
    "handler": "fetchLineages",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents_slug_export",
    "method": "GET",
    "path": "/api/v1/admin/agents/{slug}/export",
    "controller": "AgentAdminController",
    "handler": "exportBySlug",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents_slug_runs",
    "method": "GET",
    "path": "/api/v1/admin/agents/{slug}/runs",
    "controller": "AgentRunHistoryController",
    "handler": "list",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents_slug_runs_runid",
    "method": "GET",
    "path": "/api/v1/admin/agents/{slug}/runs/{runId}",
    "controller": "AgentRunHistoryController",
    "handler": "get",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents_slug_versions_versionnumber_usage",
    "method": "GET",
    "path": "/api/v1/admin/agents/{slug}/versions/{versionNumber}/usage",
    "controller": "AgentAdminController",
    "handler": "fetchVersionUsage",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_agents_tags",
    "method": "GET",
    "path": "/api/v1/admin/agents/tags",
    "controller": "AgentAdminController",
    "handler": "listTags",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models",
    "method": "GET",
    "path": "/api/v1/admin/ai-models",
    "controller": "AiModelAdminController",
    "handler": "fetchAll",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_access",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/access",
    "controller": "AiModelCatalogueController",
    "handler": "access",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage",
      "svc:admin:ai-model:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_catalogue",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/catalogue",
    "controller": "AiModelCatalogueController",
    "handler": "catalogue",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage",
      "svc:admin:ai-model:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_discovery",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/discovery",
    "controller": "AiModelDiscoveryController",
    "handler": "discover",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_hub_preview",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/hub/preview",
    "controller": "AiModelAdminController",
    "handler": "previewHub",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_id",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/{id}",
    "controller": "AiModelAdminController",
    "handler": "fetchById",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_id_download",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/{id}/download",
    "controller": "AiModelAdminController",
    "handler": "getDownloadStatus",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_id_usage",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/{id}/usage",
    "controller": "AiModelAdminController",
    "handler": "getUsage",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_inventory",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/inventory",
    "controller": "AiModelAdminController",
    "handler": "lastInventory",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_jobs",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/jobs",
    "controller": "AiModelJobsController",
    "handler": "listJobs",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_list",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/list",
    "controller": "AiModelAdminController",
    "handler": "list",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_local_preview",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/local/preview",
    "controller": "AiModelRegistrationController",
    "handler": "previewLocal",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_opt_outs",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/opt-outs",
    "controller": "AiModelCatalogueController",
    "handler": "listOptOuts",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage",
      "svc:admin:ai-model:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_registry",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/registry",
    "controller": "AiModelCatalogueController",
    "handler": "registry",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage",
      "svc:admin:ai-model:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_models_slug_slug",
    "method": "GET",
    "path": "/api/v1/admin/ai-models/slug/{slug}",
    "controller": "AiModelAdminController",
    "handler": "fetchBySlug",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_guardrail_config",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/guardrail/config",
    "controller": "AiServiceAdminController",
    "handler": "guardrailConfig",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_guardrail_status",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/guardrail/status",
    "controller": "AiServiceAdminController",
    "handler": "guardrailStatus",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_hope_services",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/hope-services",
    "controller": "AiServiceAdminController",
    "handler": "hopeServices",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_mlflow_experiments",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/mlflow/experiments",
    "controller": "AiServiceAdminController",
    "handler": "mlflowExperiments",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_mlflow_model_versions",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/mlflow/model-versions",
    "controller": "AiServiceAdminController",
    "handler": "mlflowModelVersions",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_mlflow_registered_models",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/mlflow/registered-models",
    "controller": "AiServiceAdminController",
    "handler": "mlflowRegisteredModels",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_mlflow_status",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/mlflow/status",
    "controller": "AiServiceAdminController",
    "handler": "mlflowStatus",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_nlp_status",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/nlp/status",
    "controller": "AiServiceAdminController",
    "handler": "nlpStatus",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_ai_services_readiness",
    "method": "GET",
    "path": "/api/v1/admin/ai-services/readiness",
    "controller": "AiServiceAdminController",
    "handler": "readiness",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_allowed_origins",
    "method": "GET",
    "path": "/api/v1/admin/allowed-origins",
    "controller": "TenantAllowedOriginController",
    "handler": "getAll",
    "area": "allowed-origin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:allowed-origin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantAllowedOrigin"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_allowed_origins_id",
    "method": "GET",
    "path": "/api/v1/admin/allowed-origins/{id}",
    "controller": "TenantAllowedOriginController",
    "handler": "getById",
    "area": "allowed-origin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:allowed-origin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantAllowedOrigin"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_allowed_origins_posture",
    "method": "GET",
    "path": "/api/v1/admin/allowed-origins/posture",
    "controller": "TenantAllowedOriginController",
    "handler": "getPosture",
    "area": "allowed-origin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:allowed-origin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantAllowedOrigin"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_api_keys",
    "method": "GET",
    "path": "/api/v1/admin/api-keys",
    "controller": "ApiKeyController",
    "handler": "fetchAll",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:read",
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_api_keys_id",
    "method": "GET",
    "path": "/api/v1/admin/api-keys/{id}",
    "controller": "ApiKeyController",
    "handler": "fetchById",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:read",
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_api_keys_id_usage",
    "method": "GET",
    "path": "/api/v1/admin/api-keys/{id}/usage",
    "controller": "ApiKeyController",
    "handler": "getUsage",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:read",
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_api_keys_scopes",
    "method": "GET",
    "path": "/api/v1/admin/api-keys/scopes",
    "controller": "ApiKeyController",
    "handler": "getAvailableScopes",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:read",
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audio_transcription_jobs",
    "method": "GET",
    "path": "/api/v1/admin/audio/transcription-jobs",
    "controller": "AdminTranscriptionJobController",
    "handler": "list",
    "area": "transcription-job",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:transcription-job:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:TranscriptionJob"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audio_transcription_jobs_id_detail",
    "method": "GET",
    "path": "/api/v1/admin/audio/transcription-jobs/{id}/detail",
    "controller": "AdminTranscriptionJobController",
    "handler": "getDetail",
    "area": "transcription-job",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:transcription-job:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:TranscriptionJob"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audio_transcription_jobs_stats",
    "method": "GET",
    "path": "/api/v1/admin/audio/transcription-jobs/stats",
    "controller": "AdminTranscriptionJobController",
    "handler": "getStats",
    "area": "transcription-job",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:transcription-job:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:TranscriptionJob"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audio_transcription_jobs_status_status",
    "method": "GET",
    "path": "/api/v1/admin/audio/transcription-jobs/status/{status}",
    "controller": "AdminTranscriptionJobController",
    "handler": "getByStatus",
    "area": "transcription-job",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:transcription-job:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:TranscriptionJob"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audit_logs",
    "method": "GET",
    "path": "/api/v1/admin/audit-logs",
    "controller": "AuditLogController",
    "handler": "fetchAll",
    "area": "audit",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:audit:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AuditLog"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audit_logs_cursor",
    "method": "GET",
    "path": "/api/v1/admin/audit-logs/cursor",
    "controller": "AuditLogController",
    "handler": "fetchByCursor",
    "area": "audit",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:audit:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AuditLog"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audit_logs_export",
    "method": "GET",
    "path": "/api/v1/admin/audit-logs/export",
    "controller": "AuditLogController",
    "handler": "exportCsv",
    "area": "audit",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:audit:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AuditLog"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audit_logs_id",
    "method": "GET",
    "path": "/api/v1/admin/audit-logs/{id}",
    "controller": "AuditLogController",
    "handler": "fetchById",
    "area": "audit",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:audit:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AuditLog"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audit_logs_resource_resourcetype_resourceid",
    "method": "GET",
    "path": "/api/v1/admin/audit-logs/resource/{resourceType}/{resourceId}",
    "controller": "AuditLogController",
    "handler": "fetchByResource",
    "area": "audit",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:audit:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AuditLog"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_audit_logs_user_userid",
    "method": "GET",
    "path": "/api/v1/admin/audit-logs/user/{userId}",
    "controller": "AuditLogController",
    "handler": "fetchByUser",
    "area": "audit",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:audit:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AuditLog"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_billing_invoices",
    "method": "GET",
    "path": "/api/v1/admin/billing/invoices",
    "controller": "BillingAdminController",
    "handler": "list",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:BillingInvoice"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_billing_invoices_id",
    "method": "GET",
    "path": "/api/v1/admin/billing/invoices/{id}",
    "controller": "BillingAdminController",
    "handler": "get",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:BillingInvoice"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_billing_invoices_spend_status",
    "method": "GET",
    "path": "/api/v1/admin/billing/invoices/spend-status",
    "controller": "BillingAdminController",
    "handler": "spendStatus",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:BillingInvoice"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_billing_rate_card",
    "method": "GET",
    "path": "/api/v1/admin/billing/rate-card",
    "controller": "RateCardAdminController",
    "handler": "list",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:AiPriceBook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_changelog_id",
    "method": "GET",
    "path": "/api/v1/admin/changelog/{id}",
    "controller": "ChangelogAdminController",
    "handler": "get",
    "area": "changelog",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:changelog:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ChangelogEntry"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_composed_prompts",
    "method": "GET",
    "path": "/api/v1/admin/composed-prompts",
    "controller": "ComposedPromptAdminController",
    "handler": "list",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_composed_prompts_id",
    "method": "GET",
    "path": "/api/v1/admin/composed-prompts/{id}",
    "controller": "ComposedPromptAdminController",
    "handler": "getById",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultation_context_schemas",
    "method": "GET",
    "path": "/api/v1/admin/consultation-context-schemas",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "list",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultation_context_schemas_id",
    "method": "GET",
    "path": "/api/v1/admin/consultation-context-schemas/{id}",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "getById",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultation_context_schemas_id_usages",
    "method": "GET",
    "path": "/api/v1/admin/consultation-context-schemas/{id}/usages",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "usages",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultation_context_schemas_id_versions",
    "method": "GET",
    "path": "/api/v1/admin/consultation-context-schemas/{id}/versions",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "listVersions",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations",
    "method": "GET",
    "path": "/api/v1/admin/consultations",
    "controller": "AdminConsultationController",
    "handler": "list",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_aggregate",
    "method": "GET",
    "path": "/api/v1/admin/consultations/aggregate",
    "controller": "AdminConsultationController",
    "handler": "aggregate",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}",
    "controller": "AdminConsultationController",
    "handler": "getById",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_activity",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/activity",
    "controller": "AdminConsultationHistoryController",
    "handler": "getActivity",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_guardrail_evaluations",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/guardrail-evaluations",
    "controller": "AdminGuardrailEvaluationController",
    "handler": "list",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_guardrail_evaluations_evaluationid_withheld",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/guardrail-evaluations/{evaluationId}/withheld",
    "controller": "AdminGuardrailEvaluationController",
    "handler": "withheld",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_guardrail_notices",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/guardrail-notices",
    "controller": "AdminGuardrailEvaluationController",
    "handler": "notices",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_items_itemid_runs",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/items/{itemId}/runs",
    "controller": "AdminConsultationHistoryController",
    "handler": "listRuns",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_items_itemid_versions",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/items/{itemId}/versions",
    "controller": "AdminConsultationHistoryController",
    "handler": "listVersions",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_items_itemid_versions_n",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/items/{itemId}/versions/{n}",
    "controller": "AdminConsultationHistoryController",
    "handler": "getVersion",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_items_itemid_versions_n_diff",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/items/{itemId}/versions/{n}/diff",
    "controller": "AdminConsultationHistoryController",
    "handler": "diff",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_notes_noteid_coverage_gaps",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/notes/{noteId}/coverage-gaps",
    "controller": "AdminConsultationHistoryController",
    "handler": "getNoteCoverageGaps",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_consultations_id_telemetry",
    "method": "GET",
    "path": "/api/v1/admin/consultations/{id}/telemetry",
    "controller": "ConsultationTelemetryController",
    "handler": "getTelemetry",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_departments",
    "method": "GET",
    "path": "/api/v1/admin/departments",
    "controller": "DepartmentController",
    "handler": "fetchAll",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_departments_code_code",
    "method": "GET",
    "path": "/api/v1/admin/departments/code/{code}",
    "controller": "DepartmentController",
    "handler": "fetchByCode",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_departments_id",
    "method": "GET",
    "path": "/api/v1/admin/departments/{id}",
    "controller": "DepartmentController",
    "handler": "fetchById",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_departments_id_children",
    "method": "GET",
    "path": "/api/v1/admin/departments/{id}/children",
    "controller": "DepartmentController",
    "handler": "fetchChildren",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_departments_id_users",
    "method": "GET",
    "path": "/api/v1/admin/departments/{id}/users",
    "controller": "DepartmentController",
    "handler": "fetchUsers",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_departments_roots",
    "method": "GET",
    "path": "/api/v1/admin/departments/roots",
    "controller": "DepartmentController",
    "handler": "fetchRoots",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles",
    "controller": "DnaWritingStyleAdminController",
    "handler": "list",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_dashboard",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/dashboard",
    "controller": "DnaWritingStyleAdminController",
    "handler": "getDashboard",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_doctor_doctorid",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/doctor/{doctorId}",
    "controller": "DnaWritingStyleAdminController",
    "handler": "getReportForDoctor",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_house_styles",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/house-styles",
    "controller": "DnaHouseStyleController",
    "handler": "list",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaHouseStyle"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_house_styles_id",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/house-styles/{id}",
    "controller": "DnaHouseStyleController",
    "handler": "getById",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaHouseStyle"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_jobs_jobid",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/jobs/{jobId}",
    "controller": "DnaWritingStyleAdminController",
    "handler": "getJobStatus",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_memory",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/memory",
    "controller": "DnaWritingStyleMemoryAdminController",
    "handler": "listMemory",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_memory_summary",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/memory/summary",
    "controller": "DnaWritingStyleMemoryAdminController",
    "handler": "getMemorySummary",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_reportid_versions",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/{reportId}/versions",
    "controller": "DnaWritingStyleAdminController",
    "handler": "getVersions",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_dna_writing_styles_schedule",
    "method": "GET",
    "path": "/api/v1/admin/dna-writing-styles/schedule",
    "controller": "DnaWritingStyleMemoryAdminController",
    "handler": "getSchedule",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_document_template_assignments",
    "method": "GET",
    "path": "/api/v1/admin/document-template-assignments",
    "controller": "AdminDocumentTemplateAssignmentController",
    "handler": "list",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplateAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_document_template_assignments_id",
    "method": "GET",
    "path": "/api/v1/admin/document-template-assignments/{id}",
    "controller": "AdminDocumentTemplateAssignmentController",
    "handler": "fetchById",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplateAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_document_template_assignments_resolve",
    "method": "GET",
    "path": "/api/v1/admin/document-template-assignments/resolve",
    "controller": "AdminDocumentTemplateAssignmentController",
    "handler": "resolve",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplateAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_document_templates",
    "method": "GET",
    "path": "/api/v1/admin/document-templates",
    "controller": "DocumentTemplateAdminController",
    "handler": "list",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_document_templates_id",
    "method": "GET",
    "path": "/api/v1/admin/document-templates/{id}",
    "controller": "DocumentTemplateAdminController",
    "handler": "getById",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_document_templates_id_usage",
    "method": "GET",
    "path": "/api/v1/admin/document-templates/{id}/usage",
    "controller": "DocumentTemplateAdminController",
    "handler": "getUsage",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_document_templates_id_versions",
    "method": "GET",
    "path": "/api/v1/admin/document-templates/{id}/versions",
    "controller": "DocumentTemplateAdminController",
    "handler": "listVersions",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_entitlements_enabled",
    "method": "GET",
    "path": "/api/v1/admin/entitlements/enabled",
    "controller": "EntitlementsAdminController",
    "handler": "getEnabled",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_entitlements_plans",
    "method": "GET",
    "path": "/api/v1/admin/entitlements/plans",
    "controller": "EntitlementsAdminController",
    "handler": "listPlans",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_entitlements_plans_plan",
    "method": "GET",
    "path": "/api/v1/admin/entitlements/plans/{plan}",
    "controller": "EntitlementsAdminController",
    "handler": "getPlan",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_entitlements_tenants_tenantid",
    "method": "GET",
    "path": "/api/v1/admin/entitlements/tenants/{tenantId}",
    "controller": "EntitlementsAdminController",
    "handler": "getTenantSnapshot",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_entitlements_tenants_tenantid_override",
    "method": "GET",
    "path": "/api/v1/admin/entitlements/tenants/{tenantId}/override",
    "controller": "EntitlementsAdminController",
    "handler": "getOverride",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_feedback_rollups",
    "method": "GET",
    "path": "/api/v1/admin/feedback/rollups",
    "controller": "AdminFeedbackRollupController",
    "handler": "rollups",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_judge_lanes",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/judge-lanes",
    "controller": "GuardrailPolicyController",
    "handler": "lanes",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_judge_models_modelid_judge_meta",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/judge-models/{modelId}/judge-meta",
    "controller": "GuardrailPolicyController",
    "handler": "getJudgeMeta",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_metrics_activity",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/metrics/activity",
    "controller": "GuardrailMetricsController",
    "handler": "activity",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_metrics_evaluations",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/metrics/evaluations",
    "controller": "GuardrailMetricsController",
    "handler": "evaluations",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_metrics_health",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/metrics/health",
    "controller": "GuardrailMetricsController",
    "handler": "health",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_metrics_performance",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/metrics/performance",
    "controller": "GuardrailMetricsController",
    "handler": "performance",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_metrics_posture",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/metrics/posture",
    "controller": "GuardrailMetricsController",
    "handler": "posture",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_model_selection",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/model-selection",
    "controller": "GuardrailModelSelectionController",
    "handler": "list",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_policy_keys",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/policy-keys",
    "controller": "GuardrailPolicyController",
    "handler": "list",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_policy_keys_key",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/policy-keys/{key}",
    "controller": "GuardrailPolicyController",
    "handler": "get",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_guardrail_policy_keys_key_revisions",
    "method": "GET",
    "path": "/api/v1/admin/guardrail/policy-keys/{key}/revisions",
    "controller": "GuardrailPolicyController",
    "handler": "revisions",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_audit",
    "method": "GET",
    "path": "/api/v1/admin/harness/audit",
    "controller": "HarnessAdminController",
    "handler": "listAudit",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessAudit"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_edit_burden",
    "method": "GET",
    "path": "/api/v1/admin/harness/edit-burden",
    "controller": "HarnessAdminController",
    "handler": "getEditBurden",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_eval_runs",
    "method": "GET",
    "path": "/api/v1/admin/harness/eval-runs",
    "controller": "HarnessAdminController",
    "handler": "listEvalRuns",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessEval"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_eval_runs_id",
    "method": "GET",
    "path": "/api/v1/admin/harness/eval-runs/{id}",
    "controller": "HarnessAdminController",
    "handler": "getEvalRun",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessEval"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_gate_edit_exemplars",
    "method": "GET",
    "path": "/api/v1/admin/harness/gate-edit-exemplars",
    "controller": "HarnessAdminController",
    "handler": "exportGateEditExemplars",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_gate_edit_exemplars_fine_tuning_export",
    "method": "GET",
    "path": "/api/v1/admin/harness/gate-edit-exemplars/fine-tuning-export",
    "controller": "HarnessAdminController",
    "handler": "exportGateEditFineTuningDataset",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_gate_queue",
    "method": "GET",
    "path": "/api/v1/admin/harness/gate-queue",
    "controller": "HarnessAdminController",
    "handler": "gateQueue",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_golden_sets",
    "method": "GET",
    "path": "/api/v1/admin/harness/golden-sets",
    "controller": "HarnessAdminController",
    "handler": "listGoldenSets",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessEval"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_golden_sets_id",
    "method": "GET",
    "path": "/api/v1/admin/harness/golden-sets/{id}",
    "controller": "HarnessAdminController",
    "handler": "getGoldenSet",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessEval"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_golden_sets_id_cases",
    "method": "GET",
    "path": "/api/v1/admin/harness/golden-sets/{id}/cases",
    "controller": "HarnessAdminController",
    "handler": "listGoldenCases",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessEval"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_live_capabilities",
    "method": "GET",
    "path": "/api/v1/admin/harness/live/capabilities",
    "controller": "HarnessAdminController",
    "handler": "getRealtimeCapabilities",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_live_config",
    "method": "GET",
    "path": "/api/v1/admin/harness/live/config",
    "controller": "HarnessAdminController",
    "handler": "getLiveConfig",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_live_sessions",
    "method": "GET",
    "path": "/api/v1/admin/harness/live/sessions",
    "controller": "HarnessAdminController",
    "handler": "listLiveSessions",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_live_sessions_id",
    "method": "GET",
    "path": "/api/v1/admin/harness/live/sessions/{id}",
    "controller": "HarnessAdminController",
    "handler": "getLiveSession",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_policy",
    "method": "GET",
    "path": "/api/v1/admin/harness/policy",
    "controller": "HarnessAdminController",
    "handler": "getPolicy",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_policy_global",
    "method": "GET",
    "path": "/api/v1/admin/harness/policy/global",
    "controller": "HarnessAdminController",
    "handler": "getGlobalPolicy",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_workflows",
    "method": "GET",
    "path": "/api/v1/admin/harness/workflows",
    "controller": "HarnessAdminController",
    "handler": "listWorkflows",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_harness_workflows_id",
    "method": "GET",
    "path": "/api/v1/admin/harness/workflows/{id}",
    "controller": "HarnessAdminController",
    "handler": "describeWorkflow",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_activity_attempts",
    "method": "GET",
    "path": "/api/v1/admin/inference-activity/attempts",
    "controller": "InferenceActivityController",
    "handler": "attempts",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_activity_breakdown",
    "method": "GET",
    "path": "/api/v1/admin/inference-activity/breakdown",
    "controller": "InferenceActivityController",
    "handler": "breakdown",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_activity_providers",
    "method": "GET",
    "path": "/api/v1/admin/inference-activity/providers",
    "controller": "InferenceActivityController",
    "handler": "providers",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_activity_summary",
    "method": "GET",
    "path": "/api/v1/admin/inference-activity/summary",
    "controller": "InferenceActivityController",
    "handler": "summary",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_attempts",
    "method": "GET",
    "path": "/api/v1/admin/inference-attempts",
    "controller": "AiInferenceAttemptController",
    "handler": "list",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_engines",
    "method": "GET",
    "path": "/api/v1/admin/inference-engines",
    "controller": "InferenceEngineRegistryController",
    "handler": "list",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_engines_id",
    "method": "GET",
    "path": "/api/v1/admin/inference-engines/{id}",
    "controller": "InferenceEngineRegistryController",
    "handler": "get",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_engines_lm_studio_runtime",
    "method": "GET",
    "path": "/api/v1/admin/inference-engines/lm-studio/runtime",
    "controller": "InferenceEnginesController",
    "handler": "runtime",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_requests",
    "method": "GET",
    "path": "/api/v1/admin/inference-requests",
    "controller": "InferenceRequestController",
    "handler": "list",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_inference_requests_requestid",
    "method": "GET",
    "path": "/api/v1/admin/inference-requests/{requestId}",
    "controller": "InferenceRequestController",
    "handler": "get",
    "area": "agent-trajectory",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-trajectory:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AgentTrajectory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_knowledge_documents",
    "method": "GET",
    "path": "/api/v1/admin/knowledge/documents",
    "controller": "KnowledgeController",
    "handler": "list",
    "area": "knowledge",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:knowledge:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:KnowledgeDocument"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_knowledge_documents_id",
    "method": "GET",
    "path": "/api/v1/admin/knowledge/documents/{id}",
    "controller": "KnowledgeController",
    "handler": "getById",
    "area": "knowledge",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:knowledge:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:KnowledgeDocument"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_knowledge_documents_id_chunks",
    "method": "GET",
    "path": "/api/v1/admin/knowledge/documents/{id}/chunks",
    "controller": "KnowledgeController",
    "handler": "listChunks",
    "area": "knowledge",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:knowledge:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:KnowledgeDocument"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_mcp_servers",
    "method": "GET",
    "path": "/api/v1/admin/mcp-servers",
    "controller": "McpAdminController",
    "handler": "list",
    "area": "mcp-server",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:mcp-server:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:McpServer"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_mcp_servers_id",
    "method": "GET",
    "path": "/api/v1/admin/mcp-servers/{id}",
    "controller": "McpAdminController",
    "handler": "get",
    "area": "mcp-server",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:mcp-server:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:McpServer"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency",
    "method": "GET",
    "path": "/api/v1/admin/model-residency",
    "controller": "ModelResidencyController",
    "handler": "view",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_capacity",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/capacity",
    "controller": "ModelResidencyOverviewController",
    "handler": "capacity",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_catalogue",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/catalogue",
    "controller": "ModelResidencyController",
    "handler": "catalogue",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_history",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/history",
    "controller": "ModelResidencyHistoryController",
    "handler": "history",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_operations_operationid",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/operations/{operationId}",
    "controller": "ModelResidencyController",
    "handler": "operation",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_policies",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/policies",
    "controller": "ModelResidencyController",
    "handler": "listPolicies",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_readiness",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/readiness",
    "controller": "ModelResidencyController",
    "handler": "readiness",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_services",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/services",
    "controller": "ModelResidencyOverviewController",
    "handler": "services",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_vllm",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/vllm",
    "controller": "VllmResidencyController",
    "handler": "view",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_vllm_placement",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/vllm/placement",
    "controller": "VllmResidencyController",
    "handler": "placement",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_model_residency_vllm_pools_pool_autoscale",
    "method": "GET",
    "path": "/api/v1/admin/model-residency/vllm/pools/{pool}/autoscale",
    "controller": "VllmResidencyController",
    "handler": "autoscale",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_nlp_task_instructions_row",
    "method": "GET",
    "path": "/api/v1/admin/nlp-task-instructions/row",
    "controller": "NlpTaskInstructionsAdminController",
    "handler": "getRow",
    "area": "nlp-task-instructions",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:nlp-task-instructions:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:TenantNlpTaskInstructions"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_notifications",
    "method": "GET",
    "path": "/api/v1/admin/notifications",
    "controller": "NotificationController",
    "handler": "fetchAll",
    "area": "notification",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:notification:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Notification"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_notifications_id",
    "method": "GET",
    "path": "/api/v1/admin/notifications/{id}",
    "controller": "NotificationController",
    "handler": "fetchById",
    "area": "notification",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:notification:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Notification"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_platform_consumption",
    "method": "GET",
    "path": "/api/v1/admin/platform/consumption",
    "controller": "PlatformMetricsController",
    "handler": "getConsumption",
    "area": "platform-metrics",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:platform-metrics:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PlatformMetrics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_platform_metrics",
    "method": "GET",
    "path": "/api/v1/admin/platform/metrics",
    "controller": "PlatformMetricsController",
    "handler": "getMetrics",
    "area": "platform-metrics",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:platform-metrics:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PlatformMetrics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_platform_sockets",
    "method": "GET",
    "path": "/api/v1/admin/platform/sockets",
    "controller": "PlatformMetricsController",
    "handler": "getSockets",
    "area": "platform-metrics",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:platform-metrics:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PlatformMetrics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates",
    "controller": "PromptManagementController",
    "handler": "list",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_analytics_usage",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/analytics/usage",
    "controller": "PromptManagementController",
    "handler": "getUsageAnalytics",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_id",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/{id}",
    "controller": "PromptManagementController",
    "handler": "getById",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_id_usage",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/{id}/usage",
    "controller": "PromptManagementController",
    "handler": "getUsageStats",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_id_versions",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/{id}/versions",
    "controller": "PromptManagementController",
    "handler": "getVersions",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_id_versions_from_diff_to",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/{id}/versions/{from}/diff/{to}",
    "controller": "PromptManagementController",
    "handler": "diffVersions",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_id_versions_versionnumber",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/{id}/versions/{versionNumber}",
    "controller": "PromptManagementController",
    "handler": "getVersion",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_id_where_used",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/{id}/where-used",
    "controller": "PromptManagementController",
    "handler": "getWhereUsed",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_tags",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/tags",
    "controller": "PromptManagementController",
    "handler": "listTags",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_prompt_templates_usage_records",
    "method": "GET",
    "path": "/api/v1/admin/prompt-templates/usage-records",
    "controller": "PromptManagementController",
    "handler": "listUsageRecords",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_providers_service",
    "method": "GET",
    "path": "/api/v1/admin/providers/{service}",
    "controller": "ProviderConnectionController",
    "handler": "list",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_providers_service_platform_defaults",
    "method": "GET",
    "path": "/api/v1/admin/providers/{service}/platform-defaults",
    "controller": "ProviderConnectionController",
    "handler": "listPlatformDefaults",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_providers_service_slug",
    "method": "GET",
    "path": "/api/v1/admin/providers/{service}/{slug}",
    "controller": "ProviderConnectionController",
    "handler": "getOne",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_providers_service_slug_actions",
    "method": "GET",
    "path": "/api/v1/admin/providers/{service}/{slug}/actions",
    "controller": "ProviderGovernanceController",
    "handler": "listActions",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_providers_service_slug_discover",
    "method": "GET",
    "path": "/api/v1/admin/providers/{service}/{slug}/discover",
    "controller": "ProviderConnectionController",
    "handler": "discover",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_pstudio_status",
    "method": "GET",
    "path": "/api/v1/admin/pstudio/status",
    "controller": "PrismaStudioStatusController",
    "handler": "getStatus",
    "area": "pstudio",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:pstudio:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:PrismaStudio"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_queues",
    "method": "GET",
    "path": "/api/v1/admin/queues",
    "controller": "QueueAdminController",
    "handler": "listQueues",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_queues_health_redis",
    "method": "GET",
    "path": "/api/v1/admin/queues/health/redis",
    "controller": "QueueAdminController",
    "handler": "getRedisHealth",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_queues_queuename",
    "method": "GET",
    "path": "/api/v1/admin/queues/{queueName}",
    "controller": "QueueAdminController",
    "handler": "getQueue",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_queues_queuename_jobs",
    "method": "GET",
    "path": "/api/v1/admin/queues/{queueName}/jobs",
    "controller": "QueueAdminController",
    "handler": "listJobs",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_queues_queuename_jobs_jobid",
    "method": "GET",
    "path": "/api/v1/admin/queues/{queueName}/jobs/{jobId}",
    "controller": "QueueAdminController",
    "handler": "getJob",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_rate_limit",
    "method": "GET",
    "path": "/api/v1/admin/rate-limit",
    "controller": "RateLimitAdminController",
    "handler": "getPolicy",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_rate_limit_explain",
    "method": "GET",
    "path": "/api/v1/admin/rate-limit/explain",
    "controller": "RateLimitAdminController",
    "handler": "explain",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_rate_limit_plans",
    "method": "GET",
    "path": "/api/v1/admin/rate-limit/plans",
    "controller": "RateLimitAdminController",
    "handler": "listPlans",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_rate_limit_routes",
    "method": "GET",
    "path": "/api/v1/admin/rate-limit/routes",
    "controller": "RateLimitAdminController",
    "handler": "listRoutes",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_rate_limit_rules",
    "method": "GET",
    "path": "/api/v1/admin/rate-limit/rules",
    "controller": "RateLimitAdminController",
    "handler": "listRules",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_rate_limit_rules_id",
    "method": "GET",
    "path": "/api/v1/admin/rate-limit/rules/{id}",
    "controller": "RateLimitAdminController",
    "handler": "getRule",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_rbac_policies",
    "method": "GET",
    "path": "/api/v1/admin/rbac/policies",
    "controller": "PoliciesController",
    "handler": "findAll",
    "area": "rbac-policy",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rbac-policy:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Policy",
      "manage:Policy"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_rbac_policies_id",
    "method": "GET",
    "path": "/api/v1/admin/rbac/policies/{id}",
    "controller": "PoliciesController",
    "handler": "findOne",
    "area": "rbac-policy",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rbac-policy:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Policy",
      "manage:Policy"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_rbac_roles",
    "method": "GET",
    "path": "/api/v1/admin/rbac/roles",
    "controller": "RolesController",
    "handler": "findAll",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:read",
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Role",
      "manage:Role"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_rbac_roles_id",
    "method": "GET",
    "path": "/api/v1/admin/rbac/roles/{id}",
    "controller": "RolesController",
    "handler": "findOne",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:read",
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Role",
      "manage:Role"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_rbac_roles_id_members",
    "method": "GET",
    "path": "/api/v1/admin/rbac/roles/{id}/members",
    "controller": "RolesController",
    "handler": "listMembers",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:read",
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Role",
      "manage:Role"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_resource_subscriptions",
    "method": "GET",
    "path": "/api/v1/admin/resource-subscriptions",
    "controller": "ResourceSubscriptionController",
    "handler": "fetchAll",
    "area": "resource-subscription",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:resource-subscription:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ResourceSubscription"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_resource_subscriptions_id",
    "method": "GET",
    "path": "/api/v1/admin/resource-subscriptions/{id}",
    "controller": "ResourceSubscriptionController",
    "handler": "fetchById",
    "area": "resource-subscription",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:resource-subscription:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ResourceSubscription"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_schedulers",
    "method": "GET",
    "path": "/api/v1/admin/schedulers",
    "controller": "SchedulerAdminController",
    "handler": "listSchedulers",
    "area": "scheduler",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:scheduler:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_security_policy",
    "method": "GET",
    "path": "/api/v1/admin/security/policy",
    "controller": "SecurityPolicyController",
    "handler": "getPolicy",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_service_releases",
    "method": "GET",
    "path": "/api/v1/admin/service-releases",
    "controller": "ServiceReleaseAdminController",
    "handler": "list",
    "area": "service-release",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:service-release:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all",
      "read:TenantTelemetry"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_service_releases_current",
    "method": "GET",
    "path": "/api/v1/admin/service-releases/current",
    "controller": "ServiceReleaseAdminController",
    "handler": "current",
    "area": "service-release",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:service-release:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all",
      "read:TenantTelemetry"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_service_releases_servicename_history",
    "method": "GET",
    "path": "/api/v1/admin/service-releases/{serviceName}/history",
    "controller": "ServiceReleaseAdminController",
    "handler": "history",
    "area": "service-release",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:service-release:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all",
      "read:TenantTelemetry"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_settings",
    "method": "GET",
    "path": "/api/v1/admin/settings",
    "controller": "GlobalSettingController",
    "handler": "fetchAll",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_action_confirmations",
    "method": "GET",
    "path": "/api/v1/admin/settings/action-confirmations",
    "controller": "SettingsActionConfirmationsController",
    "handler": "getPlatform",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_action_confirmations_effective",
    "method": "GET",
    "path": "/api/v1/admin/settings/action-confirmations/effective",
    "controller": "SettingsActionConfirmationsController",
    "handler": "getEffective",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_catalog",
    "method": "GET",
    "path": "/api/v1/admin/settings/catalog",
    "controller": "SettingsCatalogController",
    "handler": "getCatalog",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_effective",
    "method": "GET",
    "path": "/api/v1/admin/settings/effective",
    "controller": "SettingsCatalogController",
    "handler": "getEffective",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_features_effective",
    "method": "GET",
    "path": "/api/v1/admin/settings/features/effective",
    "controller": "SettingsFeaturesController",
    "handler": "getEffectiveFeatures",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_features_matrix",
    "method": "GET",
    "path": "/api/v1/admin/settings/features/matrix",
    "controller": "SettingsFeaturesController",
    "handler": "getFeatureMatrix",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_id",
    "method": "GET",
    "path": "/api/v1/admin/settings/{id}",
    "controller": "GlobalSettingController",
    "handler": "fetchById",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_note_plan_parallel_suggestion",
    "method": "GET",
    "path": "/api/v1/admin/settings/note-plan/parallel/suggestion",
    "controller": "SettingsNoteParallelController",
    "handler": "getSuggestion",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_registry_key",
    "method": "GET",
    "path": "/api/v1/admin/settings/registry/{key}",
    "controller": "SettingsRegistryWriteController",
    "handler": "getSetting",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_settings_summary_trigger",
    "method": "GET",
    "path": "/api/v1/admin/settings/summary-trigger",
    "controller": "SettingsSummaryTriggerController",
    "handler": "getSetting",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting",
      "manage:Agent",
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_settings_tenant_tenantid",
    "method": "GET",
    "path": "/api/v1/admin/settings/tenant/{tenantId}",
    "controller": "GlobalSettingController",
    "handler": "fetchByTenant",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenant_frontend_config",
    "method": "GET",
    "path": "/api/v1/admin/tenant-frontend-config",
    "controller": "TenantFrontendConfigAdminController",
    "handler": "get",
    "area": "tenant-frontend-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-frontend-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_tenant_idp_config",
    "method": "GET",
    "path": "/api/v1/admin/tenant-idp-config",
    "controller": "TenantIdpConfigAdminController",
    "handler": "list",
    "area": "tenant-idp-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-idp-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:TenantIdentityProvider"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenant_idp_config_id",
    "method": "GET",
    "path": "/api/v1/admin/tenant-idp-config/{id}",
    "controller": "TenantIdpConfigAdminController",
    "handler": "getById",
    "area": "tenant-idp-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-idp-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:TenantIdentityProvider"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants",
    "method": "GET",
    "path": "/api/v1/admin/tenants",
    "controller": "TenantController",
    "handler": "fetchAll",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:read",
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant",
      "read:AdminTenantDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_tenants_code_name_codename",
    "method": "GET",
    "path": "/api/v1/admin/tenants/code-name/{codeName}",
    "controller": "TenantController",
    "handler": "fetchByCodeName",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:read",
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant",
      "read:AdminTenantDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_tenants_configs_identifier",
    "method": "GET",
    "path": "/api/v1/admin/tenants/configs/{identifier}",
    "controller": "TenantController",
    "handler": "fetchTenantConfigs",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:read",
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant",
      "read:AdminTenantDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_tenants_id",
    "method": "GET",
    "path": "/api/v1/admin/tenants/{id}",
    "controller": "TenantController",
    "handler": "fetchById",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:read",
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant",
      "read:AdminTenantDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_tenants_id_tags",
    "method": "GET",
    "path": "/api/v1/admin/tenants/{id}/tags",
    "controller": "TenantController",
    "handler": "getTags",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:read",
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant",
      "read:AdminTenantDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_tenants_id_usage",
    "method": "GET",
    "path": "/api/v1/admin/tenants/{id}/usage",
    "controller": "TenantController",
    "handler": "getUsage",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:read",
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant",
      "read:AdminTenantDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_tenants_storage_buckets",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/buckets",
    "controller": "TenantBucketController",
    "handler": "listBuckets",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_buckets_defaults",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/buckets/defaults",
    "controller": "TenantBucketController",
    "handler": "getDefaultBuckets",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_buckets_id",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/buckets/{id}",
    "controller": "TenantBucketController",
    "handler": "getBucket",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_buckets_id_objects",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/buckets/{id}/objects",
    "controller": "TenantBucketController",
    "handler": "listObjects",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_buckets_id_presigned_url",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/buckets/{id}/presigned-url",
    "controller": "TenantBucketController",
    "handler": "getPresignedUrl",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_buckets_id_tree",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/buckets/{id}/tree",
    "controller": "TenantBucketController",
    "handler": "getBucketTree",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_config",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/config",
    "controller": "TenantStorageConfigAdminController",
    "handler": "listConfigs",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_config_effective",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/config/effective",
    "controller": "TenantStorageConfigAdminController",
    "handler": "getEffectiveConfig",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_config_platform",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/config/platform",
    "controller": "TenantStorageConfigAdminController",
    "handler": "getPlatformDefault",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_storage_keys",
    "method": "GET",
    "path": "/api/v1/admin/tenants/storage/keys",
    "controller": "StorageAccessKeyController",
    "handler": "listKeys",
    "area": "storage-key",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:storage-key:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_tenantid_spend_caps",
    "method": "GET",
    "path": "/api/v1/admin/tenants/{tenantId}/spend-caps",
    "controller": "ProviderSpendCapAdminController",
    "handler": "list",
    "area": "entitlement",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:ProviderSpendCap"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_tenantid_spend_caps_capid",
    "method": "GET",
    "path": "/api/v1/admin/tenants/{tenantId}/spend-caps/{capId}",
    "controller": "ProviderSpendCapAdminController",
    "handler": "get",
    "area": "entitlement",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:ProviderSpendCap"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_tenants_user_userid",
    "method": "GET",
    "path": "/api/v1/admin/tenants/user/{userId}",
    "controller": "TenantController",
    "handler": "fetchByUserId",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:read",
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant",
      "read:AdminTenantDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_usage_byo_activity",
    "method": "GET",
    "path": "/api/v1/admin/usage/byo-activity",
    "controller": "AdminUsageController",
    "handler": "byoActivity",
    "area": "usage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:usage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:UsageAnalytics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_usage_cost_per_encounter",
    "method": "GET",
    "path": "/api/v1/admin/usage/cost-per-encounter",
    "controller": "AdminUsageController",
    "handler": "costPerEncounter",
    "area": "usage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:usage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:UsageAnalytics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_usage_provider_latency",
    "method": "GET",
    "path": "/api/v1/admin/usage/provider-latency",
    "controller": "AdminUsageController",
    "handler": "providerLatency",
    "area": "usage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:usage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:UsageAnalytics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_usage_summary",
    "method": "GET",
    "path": "/api/v1/admin/usage/summary",
    "controller": "AdminUsageController",
    "handler": "summary",
    "area": "usage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:usage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:UsageAnalytics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_usage_timeseries",
    "method": "GET",
    "path": "/api/v1/admin/usage/timeseries",
    "controller": "AdminUsageController",
    "handler": "timeseries",
    "area": "usage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:usage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:UsageAnalytics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_usage_top_tenants",
    "method": "GET",
    "path": "/api/v1/admin/usage/top-tenants",
    "controller": "AdminUsageController",
    "handler": "topTenants",
    "area": "usage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:usage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:UsageAnalytics"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_users",
    "method": "GET",
    "path": "/api/v1/admin/users",
    "controller": "UserController",
    "handler": "fetchAll",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_users_export",
    "method": "GET",
    "path": "/api/v1/admin/users/export",
    "controller": "UserController",
    "handler": "exportUsers",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_users_id",
    "method": "GET",
    "path": "/api/v1/admin/users/{id}",
    "controller": "UserController",
    "handler": "fetchById",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_users_id_api_keys",
    "method": "GET",
    "path": "/api/v1/admin/users/{id}/api-keys",
    "controller": "UserController",
    "handler": "fetchUserApiKeys",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_users_id_departments",
    "method": "GET",
    "path": "/api/v1/admin/users/{id}/departments",
    "controller": "UserDepartmentsController",
    "handler": "list",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_users_id_profile",
    "method": "GET",
    "path": "/api/v1/admin/users/{id}/profile",
    "controller": "UserController",
    "handler": "fetchUserProfile",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_users_id_roles",
    "method": "GET",
    "path": "/api/v1/admin/users/{id}/roles",
    "controller": "UserController",
    "handler": "fetchUserRoleAssignments",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_users_id_settings",
    "method": "GET",
    "path": "/api/v1/admin/users/{id}/settings",
    "controller": "UserController",
    "handler": "fetchUserSettings",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_users_id_voice_profiles",
    "method": "GET",
    "path": "/api/v1/admin/users/{id}/voice-profiles",
    "controller": "UserController",
    "handler": "fetchUserVoiceProfiles",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_users_tenant_tenantid",
    "method": "GET",
    "path": "/api/v1/admin/users/tenant/{tenantId}",
    "controller": "UserController",
    "handler": "fetchByTenant",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:read",
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User",
      "read:AdminUserDirectory"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "get_admin_webhooks",
    "method": "GET",
    "path": "/api/v1/admin/webhooks",
    "controller": "WebhookController",
    "handler": "fetchAll",
    "area": "webhook",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:webhook:event:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Webhook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_webhooks_id",
    "method": "GET",
    "path": "/api/v1/admin/webhooks/{id}",
    "controller": "WebhookController",
    "handler": "fetchById",
    "area": "webhook",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:webhook:event:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Webhook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_webhooks_id_deliveries",
    "method": "GET",
    "path": "/api/v1/admin/webhooks/{id}/deliveries",
    "controller": "WebhookController",
    "handler": "fetchDeliveries",
    "area": "webhook",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:webhook:event:read",
      "svc:webhook:event:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:WebhookRunHistory"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_assignments",
    "method": "GET",
    "path": "/api/v1/admin/workflow-assignments",
    "controller": "WorkflowAssignmentController",
    "handler": "fetchAll",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_assignments_id",
    "method": "GET",
    "path": "/api/v1/admin/workflow-assignments/{id}",
    "controller": "WorkflowAssignmentController",
    "handler": "fetchById",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions",
    "controller": "WorkflowDefinitionController",
    "handler": "fetchAll",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions_definitionid_sandbox_runs_runid",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions/{definitionId}/sandbox-runs/{runId}",
    "controller": "WorkflowSandboxRunController",
    "handler": "getStatus",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions_id",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions/{id}",
    "controller": "WorkflowDefinitionController",
    "handler": "fetchById",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions_id_export",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions/{id}/export",
    "controller": "WorkflowDefinitionController",
    "handler": "export",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions_id_prompt_bindings",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions/{id}/prompt-bindings",
    "controller": "WorkflowDefinitionController",
    "handler": "listPromptBindings",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions_id_versions",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions/{id}/versions",
    "controller": "WorkflowDefinitionController",
    "handler": "fetchVersions",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions_lineages",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions/lineages",
    "controller": "WorkflowDefinitionController",
    "handler": "fetchLineages",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions_tags",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions/tags",
    "controller": "WorkflowDefinitionController",
    "handler": "listTags",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_definitions_templates",
    "method": "GET",
    "path": "/api/v1/admin/workflow-definitions/templates",
    "controller": "WorkflowDefinitionController",
    "handler": "fetchTemplates",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_nodes",
    "method": "GET",
    "path": "/api/v1/admin/workflow-nodes",
    "controller": "WorkflowNodeController",
    "handler": "fetchAll",
    "area": "workflow-node",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-node:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_runs",
    "method": "GET",
    "path": "/api/v1/admin/workflow-runs",
    "controller": "WorkflowRunController",
    "handler": "listRuns",
    "area": "workflow-run",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-run:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_runs_runid",
    "method": "GET",
    "path": "/api/v1/admin/workflow-runs/{runId}",
    "controller": "WorkflowRunController",
    "handler": "getRun",
    "area": "workflow-run",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-run:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_runs_runid_gate",
    "method": "GET",
    "path": "/api/v1/admin/workflow-runs/{runId}/gate",
    "controller": "WorkflowRunController",
    "handler": "getRunGate",
    "area": "workflow-run",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-run:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_runs_runid_trace",
    "method": "GET",
    "path": "/api/v1/admin/workflow-runs/{runId}/trace",
    "controller": "WorkflowRunController",
    "handler": "getRunTrace",
    "area": "workflow-run",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-run:read"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_test_fixtures",
    "method": "GET",
    "path": "/api/v1/admin/workflow-test-fixtures",
    "controller": "WorkflowTestFixtureController",
    "handler": "fetchAll",
    "area": "workflow-test-fixture",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-test-fixture:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowTestFixture"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_admin_workflow_test_fixtures_id",
    "method": "GET",
    "path": "/api/v1/admin/workflow-test-fixtures/{id}",
    "controller": "WorkflowTestFixtureController",
    "handler": "fetchById",
    "area": "workflow-test-fixture",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-test-fixture:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowTestFixture"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_agents",
    "method": "GET",
    "path": "/api/v1/agents",
    "controller": "AgentController",
    "handler": "list",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:definition:read"
    ],
    "apiKeyScopes": [
      "agent:definition:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_agents_slug",
    "method": "GET",
    "path": "/api/v1/agents/{slug}",
    "controller": "AgentController",
    "handler": "get",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:definition:read"
    ],
    "apiKeyScopes": [
      "agent:definition:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_agents_slug_runs_runid",
    "method": "GET",
    "path": "/api/v1/agents/{slug}/runs/{runId}",
    "controller": "AgentController",
    "handler": "getRun",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:invocation:write"
    ],
    "apiKeyScopes": [
      "agent:invocation:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_agents_slug_runs_runid_events",
    "method": "GET",
    "path": "/api/v1/agents/{slug}/runs/{runId}/events",
    "controller": "AgentController",
    "handler": "runEvents",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:invocation:write"
    ],
    "apiKeyScopes": [
      "agent:invocation:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_agents_slug_runs_runid_result",
    "method": "GET",
    "path": "/api/v1/agents/{slug}/runs/{runId}/result",
    "controller": "AgentController",
    "handler": "getRunResult",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:invocation:write"
    ],
    "apiKeyScopes": [
      "agent:invocation:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_audio_transcription_jobs",
    "method": "GET",
    "path": "/api/v1/audio/transcription-jobs",
    "controller": "TranscriptionJobController",
    "handler": "list",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_audio_transcription_jobs_consultation_consultationid",
    "method": "GET",
    "path": "/api/v1/audio/transcription-jobs/consultation/{consultationId}",
    "controller": "TranscriptionJobController",
    "handler": "getByConsultation",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_audio_transcription_jobs_id",
    "method": "GET",
    "path": "/api/v1/audio/transcription-jobs/{id}",
    "controller": "TranscriptionJobController",
    "handler": "getById",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_audio_transcription_jobs_language_modes",
    "method": "GET",
    "path": "/api/v1/audio/transcription-jobs/language-modes",
    "controller": "TranscriptionJobController",
    "handler": "getLanguageModes",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_audio_transcription_jobs_limits",
    "method": "GET",
    "path": "/api/v1/audio/transcription-jobs/limits",
    "controller": "TranscriptionJobController",
    "handler": "getBatchLimits",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_audio_transcription_jobs_stats",
    "method": "GET",
    "path": "/api/v1/audio/transcription-jobs/stats",
    "controller": "TranscriptionJobController",
    "handler": "getStats",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_audio_transcription_jobs_status_status",
    "method": "GET",
    "path": "/api/v1/audio/transcription-jobs/status/{status}",
    "controller": "TranscriptionJobController",
    "handler": "getByStatus",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_changelog",
    "method": "GET",
    "path": "/api/v1/changelog",
    "controller": "ChangelogController",
    "handler": "list",
    "area": "platform",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "platform:changelog:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_changelog_unseen",
    "method": "GET",
    "path": "/api/v1/changelog/unseen",
    "controller": "ChangelogController",
    "handler": "listUnseen",
    "area": "platform",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "platform:changelog:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations",
    "method": "GET",
    "path": "/api/v1/consultations",
    "controller": "ConsultationController",
    "handler": "list",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_consultationid_workflows",
    "method": "GET",
    "path": "/api/v1/consultations/{consultationId}/workflows",
    "controller": "ConsultationWorkflowRunsController",
    "handler": "list",
    "area": "workflows",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflows:execute"
    ],
    "apiKeyScopes": [
      "workflows:execute"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "execute:ConsultationWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_feedback_reason_codes",
    "method": "GET",
    "path": "/api/v1/consultations/feedback/reason-codes",
    "controller": "ConsultationFeedbackController",
    "handler": "reasonCodes",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id",
    "method": "GET",
    "path": "/api/v1/consultations/{id}",
    "controller": "ConsultationController",
    "handler": "getById",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_attachments",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/attachments",
    "controller": "ConsultationAttachmentController",
    "handler": "list",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_attachments_attachmentid",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/attachments/{attachmentId}",
    "controller": "ConsultationAttachmentController",
    "handler": "get",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_chain",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/chain",
    "controller": "ConsultationController",
    "handler": "getChain",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_context",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/context",
    "controller": "ConsultationController",
    "handler": "getContextItems",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_context_case_notes",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/context/case-notes",
    "controller": "ConsultationController",
    "handler": "getCaseNotes",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_context_contextid_versions",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/context/{contextId}/versions",
    "controller": "ConsultationController",
    "handler": "getContextVersions",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_context_contextid_versions_versionnumber",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/context/{contextId}/versions/{versionNumber}",
    "controller": "ConsultationController",
    "handler": "getContextVersion",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_context_shared",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/context/shared",
    "controller": "ConsultationController",
    "handler": "getSharedContext",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_context_transcriptions",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/context/transcriptions",
    "controller": "ConsultationController",
    "handler": "getTranscriptions",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_document_template",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/document-template",
    "controller": "ConsultationController",
    "handler": "getDocumentTemplate",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_document_templates_selectable",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/document-templates/selectable",
    "controller": "ConsultationController",
    "handler": "listSelectableDocumentTemplates",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_documents_documentkey_sections",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/documents/{documentKey}/sections",
    "controller": "ConsultationController",
    "handler": "listDocumentSections",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_documents_documentkey_sections_sectionkey",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/documents/{documentKey}/sections/{sectionKey}",
    "controller": "ConsultationController",
    "handler": "getDocumentSection",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_documents_sections",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/documents/sections",
    "controller": "ConsultationController",
    "handler": "listAllDocumentSections",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_encounters",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/encounters",
    "controller": "ConsultationController",
    "handler": "listEncounters",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_encounters_seq_recap",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/encounters/{seq}/recap",
    "controller": "ConsultationHistoryController",
    "handler": "getRecap",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_events",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/events",
    "controller": "ConsultationLifecycleEventsController",
    "handler": "streamEvents",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_feedback",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/feedback",
    "controller": "ConsultationFeedbackController",
    "handler": "list",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_guardrail_notices",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/guardrail-notices",
    "controller": "GuardrailNoticeController",
    "handler": "list",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_highlights",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/highlights",
    "controller": "ConsultationController",
    "handler": "getHighlights",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_history",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/history",
    "controller": "ConsultationHistoryController",
    "handler": "getHistory",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_named_entities",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/named-entities",
    "controller": "ConsultationController",
    "handler": "getNamedEntities",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_notes_noteid_coverage_gaps",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/notes/{noteId}/coverage-gaps",
    "controller": "ConsultationHistoryController",
    "handler": "getNoteCoverageGaps",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:report:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_notes_noteid_critical_term_flags",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/notes/{noteId}/critical-term-flags",
    "controller": "ConsultationHistoryController",
    "handler": "getNoteCriticalTermFlags",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:report:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_recording",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/recording",
    "controller": "ConsultationController",
    "handler": "getRecording",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_recordings",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/recordings",
    "controller": "ConsultationController",
    "handler": "getRecordings",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_summary",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/summary",
    "controller": "ConsultationController",
    "handler": "getSummaries",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:report:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_summary_contextitemid_diff",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/diff",
    "controller": "ConsultationController",
    "handler": "diffSummaryVersions",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_summary_contextitemid_provenance",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/provenance",
    "controller": "ConsultationController",
    "handler": "getSummaryProvenance",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_summary_contextitemid_tags",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/tags",
    "controller": "ConsultationController",
    "handler": "getSummaryTags",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_summary_contextitemid_versions",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/versions",
    "controller": "ConsultationController",
    "handler": "getSummaryVersions",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_summary_latest",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/summary/latest",
    "controller": "ConsultationController",
    "handler": "getLatestSummary",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:report:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_summary_pre_summary_latest",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/summary/pre-summary/latest",
    "controller": "ConsultationController",
    "handler": "getLatestPreSummary",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:report:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_timeline",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/timeline",
    "controller": "ConsultationController",
    "handler": "getTimeline",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_workflow",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/workflow",
    "controller": "ConsultationController",
    "handler": "getGoverningWorkflow",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_id_writing_style",
    "method": "GET",
    "path": "/api/v1/consultations/{id}/writing-style",
    "controller": "ConsultationController",
    "handler": "getWritingStyle",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_jobs_jobid",
    "method": "GET",
    "path": "/api/v1/consultations/jobs/{jobId}",
    "controller": "ConsultationJobController",
    "handler": "getJob",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:read"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_patient_patientid_date_date",
    "method": "GET",
    "path": "/api/v1/consultations/patient/{patientId}/date/{date}",
    "controller": "ConsultationController",
    "handler": "getByPatientAndDate",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_patient_patientid_history",
    "method": "GET",
    "path": "/api/v1/consultations/patient/{patientId}/history",
    "controller": "ConsultationController",
    "handler": "getPatientHistory",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:read"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_consultations_workflows",
    "method": "GET",
    "path": "/api/v1/consultations/workflows",
    "controller": "ConsultationController",
    "handler": "listSelectableWorkflows",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "create:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_dna_writing_styles_ingest_jobs_jobid",
    "method": "GET",
    "path": "/api/v1/dna-writing-styles/ingest/jobs/{jobId}",
    "controller": "DnaWritingStyleIngestController",
    "handler": "getIngestJob",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:dna-writing-style:ingest"
    ],
    "apiKeyScopes": [
      "dna-writing-style:ingest"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_media_mediaid",
    "method": "GET",
    "path": "/api/v1/media/{mediaId}",
    "controller": "MediaController",
    "handler": "getReference",
    "area": "media",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:media:write"
    ],
    "apiKeyScopes": [
      "media:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Media"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_notifications",
    "method": "GET",
    "path": "/api/v1/notifications",
    "controller": "NotificationInboxController",
    "handler": "list",
    "area": "notification",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:notification:inbox:read"
    ],
    "apiKeyScopes": [
      "notification:inbox:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Notification"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_notifications_unread_count",
    "method": "GET",
    "path": "/api/v1/notifications/unread-count",
    "controller": "NotificationInboxController",
    "handler": "unreadCount",
    "area": "notification",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:notification:inbox:read"
    ],
    "apiKeyScopes": [
      "notification:inbox:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Notification"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_prompt_templates_available",
    "method": "GET",
    "path": "/api/v1/prompt-templates/available",
    "controller": "PromptTemplateController",
    "handler": "available",
    "area": "prompt",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "prompt:template:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_speech_voices",
    "method": "GET",
    "path": "/api/v1/speech/voices",
    "controller": "SpeechProxyController",
    "handler": "voices",
    "area": "tts",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tts:speech:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_storage_buckets",
    "method": "GET",
    "path": "/api/v1/storage/buckets",
    "controller": "StorageController",
    "handler": "listBuckets",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_storage_buckets_name",
    "method": "GET",
    "path": "/api/v1/storage/buckets/{name}",
    "controller": "StorageController",
    "handler": "getBucket",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_storage_buckets_name_files",
    "method": "GET",
    "path": "/api/v1/storage/buckets/{name}/files",
    "controller": "StorageController",
    "handler": "listFiles",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_storage_buckets_name_files_key",
    "method": "GET",
    "path": "/api/v1/storage/buckets/{name}/files/{key}",
    "controller": "StorageController",
    "handler": "getFileInfo",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_storage_health",
    "method": "GET",
    "path": "/api/v1/storage/health",
    "controller": "StorageController",
    "handler": "checkHealth",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me",
    "method": "GET",
    "path": "/api/v1/tenants/me",
    "controller": "MyTenantController",
    "handler": "me",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:profile:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_byo_activity",
    "method": "GET",
    "path": "/api/v1/tenants/me/byo-activity",
    "controller": "MyUsageController",
    "handler": "byoActivity",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_config",
    "method": "GET",
    "path": "/api/v1/tenants/me/config",
    "controller": "MyTenantController",
    "handler": "myConfig",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:profile:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_context_schema",
    "method": "GET",
    "path": "/api/v1/tenants/me/context-schema",
    "controller": "MyTenantContextSchemaController",
    "handler": "getEffective",
    "area": "tenant",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:tenant:context-schema:read"
    ],
    "apiKeyScopes": [
      "tenant:context-schema:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_document_template",
    "method": "GET",
    "path": "/api/v1/tenants/me/document-template",
    "controller": "MyTenantDocumentTemplateController",
    "handler": "getEffective",
    "area": "tenant",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:tenant:document-template:read"
    ],
    "apiKeyScopes": [
      "tenant:document-template:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_document_templates",
    "method": "GET",
    "path": "/api/v1/tenants/me/document-templates",
    "controller": "MyTenantDocumentTemplatesController",
    "handler": "list",
    "area": "tenant",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:tenant:document-template:read"
    ],
    "apiKeyScopes": [
      "tenant:document-template:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_entitlements",
    "method": "GET",
    "path": "/api/v1/tenants/me/entitlements",
    "controller": "MyEntitlementsController",
    "handler": "me",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_invoices",
    "method": "GET",
    "path": "/api/v1/tenants/me/invoices",
    "controller": "MyBillingController",
    "handler": "listMine",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_invoices_id",
    "method": "GET",
    "path": "/api/v1/tenants/me/invoices/{id}",
    "controller": "MyBillingController",
    "handler": "getMine",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_spend",
    "method": "GET",
    "path": "/api/v1/tenants/me/spend",
    "controller": "MyBillingController",
    "handler": "spend",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_spend_caps",
    "method": "GET",
    "path": "/api/v1/tenants/me/spend-caps",
    "controller": "MySpendCapsController",
    "handler": "list",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_usage_burndown",
    "method": "GET",
    "path": "/api/v1/tenants/me/usage-burndown",
    "controller": "MyUsageController",
    "handler": "burndown",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_usage_latency",
    "method": "GET",
    "path": "/api/v1/tenants/me/usage-latency",
    "controller": "MyUsageController",
    "handler": "latency",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_tenants_me_usage_summary",
    "method": "GET",
    "path": "/api/v1/tenants/me/usage-summary",
    "controller": "MyUsageController",
    "handler": "summary",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:account:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_text_generations_guardrail_providers",
    "method": "GET",
    "path": "/api/v1/text-generations/guardrail-providers",
    "controller": "TextProxyController",
    "handler": "getGuardrailProviders",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_text_generations_providers",
    "method": "GET",
    "path": "/api/v1/text-generations/providers",
    "controller": "TextProxyController",
    "handler": "getProviders",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_text_generations_tasks_taskid",
    "method": "GET",
    "path": "/api/v1/text-generations/tasks/{taskId}",
    "controller": "TextProxyController",
    "handler": "getTaskStatus",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_users_id_roles",
    "method": "GET",
    "path": "/api/v1/users/{id}/roles",
    "controller": "UserRolesController",
    "handler": "listMyRoleAssignments",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:profile:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_users_me_departments",
    "method": "GET",
    "path": "/api/v1/users/me/departments",
    "controller": "UserDepartmentsMeController",
    "handler": "myDepartments",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:profile:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_users_me_document_template_assignments",
    "method": "GET",
    "path": "/api/v1/users/me/document-template-assignments",
    "controller": "DocumentTemplatePreferenceController",
    "handler": "list",
    "area": "document-template",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:document-template:preference:read"
    ],
    "apiKeyScopes": [
      "document-template:preference:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_users_me_document_template_assignments_visittypekey",
    "method": "GET",
    "path": "/api/v1/users/me/document-template-assignments/{visitTypeKey}",
    "controller": "DocumentTemplatePreferenceController",
    "handler": "get",
    "area": "document-template",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:document-template:preference:read"
    ],
    "apiKeyScopes": [
      "document-template:preference:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_users_me_preferences",
    "method": "GET",
    "path": "/api/v1/users/me/preferences",
    "controller": "UserPreferencesController",
    "handler": "getPreferences",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:preferences:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_users_me_settings",
    "method": "GET",
    "path": "/api/v1/users/me/settings",
    "controller": "UserSettingsController",
    "handler": "getMySettings",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:settings:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "get_workflows",
    "method": "GET",
    "path": "/api/v1/workflows",
    "controller": "WorkflowsController",
    "handler": "list",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:definition:read"
    ],
    "apiKeyScopes": [
      "workflow:definition:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "list:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_workflows_slug_runs_runid",
    "method": "GET",
    "path": "/api/v1/workflows/{slug}/runs/{runId}",
    "controller": "WorkflowsController",
    "handler": "getRunStatus",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:run:read"
    ],
    "apiKeyScopes": [
      "workflow:run:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_workflows_slug_runs_runid_result",
    "method": "GET",
    "path": "/api/v1/workflows/{slug}/runs/{runId}/result",
    "controller": "WorkflowsController",
    "handler": "getRunResult",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:run:read"
    ],
    "apiKeyScopes": [
      "workflow:run:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_workflows_slug_runs_runid_reviews_nodeid",
    "method": "GET",
    "path": "/api/v1/workflows/{slug}/runs/{runId}/reviews/{nodeId}",
    "controller": "WorkflowsController",
    "handler": "getReview",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:run:read"
    ],
    "apiKeyScopes": [
      "workflow:run:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "get_workflows_slug_schema",
    "method": "GET",
    "path": "/api/v1/workflows/{slug}/schema",
    "controller": "WorkflowsController",
    "handler": "getSchema",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:definition:read"
    ],
    "apiKeyScopes": [
      "workflow:definition:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_agent_assignments",
    "method": "PATCH",
    "path": "/api/v1/admin/agent-assignments",
    "controller": "AgentAssignmentAdminController",
    "handler": "update",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_agents_id",
    "method": "PATCH",
    "path": "/api/v1/admin/agents/{id}",
    "controller": "AgentAdminController",
    "handler": "update",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_ai_models_connections_connectionid_availability",
    "method": "PATCH",
    "path": "/api/v1/admin/ai-models/connections/{connectionId}/availability",
    "controller": "AiModelAdminController",
    "handler": "setConnectionAvailability",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_ai_models_id",
    "method": "PATCH",
    "path": "/api/v1/admin/ai-models/{id}",
    "controller": "AiModelAdminController",
    "handler": "update",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_ai_models_id_availability",
    "method": "PATCH",
    "path": "/api/v1/admin/ai-models/{id}/availability",
    "controller": "AiModelAdminController",
    "handler": "setAvailability",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_ai_models_id_platform_default",
    "method": "PATCH",
    "path": "/api/v1/admin/ai-models/{id}/platform-default",
    "controller": "AiModelAdminController",
    "handler": "setPlatformDefault",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_allowed_origins_id",
    "method": "PATCH",
    "path": "/api/v1/admin/allowed-origins/{id}",
    "controller": "TenantAllowedOriginController",
    "handler": "update",
    "area": "allowed-origin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:allowed-origin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:TenantAllowedOrigin"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_api_keys_id",
    "method": "PATCH",
    "path": "/api/v1/admin/api-keys/{id}",
    "controller": "ApiKeyController",
    "handler": "update",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_changelog_id",
    "method": "PATCH",
    "path": "/api/v1/admin/changelog/{id}",
    "controller": "ChangelogAdminController",
    "handler": "update",
    "area": "changelog",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:changelog:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:ChangelogEntry"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_consultation_context_schemas_id",
    "method": "PATCH",
    "path": "/api/v1/admin/consultation-context-schemas/{id}",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "update",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_departments_id",
    "method": "PATCH",
    "path": "/api/v1/admin/departments/{id}",
    "controller": "DepartmentController",
    "handler": "update",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_departments_id_prompt_config",
    "method": "PATCH",
    "path": "/api/v1/admin/departments/{id}/prompt-config",
    "controller": "DepartmentController",
    "handler": "updatePromptConfig",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_departments_id_summary_trigger",
    "method": "PATCH",
    "path": "/api/v1/admin/departments/{id}/summary-trigger",
    "controller": "DepartmentController",
    "handler": "updateSummaryTrigger",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Department",
      "manage:Agent",
      "manage:WorkflowDefinition",
      "manage:WorkflowAssignment"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "patch_admin_dna_writing_styles_house_styles_id",
    "method": "PATCH",
    "path": "/api/v1/admin/dna-writing-styles/house-styles/{id}",
    "controller": "DnaHouseStyleController",
    "handler": "update",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:DnaHouseStyle"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_dna_writing_styles_reportid",
    "method": "PATCH",
    "path": "/api/v1/admin/dna-writing-styles/{reportId}",
    "controller": "DnaWritingStyleAdminController",
    "handler": "update",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_document_template_assignments_id",
    "method": "PATCH",
    "path": "/api/v1/admin/document-template-assignments/{id}",
    "controller": "AdminDocumentTemplateAssignmentController",
    "handler": "update",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:DocumentTemplateAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_document_templates_id",
    "method": "PATCH",
    "path": "/api/v1/admin/document-templates/{id}",
    "controller": "DocumentTemplateAdminController",
    "handler": "update",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_entitlements_plans_plan",
    "method": "PATCH",
    "path": "/api/v1/admin/entitlements/plans/{plan}",
    "controller": "EntitlementsAdminController",
    "handler": "updatePlan",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_harness_gate_edit_exemplars_id_curation",
    "method": "PATCH",
    "path": "/api/v1/admin/harness/gate-edit-exemplars/{id}/curation",
    "controller": "HarnessAdminController",
    "handler": "curateGateEditExemplar",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_harness_live_config",
    "method": "PATCH",
    "path": "/api/v1/admin/harness/live/config",
    "controller": "HarnessAdminController",
    "handler": "updateLiveConfig",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_harness_policy",
    "method": "PATCH",
    "path": "/api/v1/admin/harness/policy",
    "controller": "HarnessAdminController",
    "handler": "updatePolicy",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_harness_policy_global",
    "method": "PATCH",
    "path": "/api/v1/admin/harness/policy/global",
    "controller": "HarnessAdminController",
    "handler": "updateGlobalPolicy",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_inference_engines_id",
    "method": "PATCH",
    "path": "/api/v1/admin/inference-engines/{id}",
    "controller": "InferenceEngineRegistryController",
    "handler": "update",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_mcp_servers_id",
    "method": "PATCH",
    "path": "/api/v1/admin/mcp-servers/{id}",
    "controller": "McpAdminController",
    "handler": "update",
    "area": "mcp-server",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:mcp-server:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:McpServer"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_model_residency_policies_id",
    "method": "PATCH",
    "path": "/api/v1/admin/model-residency/policies/{id}",
    "controller": "ModelResidencyController",
    "handler": "updatePolicy",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_notifications_id",
    "method": "PATCH",
    "path": "/api/v1/admin/notifications/{id}",
    "controller": "NotificationController",
    "handler": "update",
    "area": "notification",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:notification:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Notification"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_prompt_templates_id",
    "method": "PATCH",
    "path": "/api/v1/admin/prompt-templates/{id}",
    "controller": "PromptManagementController",
    "handler": "update",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "update:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_rate_limit_plans_plan",
    "method": "PATCH",
    "path": "/api/v1/admin/rate-limit/plans/{plan}",
    "controller": "RateLimitAdminController",
    "handler": "setPlan",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_rate_limit_rules_id",
    "method": "PATCH",
    "path": "/api/v1/admin/rate-limit/rules/{id}",
    "controller": "RateLimitAdminController",
    "handler": "updateRule",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_rbac_policies_id",
    "method": "PATCH",
    "path": "/api/v1/admin/rbac/policies/{id}",
    "controller": "PoliciesController",
    "handler": "patch",
    "area": "rbac-policy",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rbac-policy:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Policy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_rbac_roles_id",
    "method": "PATCH",
    "path": "/api/v1/admin/rbac/roles/{id}",
    "controller": "RolesController",
    "handler": "patch",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:Role",
      "manage:Role"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "patch_admin_resource_subscriptions_id",
    "method": "PATCH",
    "path": "/api/v1/admin/resource-subscriptions/{id}",
    "controller": "ResourceSubscriptionController",
    "handler": "update",
    "area": "resource-subscription",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:resource-subscription:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ResourceSubscription"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_schedulers_name_cron",
    "method": "PATCH",
    "path": "/api/v1/admin/schedulers/{name}/cron",
    "controller": "SchedulerAdminController",
    "handler": "updateCron",
    "area": "scheduler",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:scheduler:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_schedulers_name_toggle",
    "method": "PATCH",
    "path": "/api/v1/admin/schedulers/{name}/toggle",
    "controller": "SchedulerAdminController",
    "handler": "toggleScheduler",
    "area": "scheduler",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:scheduler:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_settings_id",
    "method": "PATCH",
    "path": "/api/v1/admin/settings/{id}",
    "controller": "GlobalSettingController",
    "handler": "update",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "update:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_tenants_configs_identifier",
    "method": "PATCH",
    "path": "/api/v1/admin/tenants/configs/{identifier}",
    "controller": "TenantController",
    "handler": "updateTenantConfigs",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "patch_admin_tenants_id",
    "method": "PATCH",
    "path": "/api/v1/admin/tenants/{id}",
    "controller": "TenantController",
    "handler": "update",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Tenant",
      "update:Tenant"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "patch_admin_tenants_tenantid_spend_caps_capid",
    "method": "PATCH",
    "path": "/api/v1/admin/tenants/{tenantId}/spend-caps/{capId}",
    "controller": "ProviderSpendCapAdminController",
    "handler": "update",
    "area": "entitlement",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:ProviderSpendCap"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_users_id",
    "method": "PATCH",
    "path": "/api/v1/admin/users/{id}",
    "controller": "UserController",
    "handler": "update",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_users_id_departments",
    "method": "PATCH",
    "path": "/api/v1/admin/users/{id}/departments",
    "controller": "UserController",
    "handler": "setDepartments",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_users_id_departments_assignmentid",
    "method": "PATCH",
    "path": "/api/v1/admin/users/{id}/departments/{assignmentId}",
    "controller": "UserDepartmentsController",
    "handler": "update",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_users_id_profile",
    "method": "PATCH",
    "path": "/api/v1/admin/users/{id}/profile",
    "controller": "UserController",
    "handler": "updateUserProfile",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_users_id_settings_namespace_key",
    "method": "PATCH",
    "path": "/api/v1/admin/users/{id}/settings/{namespace}/{key}",
    "controller": "UserController",
    "handler": "updateUserSetting",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_users_id_status",
    "method": "PATCH",
    "path": "/api/v1/admin/users/{id}/status",
    "controller": "UserController",
    "handler": "updateStatus",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_webhooks_id",
    "method": "PATCH",
    "path": "/api/v1/admin/webhooks/{id}",
    "controller": "WebhookController",
    "handler": "update",
    "area": "webhook",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:webhook:event:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Webhook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_workflow_assignments",
    "method": "PATCH",
    "path": "/api/v1/admin/workflow-assignments",
    "controller": "WorkflowAssignmentController",
    "handler": "update",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:WorkflowAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_workflow_assignments_id_default",
    "method": "PATCH",
    "path": "/api/v1/admin/workflow-assignments/{id}/default",
    "controller": "WorkflowAssignmentController",
    "handler": "setDefault",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:WorkflowAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_workflow_definitions_id",
    "method": "PATCH",
    "path": "/api/v1/admin/workflow-definitions/{id}",
    "controller": "WorkflowDefinitionController",
    "handler": "update",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_admin_workflow_test_fixtures_id",
    "method": "PATCH",
    "path": "/api/v1/admin/workflow-test-fixtures/{id}",
    "controller": "WorkflowTestFixtureController",
    "handler": "update",
    "area": "workflow-test-fixture",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-test-fixture:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:WorkflowTestFixture"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_consultations_id",
    "method": "PATCH",
    "path": "/api/v1/consultations/{id}",
    "controller": "ConsultationController",
    "handler": "update",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "patch_consultations_id_context_contextid",
    "method": "PATCH",
    "path": "/api/v1/consultations/{id}/context/{contextId}",
    "controller": "ConsultationController",
    "handler": "updateContext",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "patch_consultations_id_documents_documentkey_sections_sectionkey",
    "method": "PATCH",
    "path": "/api/v1/consultations/{id}/documents/{documentKey}/sections/{sectionKey}",
    "controller": "ConsultationController",
    "handler": "updateDocumentSection",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "patch_consultations_id_summary_summaryid",
    "method": "PATCH",
    "path": "/api/v1/consultations/{id}/summary/{summaryId}",
    "controller": "ConsultationController",
    "handler": "updateSummary",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "patch_consultations_jobs_jobid_cancel",
    "method": "PATCH",
    "path": "/api/v1/consultations/jobs/{jobId}/cancel",
    "controller": "ConsultationJobController",
    "handler": "cancelJob",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "patch_notifications_id",
    "method": "PATCH",
    "path": "/api/v1/notifications/{id}",
    "controller": "NotificationInboxController",
    "handler": "markRead",
    "area": "notification",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:notification:inbox:write"
    ],
    "apiKeyScopes": [
      "notification:inbox:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "update:Notification"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_prompt_templates_id",
    "method": "PATCH",
    "path": "/api/v1/prompt-templates/{id}",
    "controller": "PromptTemplateController",
    "handler": "updatePersonal",
    "area": "prompt",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "prompt:template:read"
    ],
    "requiresIfMatch": true,
    "permissions": [
      "read:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_storage_buckets_name",
    "method": "PATCH",
    "path": "/api/v1/storage/buckets/{name}",
    "controller": "StorageController",
    "handler": "updateBucket",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "update:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_tenants_me_config",
    "method": "PATCH",
    "path": "/api/v1/tenants/me/config",
    "controller": "MyTenantController",
    "handler": "updateMyConfig",
    "area": "tenant",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tenant:profile:write"
    ],
    "requiresIfMatch": true,
    "permissions": [
      "update:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "patch_users_me_preferences",
    "method": "PATCH",
    "path": "/api/v1/users/me/preferences",
    "controller": "UserPreferencesController",
    "handler": "updatePreferences",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:preferences:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "patch_users_me_settings_namespace_key",
    "method": "PATCH",
    "path": "/api/v1/users/me/settings/{namespace}/{key}",
    "controller": "UserSettingsController",
    "handler": "updateSetting",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:settings:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agent_assignments",
    "method": "POST",
    "path": "/api/v1/admin/agent-assignments",
    "controller": "AgentAssignmentAdminController",
    "handler": "create",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agent_promotions",
    "method": "POST",
    "path": "/api/v1/admin/agent-promotions",
    "controller": "AgentPromotionController",
    "handler": "promote",
    "area": "agent-promotion",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent-promotion:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents",
    "method": "POST",
    "path": "/api/v1/admin/agents",
    "controller": "AgentAdminController",
    "handler": "create",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_id_activate",
    "method": "POST",
    "path": "/api/v1/admin/agents/{id}/activate",
    "controller": "AgentAdminController",
    "handler": "activate",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_id_deprecate",
    "method": "POST",
    "path": "/api/v1/admin/agents/{id}/deprecate",
    "controller": "AgentAdminController",
    "handler": "deprecate",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_id_publish",
    "method": "POST",
    "path": "/api/v1/admin/agents/{id}/publish",
    "controller": "AgentAdminController",
    "handler": "publish",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_id_test",
    "method": "POST",
    "path": "/api/v1/admin/agents/{id}/test",
    "controller": "AgentAdminController",
    "handler": "test",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_id_test_finalize",
    "method": "POST",
    "path": "/api/v1/admin/agents/{id}/test/finalize",
    "controller": "AgentAdminController",
    "handler": "finalizeTest",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_id_validate",
    "method": "POST",
    "path": "/api/v1/admin/agents/{id}/validate",
    "controller": "AgentAdminController",
    "handler": "validate",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_id_versions",
    "method": "POST",
    "path": "/api/v1/admin/agents/{id}/versions",
    "controller": "AgentAdminController",
    "handler": "newVersion",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_import",
    "method": "POST",
    "path": "/api/v1/admin/agents/import",
    "controller": "AgentAdminController",
    "handler": "importBundle",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_promote_to_system",
    "method": "POST",
    "path": "/api/v1/admin/agents/promote-to-system",
    "controller": "AgentPromoteToSystemController",
    "handler": "promoteToSystem",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_slug_archive",
    "method": "POST",
    "path": "/api/v1/admin/agents/{slug}/archive",
    "controller": "AgentAdminController",
    "handler": "archiveLineage",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_slug_clone",
    "method": "POST",
    "path": "/api/v1/admin/agents/{slug}/clone",
    "controller": "AgentAdminController",
    "handler": "clone",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_slug_restore",
    "method": "POST",
    "path": "/api/v1/admin/agents/{slug}/restore",
    "controller": "AgentAdminController",
    "handler": "restoreLineage",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_agents_slug_sync",
    "method": "POST",
    "path": "/api/v1/admin/agents/{slug}/sync",
    "controller": "AgentAdminController",
    "handler": "sync",
    "area": "agent",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:agent:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Agent"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models",
    "method": "POST",
    "path": "/api/v1/admin/ai-models",
    "controller": "AiModelAdminController",
    "handler": "create",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_discovery_register",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/discovery/register",
    "controller": "AiModelDiscoveryController",
    "handler": "register",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_download_missing",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/download-missing",
    "controller": "AiModelAdminController",
    "handler": "downloadMissing",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_id_download",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/{id}/download",
    "controller": "AiModelAdminController",
    "handler": "triggerDownload",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_id_download_cancel",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/{id}/download/cancel",
    "controller": "AiModelJobsController",
    "handler": "cancelDownload",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_id_unregister",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/{id}/unregister",
    "controller": "AiModelAdminController",
    "handler": "unregister",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_inventory",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/inventory",
    "controller": "AiModelAdminController",
    "handler": "runInventory",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_register_from_hub",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/register-from-hub",
    "controller": "AiModelAdminController",
    "handler": "registerFromHub",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_register_from_path",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/register-from-path",
    "controller": "AiModelRegistrationController",
    "handler": "registerFromPath",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_models_register_from_provider",
    "method": "POST",
    "path": "/api/v1/admin/ai-models/register-from-provider",
    "controller": "AiModelRegistrationController",
    "handler": "registerFromProvider",
    "area": "ai-model",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_ai_services_readiness_refresh",
    "method": "POST",
    "path": "/api/v1/admin/ai-services/readiness/refresh",
    "controller": "AiServiceAdminController",
    "handler": "refreshReadiness",
    "area": "ai-service",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-service:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_allowed_origins",
    "method": "POST",
    "path": "/api/v1/admin/allowed-origins",
    "controller": "TenantAllowedOriginController",
    "handler": "create",
    "area": "allowed-origin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:allowed-origin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantAllowedOrigin"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_api_keys",
    "method": "POST",
    "path": "/api/v1/admin/api-keys",
    "controller": "ApiKeyController",
    "handler": "create",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_api_keys_id_revoke",
    "method": "POST",
    "path": "/api/v1/admin/api-keys/{id}/revoke",
    "controller": "ApiKeyController",
    "handler": "revoke",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_api_keys_id_rotate",
    "method": "POST",
    "path": "/api/v1/admin/api-keys/{id}/rotate",
    "controller": "ApiKeyController",
    "handler": "rotate",
    "area": "apikey",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:apikey:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:ApiKey"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_billing_invoices_compute_draft",
    "method": "POST",
    "path": "/api/v1/admin/billing/invoices/compute-draft",
    "controller": "BillingAdminController",
    "handler": "computeDraft",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:BillingInvoice"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_billing_invoices_id_adjustments",
    "method": "POST",
    "path": "/api/v1/admin/billing/invoices/{id}/adjustments",
    "controller": "BillingAdminController",
    "handler": "addAdjustment",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:BillingInvoice"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_billing_invoices_id_finalize",
    "method": "POST",
    "path": "/api/v1/admin/billing/invoices/{id}/finalize",
    "controller": "BillingAdminController",
    "handler": "finalize",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:BillingInvoice"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_billing_invoices_id_void",
    "method": "POST",
    "path": "/api/v1/admin/billing/invoices/{id}/void",
    "controller": "BillingAdminController",
    "handler": "void",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:BillingInvoice"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_billing_rate_card",
    "method": "POST",
    "path": "/api/v1/admin/billing/rate-card",
    "controller": "RateCardAdminController",
    "handler": "create",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:AiPriceBook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_billing_rate_card_id_supersede",
    "method": "POST",
    "path": "/api/v1/admin/billing/rate-card/{id}/supersede",
    "controller": "RateCardAdminController",
    "handler": "supersede",
    "area": "billing",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:billing:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:AiPriceBook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_changelog",
    "method": "POST",
    "path": "/api/v1/admin/changelog",
    "controller": "ChangelogAdminController",
    "handler": "create",
    "area": "changelog",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:changelog:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ChangelogEntry"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_changelog_id_publish",
    "method": "POST",
    "path": "/api/v1/admin/changelog/{id}/publish",
    "controller": "ChangelogAdminController",
    "handler": "publish",
    "area": "changelog",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:changelog:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:ChangelogEntry"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_consultation_context_schemas",
    "method": "POST",
    "path": "/api/v1/admin/consultation-context-schemas",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "create",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_consultation_context_schemas_id_pin",
    "method": "POST",
    "path": "/api/v1/admin/consultation-context-schemas/{id}/pin",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "pin",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_consultation_context_schemas_id_publish",
    "method": "POST",
    "path": "/api/v1/admin/consultation-context-schemas/{id}/publish",
    "controller": "ConsultationContextSchemaAdminController",
    "handler": "publish",
    "area": "consultation-context-schema",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-context-schema:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ConsultationContextSchema"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_consultations_consultationid_prompt_preview",
    "method": "POST",
    "path": "/api/v1/admin/consultations/{consultationId}/prompt-preview",
    "controller": "PromptPreviewController",
    "handler": "preview",
    "area": "consultation-admin",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:consultation-admin:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_departments",
    "method": "POST",
    "path": "/api/v1/admin/departments",
    "controller": "DepartmentController",
    "handler": "create",
    "area": "department",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:department:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_dna_writing_styles_generate_doctorid",
    "method": "POST",
    "path": "/api/v1/admin/dna-writing-styles/generate/{doctorId}",
    "controller": "DnaWritingStyleAdminController",
    "handler": "generateForDoctor",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_dna_writing_styles_house_styles",
    "method": "POST",
    "path": "/api/v1/admin/dna-writing-styles/house-styles",
    "controller": "DnaHouseStyleController",
    "handler": "create",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaHouseStyle"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_dna_writing_styles_house_styles_id_activate",
    "method": "POST",
    "path": "/api/v1/admin/dna-writing-styles/house-styles/{id}/activate",
    "controller": "DnaHouseStyleController",
    "handler": "activate",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:DnaHouseStyle"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_dna_writing_styles_schedule_run",
    "method": "POST",
    "path": "/api/v1/admin/dna-writing-styles/schedule/run",
    "controller": "DnaWritingStyleMemoryAdminController",
    "handler": "runSchedule",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_document_template_assignments",
    "method": "POST",
    "path": "/api/v1/admin/document-template-assignments",
    "controller": "AdminDocumentTemplateAssignmentController",
    "handler": "create",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplateAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_document_templates",
    "method": "POST",
    "path": "/api/v1/admin/document-templates",
    "controller": "DocumentTemplateAdminController",
    "handler": "create",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_document_templates_id_pin",
    "method": "POST",
    "path": "/api/v1/admin/document-templates/{id}/pin",
    "controller": "DocumentTemplateAdminController",
    "handler": "pin",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_document_templates_id_preview",
    "method": "POST",
    "path": "/api/v1/admin/document-templates/{id}/preview",
    "controller": "DocumentTemplateAdminController",
    "handler": "preview",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_document_templates_id_publish",
    "method": "POST",
    "path": "/api/v1/admin/document-templates/{id}/publish",
    "controller": "DocumentTemplateAdminController",
    "handler": "publish",
    "area": "document-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:document-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DocumentTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_entitlements_tenants_tenantid_downgrade",
    "method": "POST",
    "path": "/api/v1/admin/entitlements/tenants/{tenantId}/downgrade",
    "controller": "EntitlementsAdminController",
    "handler": "triggerDowngrade",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_guardrail_dry_run",
    "method": "POST",
    "path": "/api/v1/admin/guardrail/dry-run",
    "controller": "GuardrailPolicyController",
    "handler": "dryRun",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_guardrail_judge_models_modelid_judge_meta_reset",
    "method": "POST",
    "path": "/api/v1/admin/guardrail/judge-models/{modelId}/judge-meta/reset",
    "controller": "GuardrailPolicyController",
    "handler": "resetJudgeMeta",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_guardrail_model_selection_restore",
    "method": "POST",
    "path": "/api/v1/admin/guardrail/model-selection/restore",
    "controller": "GuardrailModelSelectionController",
    "handler": "restore",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_guardrail_model_selection_test",
    "method": "POST",
    "path": "/api/v1/admin/guardrail/model-selection/test",
    "controller": "GuardrailModelSelectionController",
    "handler": "test",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_guardrail_policy_keys_key_reset",
    "method": "POST",
    "path": "/api/v1/admin/guardrail/policy-keys/{key}/reset",
    "controller": "GuardrailPolicyController",
    "handler": "reset",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_guardrail_policy_keys_key_revisions_revisionid_restore",
    "method": "POST",
    "path": "/api/v1/admin/guardrail/policy-keys/{key}/revisions/{revisionId}/restore",
    "controller": "GuardrailPolicyController",
    "handler": "restore",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_guardrail_policy_keys_reset",
    "method": "POST",
    "path": "/api/v1/admin/guardrail/policy-keys/reset",
    "controller": "GuardrailPolicyController",
    "handler": "resetLane",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_harness_gate_edit_exemplars_id_promote_to_golden_set",
    "method": "POST",
    "path": "/api/v1/admin/harness/gate-edit-exemplars/{id}/promote-to-golden-set",
    "controller": "HarnessAdminController",
    "handler": "promoteExemplarToGoldenSet",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_harness_golden_sets",
    "method": "POST",
    "path": "/api/v1/admin/harness/golden-sets",
    "controller": "HarnessAdminController",
    "handler": "createGoldenSet",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessEval"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_harness_golden_sets_id_cases",
    "method": "POST",
    "path": "/api/v1/admin/harness/golden-sets/{id}/cases",
    "controller": "HarnessAdminController",
    "handler": "createGoldenCase",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessEval"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_harness_golden_sets_id_run",
    "method": "POST",
    "path": "/api/v1/admin/harness/golden-sets/{id}/run",
    "controller": "HarnessAdminController",
    "handler": "runGoldenSet",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessEval"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_harness_workflows_id_cancel",
    "method": "POST",
    "path": "/api/v1/admin/harness/workflows/{id}/cancel",
    "controller": "HarnessAdminController",
    "handler": "cancelWorkflow",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_harness_workflows_id_signal",
    "method": "POST",
    "path": "/api/v1/admin/harness/workflows/{id}/signal",
    "controller": "HarnessAdminController",
    "handler": "signalWorkflow",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_harness_workflows_id_terminate",
    "method": "POST",
    "path": "/api/v1/admin/harness/workflows/{id}/terminate",
    "controller": "HarnessAdminController",
    "handler": "terminateWorkflow",
    "area": "harness",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:harness:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:HarnessWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_inference_engines",
    "method": "POST",
    "path": "/api/v1/admin/inference-engines",
    "controller": "InferenceEngineRegistryController",
    "handler": "register",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_inference_engines_id_retire",
    "method": "POST",
    "path": "/api/v1/admin/inference-engines/{id}/retire",
    "controller": "InferenceEngineRegistryController",
    "handler": "retire",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "read:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_inference_engines_lm_studio_models_modelkey_load",
    "method": "POST",
    "path": "/api/v1/admin/inference-engines/lm-studio/models/{modelKey}/load",
    "controller": "InferenceEnginesController",
    "handler": "load",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_knowledge_documents_id_archive",
    "method": "POST",
    "path": "/api/v1/admin/knowledge/documents/{id}/archive",
    "controller": "KnowledgeController",
    "handler": "archive",
    "area": "knowledge",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:knowledge:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:KnowledgeDocument"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_mcp_servers",
    "method": "POST",
    "path": "/api/v1/admin/mcp-servers",
    "controller": "McpAdminController",
    "handler": "create",
    "area": "mcp-server",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:mcp-server:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:McpServer"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_model_residency_links",
    "method": "POST",
    "path": "/api/v1/admin/model-residency/links",
    "controller": "ModelResidencyController",
    "handler": "link",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_model_residency_load",
    "method": "POST",
    "path": "/api/v1/admin/model-residency/load",
    "controller": "ModelResidencyController",
    "handler": "load",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_model_residency_load_preview",
    "method": "POST",
    "path": "/api/v1/admin/model-residency/load/preview",
    "controller": "ModelResidencyController",
    "handler": "previewLoad",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_model_residency_policies",
    "method": "POST",
    "path": "/api/v1/admin/model-residency/policies",
    "controller": "ModelResidencyController",
    "handler": "createPolicy",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_model_residency_suggestions_id_dismiss",
    "method": "POST",
    "path": "/api/v1/admin/model-residency/suggestions/{id}/dismiss",
    "controller": "ModelResidencyController",
    "handler": "dismissSuggestion",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_model_residency_unload",
    "method": "POST",
    "path": "/api/v1/admin/model-residency/unload",
    "controller": "ModelResidencyController",
    "handler": "unload",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_model_residency_vllm_load",
    "method": "POST",
    "path": "/api/v1/admin/model-residency/vllm/load",
    "controller": "VllmResidencyController",
    "handler": "load",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_model_residency_vllm_unload",
    "method": "POST",
    "path": "/api/v1/admin/model-residency/vllm/unload",
    "controller": "VllmResidencyController",
    "handler": "unload",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_prompt_templates",
    "method": "POST",
    "path": "/api/v1/admin/prompt-templates",
    "controller": "PromptManagementController",
    "handler": "create",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_prompt_templates_assign_department",
    "method": "POST",
    "path": "/api/v1/admin/prompt-templates/assign-department",
    "controller": "PromptManagementController",
    "handler": "assignDepartment",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:Department"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_prompt_templates_id_approve",
    "method": "POST",
    "path": "/api/v1/admin/prompt-templates/{id}/approve",
    "controller": "PromptManagementController",
    "handler": "approve",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_prompt_templates_id_test",
    "method": "POST",
    "path": "/api/v1/admin/prompt-templates/{id}/test",
    "controller": "PromptManagementController",
    "handler": "testTemplate",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_prompt_templates_id_test_finalize",
    "method": "POST",
    "path": "/api/v1/admin/prompt-templates/{id}/test/finalize",
    "controller": "PromptManagementController",
    "handler": "finalizeTestTemplate",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "update:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_prompt_templates_id_versions_versionnumber_activate",
    "method": "POST",
    "path": "/api/v1/admin/prompt-templates/{id}/versions/{versionNumber}/activate",
    "controller": "PromptManagementController",
    "handler": "activateVersion",
    "area": "prompt-template",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:prompt-template:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_providers_service_slug_reset",
    "method": "POST",
    "path": "/api/v1/admin/providers/{service}/{slug}/reset",
    "controller": "ProviderConnectionController",
    "handler": "reset",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_providers_service_slug_restore",
    "method": "POST",
    "path": "/api/v1/admin/providers/{service}/{slug}/restore",
    "controller": "ProviderGovernanceController",
    "handler": "restore",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_providers_service_slug_suspend",
    "method": "POST",
    "path": "/api/v1/admin/providers/{service}/{slug}/suspend",
    "controller": "ProviderGovernanceController",
    "handler": "suspend",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_providers_service_slug_test",
    "method": "POST",
    "path": "/api/v1/admin/providers/{service}/{slug}/test",
    "controller": "ProviderConnectionController",
    "handler": "testConnection",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_queues_queuename_clean",
    "method": "POST",
    "path": "/api/v1/admin/queues/{queueName}/clean",
    "controller": "QueueAdminController",
    "handler": "cleanQueue",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_queues_queuename_jobs_bulk",
    "method": "POST",
    "path": "/api/v1/admin/queues/{queueName}/jobs/bulk",
    "controller": "QueueAdminController",
    "handler": "bulkJobAction",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_queues_queuename_jobs_jobid_promote",
    "method": "POST",
    "path": "/api/v1/admin/queues/{queueName}/jobs/{jobId}/promote",
    "controller": "QueueAdminController",
    "handler": "promoteJob",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_queues_queuename_jobs_jobid_retry",
    "method": "POST",
    "path": "/api/v1/admin/queues/{queueName}/jobs/{jobId}/retry",
    "controller": "QueueAdminController",
    "handler": "retryJob",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_queues_queuename_pause",
    "method": "POST",
    "path": "/api/v1/admin/queues/{queueName}/pause",
    "controller": "QueueAdminController",
    "handler": "pauseQueue",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_queues_queuename_resume",
    "method": "POST",
    "path": "/api/v1/admin/queues/{queueName}/resume",
    "controller": "QueueAdminController",
    "handler": "resumeQueue",
    "area": "queue",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:queue:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_rate_limit_rules",
    "method": "POST",
    "path": "/api/v1/admin/rate-limit/rules",
    "controller": "RateLimitAdminController",
    "handler": "createRule",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_rbac_policies",
    "method": "POST",
    "path": "/api/v1/admin/rbac/policies",
    "controller": "PoliciesController",
    "handler": "create",
    "area": "rbac-policy",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rbac-policy:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Policy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_rbac_policies_validate",
    "method": "POST",
    "path": "/api/v1/admin/rbac/policies/validate",
    "controller": "PoliciesController",
    "handler": "validate",
    "area": "rbac-policy",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rbac-policy:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Policy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_rbac_roles",
    "method": "POST",
    "path": "/api/v1/admin/rbac/roles",
    "controller": "RolesController",
    "handler": "create",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Role"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_rbac_roles_id_clone",
    "method": "POST",
    "path": "/api/v1/admin/rbac/roles/{id}/clone",
    "controller": "RolesController",
    "handler": "clone",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:Role"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_rbac_roles_roleid_policies_policyid",
    "method": "POST",
    "path": "/api/v1/admin/rbac/roles/{roleId}/policies/{policyId}",
    "controller": "RolesController",
    "handler": "assignPolicy",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:RolePolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_resource_subscriptions",
    "method": "POST",
    "path": "/api/v1/admin/resource-subscriptions",
    "controller": "ResourceSubscriptionController",
    "handler": "create",
    "area": "resource-subscription",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:resource-subscription:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ResourceSubscription"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_resource_subscriptions_id_toggle",
    "method": "POST",
    "path": "/api/v1/admin/resource-subscriptions/{id}/toggle",
    "controller": "ResourceSubscriptionController",
    "handler": "toggle",
    "area": "resource-subscription",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:resource-subscription:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ResourceSubscription"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_schedulers_name_pause",
    "method": "POST",
    "path": "/api/v1/admin/schedulers/{name}/pause",
    "controller": "SchedulerAdminController",
    "handler": "pauseScheduler",
    "area": "scheduler",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:scheduler:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_schedulers_name_resume",
    "method": "POST",
    "path": "/api/v1/admin/schedulers/{name}/resume",
    "controller": "SchedulerAdminController",
    "handler": "resumeScheduler",
    "area": "scheduler",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:scheduler:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_settings",
    "method": "POST",
    "path": "/api/v1/admin/settings",
    "controller": "GlobalSettingController",
    "handler": "create",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenant_idp_config",
    "method": "POST",
    "path": "/api/v1/admin/tenant-idp-config",
    "controller": "TenantIdpConfigAdminController",
    "handler": "create",
    "area": "tenant-idp-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-idp-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantIdentityProvider"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenant_idp_config_id_sync",
    "method": "POST",
    "path": "/api/v1/admin/tenant-idp-config/{id}/sync",
    "controller": "TenantIdpConfigAdminController",
    "handler": "syncDirectory",
    "area": "tenant-idp-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-idp-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantIdentityProvider"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenant_idp_config_id_test",
    "method": "POST",
    "path": "/api/v1/admin/tenant-idp-config/{id}/test",
    "controller": "TenantIdpConfigAdminController",
    "handler": "testConnection",
    "area": "tenant-idp-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-idp-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:TenantIdentityProvider"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants",
    "method": "POST",
    "path": "/api/v1/admin/tenants",
    "controller": "TenantController",
    "handler": "create",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_id_archive",
    "method": "POST",
    "path": "/api/v1/admin/tenants/{id}/archive",
    "controller": "TenantController",
    "handler": "archive",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_id_reference_set_sync",
    "method": "POST",
    "path": "/api/v1/admin/tenants/{id}/reference-set/sync",
    "controller": "TenantReferenceSetController",
    "handler": "sync",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_id_restore",
    "method": "POST",
    "path": "/api/v1/admin/tenants/{id}/restore",
    "controller": "TenantController",
    "handler": "restore",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_id_suspend",
    "method": "POST",
    "path": "/api/v1/admin/tenants/{id}/suspend",
    "controller": "TenantController",
    "handler": "suspend",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_provision",
    "method": "POST",
    "path": "/api/v1/admin/tenants/provision",
    "controller": "TenantProvisionController",
    "handler": "provision",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_storage_buckets",
    "method": "POST",
    "path": "/api/v1/admin/tenants/storage/buckets",
    "controller": "TenantBucketController",
    "handler": "createBucket",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_storage_buckets_id_objects",
    "method": "POST",
    "path": "/api/v1/admin/tenants/storage/buckets/{id}/objects",
    "controller": "TenantBucketController",
    "handler": "uploadObject",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_storage_buckets_provision_tenantid",
    "method": "POST",
    "path": "/api/v1/admin/tenants/storage/buckets/provision/{tenantId}",
    "controller": "TenantBucketController",
    "handler": "provisionSystemBuckets",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_storage_buckets_register",
    "method": "POST",
    "path": "/api/v1/admin/tenants/storage/buckets/register",
    "controller": "TenantBucketController",
    "handler": "adoptBucket",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_storage_keys",
    "method": "POST",
    "path": "/api/v1/admin/tenants/storage/keys",
    "controller": "StorageAccessKeyController",
    "handler": "generateKey",
    "area": "storage-key",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:storage-key:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_tenants_tenantid_spend_caps",
    "method": "POST",
    "path": "/api/v1/admin/tenants/{tenantId}/spend-caps",
    "controller": "ProviderSpendCapAdminController",
    "handler": "create",
    "area": "entitlement",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ProviderSpendCap"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_users",
    "method": "POST",
    "path": "/api/v1/admin/users",
    "controller": "UserController",
    "handler": "create",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_users_bulk_actions",
    "method": "POST",
    "path": "/api/v1/admin/users/bulk-actions",
    "controller": "UserController",
    "handler": "bulkActions",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_users_id_departments",
    "method": "POST",
    "path": "/api/v1/admin/users/{id}/departments",
    "controller": "UserDepartmentsController",
    "handler": "assign",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_users_id_reset_password",
    "method": "POST",
    "path": "/api/v1/admin/users/{id}/reset-password",
    "controller": "UserController",
    "handler": "resetPassword",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:User"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_users_id_roles",
    "method": "POST",
    "path": "/api/v1/admin/users/{id}/roles",
    "controller": "UserController",
    "handler": "assignRole",
    "area": "user",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:user:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:UserRoleAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_webhooks",
    "method": "POST",
    "path": "/api/v1/admin/webhooks",
    "controller": "WebhookController",
    "handler": "create",
    "area": "webhook",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:webhook:event:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Webhook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_webhooks_id_rotate_secret",
    "method": "POST",
    "path": "/api/v1/admin/webhooks/{id}/rotate-secret",
    "controller": "WebhookController",
    "handler": "rotateSecret",
    "area": "webhook",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:webhook:event:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Webhook"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_assignments",
    "method": "POST",
    "path": "/api/v1/admin/workflow-assignments",
    "controller": "WorkflowAssignmentController",
    "handler": "create",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowAssignment"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions",
    "controller": "WorkflowDefinitionController",
    "handler": "create",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_definitionid_sandbox_runs",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/{definitionId}/sandbox-runs",
    "controller": "WorkflowSandboxRunController",
    "handler": "start",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "create:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_definitionid_sandbox_runs_runid_cancel",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/{definitionId}/sandbox-runs/{runId}/cancel",
    "controller": "WorkflowSandboxRunController",
    "handler": "cancel",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_id_activate",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/{id}/activate",
    "controller": "WorkflowDefinitionController",
    "handler": "activate",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_id_clone",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/{id}/clone",
    "controller": "WorkflowDefinitionController",
    "handler": "clone",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_id_deprecate",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/{id}/deprecate",
    "controller": "WorkflowDefinitionController",
    "handler": "deprecate",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_id_draft",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/{id}/draft",
    "controller": "WorkflowDefinitionController",
    "handler": "createDraft",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_id_publish",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/{id}/publish",
    "controller": "WorkflowDefinitionController",
    "handler": "publish",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_id_validate",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/{id}/validate",
    "controller": "WorkflowDefinitionController",
    "handler": "validate",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_import",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/import",
    "controller": "WorkflowDefinitionController",
    "handler": "import",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_promote_to_system",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/promote-to-system",
    "controller": "WorkflowDefinitionController",
    "handler": "promoteToSystem",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_slug_slug_sync",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/slug/{slug}/sync",
    "controller": "WorkflowDefinitionController",
    "handler": "sync",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_definitions_slug_slug_webhook_secret",
    "method": "POST",
    "path": "/api/v1/admin/workflow-definitions/slug/{slug}/webhook-secret",
    "controller": "WorkflowDefinitionController",
    "handler": "rotateWebhookSecret",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_admin_workflow_test_fixtures",
    "method": "POST",
    "path": "/api/v1/admin/workflow-test-fixtures",
    "controller": "WorkflowTestFixtureController",
    "handler": "create",
    "area": "workflow-test-fixture",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-test-fixture:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:WorkflowTestFixture"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_agents_slug_invocations",
    "method": "POST",
    "path": "/api/v1/agents/{slug}/invocations",
    "controller": "AgentController",
    "handler": "invoke",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:invocation:write"
    ],
    "apiKeyScopes": [
      "agent:invocation:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_agents_slug_runs",
    "method": "POST",
    "path": "/api/v1/agents/{slug}/runs",
    "controller": "AgentController",
    "handler": "startRun",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:invocation:write"
    ],
    "apiKeyScopes": [
      "agent:invocation:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_agents_slug_runs_runid_cancel",
    "method": "POST",
    "path": "/api/v1/agents/{slug}/runs/{runId}/cancel",
    "controller": "AgentController",
    "handler": "cancelRun",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:invocation:write"
    ],
    "apiKeyScopes": [
      "agent:invocation:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_agents_slug_speech",
    "method": "POST",
    "path": "/api/v1/agents/{slug}/speech",
    "controller": "AgentController",
    "handler": "speech",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:invocation:write"
    ],
    "apiKeyScopes": [
      "agent:invocation:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_agents_slug_transcriptions",
    "method": "POST",
    "path": "/api/v1/agents/{slug}/transcriptions",
    "controller": "AgentController",
    "handler": "transcribe",
    "area": "agent",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:agent:invocation:write"
    ],
    "apiKeyScopes": [
      "agent:invocation:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_audio_transcription_jobs",
    "method": "POST",
    "path": "/api/v1/audio/transcription-jobs",
    "controller": "TranscriptionJobController",
    "handler": "create",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_audio_transcription_jobs_batch",
    "method": "POST",
    "path": "/api/v1/audio/transcription-jobs/batch",
    "controller": "TranscriptionJobController",
    "handler": "createBatch",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_audio_transcription_jobs_id_cancel",
    "method": "POST",
    "path": "/api/v1/audio/transcription-jobs/{id}/cancel",
    "controller": "TranscriptionJobController",
    "handler": "cancel",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_audio_transcription_jobs_id_retry",
    "method": "POST",
    "path": "/api/v1/audio/transcription-jobs/{id}/retry",
    "controller": "TranscriptionJobController",
    "handler": "retry",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_audio_transcription_jobs_transcribe",
    "method": "POST",
    "path": "/api/v1/audio/transcription-jobs/transcribe",
    "controller": "TranscriptionJobController",
    "handler": "transcribeFile",
    "area": "stt",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:stt:transcription:write"
    ],
    "apiKeyScopes": [
      "stt:transcription:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_changelog_acknowledge",
    "method": "POST",
    "path": "/api/v1/changelog/acknowledge",
    "controller": "ChangelogController",
    "handler": "acknowledge",
    "area": "platform",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "platform:changelog:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_consultationid_workflows_slug_runs",
    "method": "POST",
    "path": "/api/v1/consultations/{consultationId}/workflows/{slug}/runs",
    "controller": "ConsultationWorkflowRunsController",
    "handler": "startRun",
    "area": "workflows",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflows:execute"
    ],
    "apiKeyScopes": [
      "workflows:execute"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "execute:ConsultationWorkflow"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_approve",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/approve",
    "controller": "ConsultationController",
    "handler": "approve",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_attachments",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/attachments",
    "controller": "ConsultationAttachmentController",
    "handler": "createIntent",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_attachments_attachmentid_complete",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/attachments/{attachmentId}/complete",
    "controller": "ConsultationAttachmentController",
    "handler": "complete",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_attachments_attachmentid_content",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/attachments/{attachmentId}/content",
    "controller": "ConsultationAttachmentController",
    "handler": "uploadContent",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_close",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/close",
    "controller": "ConsultationController",
    "handler": "close",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_context",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/context",
    "controller": "ConsultationController",
    "handler": "addContext",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_feedback",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/feedback",
    "controller": "ConsultationFeedbackController",
    "handler": "create",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_guardrail_hold_resume",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/guardrail-hold/resume",
    "controller": "GuardrailNoticeController",
    "handler": "resume",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_guardrail_notices_noticeid_ack",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/guardrail-notices/{noticeId}/ack",
    "controller": "GuardrailNoticeController",
    "handler": "acknowledge",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_highlights",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/highlights",
    "controller": "ConsultationController",
    "handler": "createHighlight",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_pause",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/pause",
    "controller": "ConsultationController",
    "handler": "pause",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_prime",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/prime",
    "controller": "ConsultationController",
    "handler": "prime",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_recording_start",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/recording/start",
    "controller": "ConsultationController",
    "handler": "startRecording",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_recording_stop",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/recording/stop",
    "controller": "ConsultationController",
    "handler": "stopRecording",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_recordings",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/recordings",
    "controller": "ConsultationController",
    "handler": "addRecording",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_reopen",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/reopen",
    "controller": "ConsultationController",
    "handler": "reopen",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_start",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/start",
    "controller": "ConsultationController",
    "handler": "start",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_stop",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/stop",
    "controller": "ConsultationController",
    "handler": "stop",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_summary_async",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/summary/async",
    "controller": "ConsultationController",
    "handler": "generateSummaryAsync",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_summary_comprehensive",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/summary/comprehensive",
    "controller": "ConsultationController",
    "handler": "generateComprehensiveSummary",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_summary_contextitemid_approve",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/approve",
    "controller": "ConsultationController",
    "handler": "approveSummary",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": true,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_summary_contextitemid_extract_entities",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/extract-entities",
    "controller": "ConsultationController",
    "handler": "extractEntities",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_summary_contextitemid_tags",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/tags",
    "controller": "ConsultationController",
    "handler": "tagSummary",
    "area": "consultation",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_id_summary_pre_summary_async",
    "method": "POST",
    "path": "/api/v1/consultations/{id}/summary/pre-summary/async",
    "controller": "ConsultationController",
    "handler": "generatePreSummaryAsync",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_consultations_open",
    "method": "POST",
    "path": "/api/v1/consultations/open",
    "controller": "ConsultationController",
    "handler": "open",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:session:write"
    ],
    "apiKeyScopes": [
      "consultation:session:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "create:Consultation"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_dna_writing_styles_ingest",
    "method": "POST",
    "path": "/api/v1/dna-writing-styles/ingest",
    "controller": "DnaWritingStyleIngestController",
    "handler": "ingest",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:dna-writing-style:ingest"
    ],
    "apiKeyScopes": [
      "dna-writing-style:ingest"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_media",
    "method": "POST",
    "path": "/api/v1/media",
    "controller": "MediaController",
    "handler": "upload",
    "area": "media",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:media:write"
    ],
    "apiKeyScopes": [
      "media:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "create:Media"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_notifications_read_all",
    "method": "POST",
    "path": "/api/v1/notifications/read-all",
    "controller": "NotificationInboxController",
    "handler": "readAll",
    "area": "notification",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:notification:inbox:write"
    ],
    "apiKeyScopes": [
      "notification:inbox:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "update:Notification"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_prompt_templates",
    "method": "POST",
    "path": "/api/v1/prompt-templates",
    "controller": "PromptTemplateController",
    "handler": "createPersonal",
    "area": "prompt",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "prompt:template:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_safety_checks",
    "method": "POST",
    "path": "/api/v1/safety-checks",
    "controller": "SafetyCheckController",
    "handler": "analyzeGuardrail",
    "area": "ai",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "ai:inference:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_speech_synthesize",
    "method": "POST",
    "path": "/api/v1/speech/synthesize",
    "controller": "SpeechProxyController",
    "handler": "synthesize",
    "area": "tts",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "tts:speech:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_storage_buckets",
    "method": "POST",
    "path": "/api/v1/storage/buckets",
    "controller": "StorageController",
    "handler": "createBucket",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "create:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_storage_buckets_name_files",
    "method": "POST",
    "path": "/api/v1/storage/buckets/{name}/files",
    "controller": "StorageController",
    "handler": "uploadFile",
    "area": "media",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "media:file:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "create:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_telemetry_v1_logs",
    "method": "POST",
    "path": "/api/v1/telemetry/v1/logs",
    "controller": "TelemetryController",
    "handler": "logs",
    "area": "telemetry",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:telemetry:write"
    ],
    "apiKeyScopes": [
      "telemetry:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_telemetry_v1_traces",
    "method": "POST",
    "path": "/api/v1/telemetry/v1/traces",
    "controller": "TelemetryController",
    "handler": "traces",
    "area": "telemetry",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:telemetry:write"
    ],
    "apiKeyScopes": [
      "telemetry:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_text_analyses_diagnosis",
    "method": "POST",
    "path": "/api/v1/text-analyses/diagnosis",
    "controller": "AiInferenceController",
    "handler": "suggestDiagnosis",
    "area": "ai",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "ai:inference:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_text_analyses_entities",
    "method": "POST",
    "path": "/api/v1/text-analyses/entities",
    "controller": "AiInferenceController",
    "handler": "extractEntities",
    "area": "ai",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "ai:inference:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_text_analyses_intent",
    "method": "POST",
    "path": "/api/v1/text-analyses/intent",
    "controller": "AiInferenceController",
    "handler": "classifyIntent",
    "area": "ai",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "ai:inference:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_text_analyses_topic",
    "method": "POST",
    "path": "/api/v1/text-analyses/topic",
    "controller": "AiInferenceController",
    "handler": "classifyTopic",
    "area": "ai",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "ai:inference:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_text_generations_generate_assembled",
    "method": "POST",
    "path": "/api/v1/text-generations/generate/assembled",
    "controller": "TextProxyController",
    "handler": "generateAssembled",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_text_generations_tasks_taskid_cancel",
    "method": "POST",
    "path": "/api/v1/text-generations/tasks/{taskId}/cancel",
    "controller": "TextProxyController",
    "handler": "cancelTask",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_users_id_permission_checks",
    "method": "POST",
    "path": "/api/v1/users/{id}/permission-checks",
    "controller": "UserPermissionCheckController",
    "handler": "checkPermission",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:profile:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_users_id_permission_checks_bulk",
    "method": "POST",
    "path": "/api/v1/users/{id}/permission-checks/bulk",
    "controller": "UserPermissionCheckController",
    "handler": "checkPermissionsBulk",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:profile:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_users_me_permission_checks",
    "method": "POST",
    "path": "/api/v1/users/me/permission-checks",
    "controller": "PermissionCheckController",
    "handler": "getMyPermissions",
    "area": "user",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "user:profile:read"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "post_workflows_slug_invoke",
    "method": "POST",
    "path": "/api/v1/workflows/{slug}/invoke",
    "controller": "WorkflowsController",
    "handler": "invoke",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:run:write"
    ],
    "apiKeyScopes": [
      "workflow:run:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "create:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_workflows_slug_runs",
    "method": "POST",
    "path": "/api/v1/workflows/{slug}/runs",
    "controller": "WorkflowsController",
    "handler": "startRun",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:run:write"
    ],
    "apiKeyScopes": [
      "workflow:run:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "create:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_workflows_slug_runs_runid_cancel",
    "method": "POST",
    "path": "/api/v1/workflows/{slug}/runs/{runId}/cancel",
    "controller": "WorkflowsController",
    "handler": "cancelRun",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:run:write"
    ],
    "apiKeyScopes": [
      "workflow:run:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "update:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "post_workflows_slug_runs_runid_reviews_nodeid_decide",
    "method": "POST",
    "path": "/api/v1/workflows/{slug}/runs/{runId}/reviews/{nodeId}/decide",
    "controller": "WorkflowsController",
    "handler": "decideReview",
    "area": "workflow",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:workflow:run:write"
    ],
    "apiKeyScopes": [
      "workflow:run:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "update:WorkflowRun"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_ai_models_opt_outs",
    "method": "PUT",
    "path": "/api/v1/admin/ai-models/opt-outs",
    "controller": "AiModelCatalogueController",
    "handler": "setOptOut",
    "area": "ai-model",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-model:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_dna_writing_styles_schedule",
    "method": "PUT",
    "path": "/api/v1/admin/dna-writing-styles/schedule",
    "controller": "DnaWritingStyleMemoryAdminController",
    "handler": "updateSchedule",
    "area": "dna-writing-style",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:dna-writing-style:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:DnaWritingStyleReport"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_entitlements_enabled",
    "method": "PUT",
    "path": "/api/v1/admin/entitlements/enabled",
    "controller": "EntitlementsAdminController",
    "handler": "setEnabled",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_entitlements_tenants_tenantid_override",
    "method": "PUT",
    "path": "/api/v1/admin/entitlements/tenants/{tenantId}/override",
    "controller": "EntitlementsAdminController",
    "handler": "upsertOverride",
    "area": "entitlement",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:entitlement:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_guardrail_judge_lanes",
    "method": "PUT",
    "path": "/api/v1/admin/guardrail/judge-lanes",
    "controller": "GuardrailPolicyController",
    "handler": "selectLanes",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_guardrail_judge_models_modelid_judge_meta",
    "method": "PUT",
    "path": "/api/v1/admin/guardrail/judge-models/{modelId}/judge-meta",
    "controller": "GuardrailPolicyController",
    "handler": "updateJudgeMeta",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_guardrail_model_selection",
    "method": "PUT",
    "path": "/api/v1/admin/guardrail/model-selection",
    "controller": "GuardrailModelSelectionController",
    "handler": "apply",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_guardrail_policy_keys_key",
    "method": "PUT",
    "path": "/api/v1/admin/guardrail/policy-keys/{key}",
    "controller": "GuardrailPolicyController",
    "handler": "update",
    "area": "guardrail",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:guardrail:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "update:AiModel"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_model_residency_pins",
    "method": "PUT",
    "path": "/api/v1/admin/model-residency/pins",
    "controller": "ModelResidencyController",
    "handler": "pin",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_model_residency_vllm_pins",
    "method": "PUT",
    "path": "/api/v1/admin/model-residency/vllm/pins",
    "controller": "VllmResidencyController",
    "handler": "pin",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_model_residency_vllm_placement",
    "method": "PUT",
    "path": "/api/v1/admin/model-residency/vllm/placement",
    "controller": "VllmResidencyController",
    "handler": "applyPlacement",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_model_residency_vllm_pools_pool",
    "method": "PUT",
    "path": "/api/v1/admin/model-residency/vllm/pools/{pool}",
    "controller": "VllmResidencyController",
    "handler": "putPool",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_model_residency_vllm_pools_pool_autoscale",
    "method": "PUT",
    "path": "/api/v1/admin/model-residency/vllm/pools/{pool}/autoscale",
    "controller": "VllmResidencyController",
    "handler": "putAutoscale",
    "area": "model-residency",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:model-residency:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:ModelResidencyPolicy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_nlp_task_instructions_row",
    "method": "PUT",
    "path": "/api/v1/admin/nlp-task-instructions/row",
    "controller": "NlpTaskInstructionsAdminController",
    "handler": "upsertRow",
    "area": "nlp-task-instructions",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:nlp-task-instructions:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:TenantNlpTaskInstructions"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_providers_service_slug",
    "method": "PUT",
    "path": "/api/v1/admin/providers/{service}/{slug}",
    "controller": "ProviderConnectionController",
    "handler": "upsert",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_providers_service_slug_models",
    "method": "PUT",
    "path": "/api/v1/admin/providers/{service}/{slug}/models",
    "controller": "ProviderConnectionController",
    "handler": "declareModels",
    "area": "ai-provider",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:ai-provider:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_rate_limit_enabled",
    "method": "PUT",
    "path": "/api/v1/admin/rate-limit/enabled",
    "controller": "RateLimitAdminController",
    "handler": "setEnabled",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_rate_limit_routes_routeid",
    "method": "PUT",
    "path": "/api/v1/admin/rate-limit/routes/{routeId}",
    "controller": "RateLimitAdminController",
    "handler": "setRoute",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_rate_limit_tiers_tier",
    "method": "PUT",
    "path": "/api/v1/admin/rate-limit/tiers/{tier}",
    "controller": "RateLimitAdminController",
    "handler": "setTier",
    "area": "rate-limit",
    "tier": "platform",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rate-limit:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:all"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_rbac_policies_id",
    "method": "PUT",
    "path": "/api/v1/admin/rbac/policies/{id}",
    "controller": "PoliciesController",
    "handler": "update",
    "area": "rbac-policy",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:rbac-policy:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Policy"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_rbac_roles_id",
    "method": "PUT",
    "path": "/api/v1/admin/rbac/roles/{id}",
    "controller": "RolesController",
    "handler": "update",
    "area": "role",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:role:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:Role",
      "manage:Role"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "put_admin_security_policy",
    "method": "PUT",
    "path": "/api/v1/admin/security/policy",
    "controller": "SecurityPolicyController",
    "handler": "updatePolicy",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_settings_action_confirmations",
    "method": "PUT",
    "path": "/api/v1/admin/settings/action-confirmations",
    "controller": "SettingsActionConfirmationsController",
    "handler": "putPlatform",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_settings_features_matrix",
    "method": "PUT",
    "path": "/api/v1/admin/settings/features/matrix",
    "controller": "SettingsFeaturesController",
    "handler": "putFeatureMatrix",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_settings_registry_key",
    "method": "PUT",
    "path": "/api/v1/admin/settings/registry/{key}",
    "controller": "SettingsRegistryWriteController",
    "handler": "putSetting",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_settings_summary_trigger",
    "method": "PUT",
    "path": "/api/v1/admin/settings/summary-trigger",
    "controller": "SettingsSummaryTriggerController",
    "handler": "putSetting",
    "area": "settings",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:settings:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:GlobalSetting",
      "manage:Agent",
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "put_admin_tenant_frontend_config",
    "method": "PUT",
    "path": "/api/v1/admin/tenant-frontend-config",
    "controller": "TenantFrontendConfigAdminController",
    "handler": "upsert",
    "area": "tenant-frontend-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-frontend-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "manage:Tenant",
      "update:Tenant"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "put_admin_tenant_idp_config_id",
    "method": "PUT",
    "path": "/api/v1/admin/tenant-idp-config/{id}",
    "controller": "TenantIdpConfigAdminController",
    "handler": "update",
    "area": "tenant-idp-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-idp-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:TenantIdentityProvider"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_tenant_idp_config_id_directory_credentials",
    "method": "PUT",
    "path": "/api/v1/admin/tenant-idp-config/{id}/directory-credentials",
    "controller": "TenantIdpConfigAdminController",
    "handler": "setDirectoryCredentials",
    "area": "tenant-idp-config",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-idp-config:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:TenantIdentityProvider"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_tenants_id_tags",
    "method": "PUT",
    "path": "/api/v1/admin/tenants/{id}/tags",
    "controller": "TenantController",
    "handler": "setTags",
    "area": "tenant",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant:write"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:Tenant",
      "update:Tenant"
    ],
    "permissionMode": "OR"
  },
  {
    "id": "put_admin_tenants_storage_buckets_defaults",
    "method": "PUT",
    "path": "/api/v1/admin/tenants/storage/buckets/defaults",
    "controller": "TenantBucketController",
    "handler": "setDefaultBuckets",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_tenants_storage_config",
    "method": "PUT",
    "path": "/api/v1/admin/tenants/storage/config",
    "controller": "TenantStorageConfigAdminController",
    "handler": "upsertConfig",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": false,
    "permissions": [
      "update:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_tenants_storage_config_platform",
    "method": "PUT",
    "path": "/api/v1/admin/tenants/storage/config/platform",
    "controller": "TenantStorageConfigAdminController",
    "handler": "upsertPlatformDefault",
    "area": "tenant-storage",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:tenant-storage:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "update:Storage"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_admin_workflow_definitions_id_nodes_nodeid_prompt",
    "method": "PUT",
    "path": "/api/v1/admin/workflow-definitions/{id}/nodes/{nodeId}/prompt",
    "controller": "WorkflowDefinitionController",
    "handler": "updateNodePrompt",
    "area": "workflow-definition",
    "tier": "tenant",
    "credential": "service-account",
    "svcScopes": [
      "svc:admin:workflow-definition:manage"
    ],
    "apiKeyScopes": [],
    "requiresIfMatch": true,
    "permissions": [
      "manage:WorkflowDefinition"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_consultations_id_summary_contextitemid_versions_versionnumber_external_sync",
    "method": "PUT",
    "path": "/api/v1/consultations/{id}/summary/{contextItemId}/versions/{versionNumber}/external-sync",
    "controller": "ConsultationController",
    "handler": "setExternalSync",
    "area": "consultation",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:consultation:report:write"
    ],
    "apiKeyScopes": [
      "consultation:report:write"
    ],
    "requiresIfMatch": false,
    "permissions": [],
    "permissionMode": "AND"
  },
  {
    "id": "put_prompt_templates_preferred",
    "method": "PUT",
    "path": "/api/v1/prompt-templates/preferred",
    "controller": "PromptTemplateController",
    "handler": "setPreferred",
    "area": "prompt",
    "tier": "tenant",
    "credential": "api-key",
    "svcScopes": [],
    "apiKeyScopes": [
      "prompt:template:read"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:PromptTemplate"
    ],
    "permissionMode": "AND"
  },
  {
    "id": "put_users_me_document_template_assignments_visittypekey",
    "method": "PUT",
    "path": "/api/v1/users/me/document-template-assignments/{visitTypeKey}",
    "controller": "DocumentTemplatePreferenceController",
    "handler": "put",
    "area": "document-template",
    "tier": "tenant",
    "credential": "both",
    "svcScopes": [
      "svc:document-template:preference:write"
    ],
    "apiKeyScopes": [
      "document-template:preference:write"
    ],
    "requiresIfMatch": false,
    "permissions": [
      "read:DocumentTemplate"
    ],
    "permissionMode": "AND"
  }
];
