import type { CorePrismaClient } from '../../../client';
import { Prisma } from '../../../generated/core-prisma-client/client';
import { SEED_ROLE_IDS } from './00-constants';

/**
 * Policy-Based RBAC Seed Data
 *
 * This script creates default policies for the HOPE platform using CASL rules.
 * Policies define what actions can be performed on which resources.
 *
 * Policy Structure:
 * - name: Unique identifier for the policy
 * - description: Human-readable description
 * - scope: GLOBAL (system-wide) or TENANT (tenant-scoped)
 * - rules: Array of CASL rules with action, subject, conditions, and fields
 *
 * Template Variables:
 * - ${user.id} - Current user's ID
 * - ${context.tenantId} - Request tenant context
 * - ${context.departmentIds} - Departments the user administers in the request tenant (an array;
 *   write it as `{ field: { in: '${context.departmentIds}' } }`)
 */

// Policy scope enum values
// Exported for testing purposes
export const PolicyScope = {
  GLOBAL: 'GLOBAL',
  TENANT: 'TENANT',
} as const;

// =============================================================================
// RBAC Policy Seed Data - Healthcare-Focused Design
// =============================================================================
//
// This implements the RBAC best practices design for HOPE:
// - Hybrid multi-tenant (shared system roles + tenant-customizable)
// - Healthcare personas (Super Admin, Tenant Admin, Doctor, Nurse, Service Account)
// - Delegated administration (department heads can assign roles)
// - API key scoped subset permissions
//
// See: docs/RBAC_BEST_PRACTICES.md for full design documentation
// =============================================================================

/**
 * CASL rule shape stored in `Policy.rules` (Json). `action` accepts a single
 * value or an array (CASL fans the rule across each combination); `conditions`
 * is omitted for unconditional (e.g. global) rules.
 */
interface PolicyRule {
  action: string | string[];
  subject: string;
  conditions?: Record<string, unknown>;
}

interface DefaultPolicy {
  id: string;
  name: string;
  description: string;
  scope: (typeof PolicyScope)[keyof typeof PolicyScope];
  isProtected?: boolean;
  rules: PolicyRule[];
}

// Default policies for the RBAC system
// Exported for testing purposes
export const DEFAULT_POLICIES: DefaultPolicy[] = [
  // =========================================================================
  // GLOBAL SCOPE POLICIES (System-wide)
  // =========================================================================
  {
    id: '00000000-0000-0000-0001-000000000001',
    name: 'system-full-access',
    description: 'Full system access - can manage everything across all tenants',
    scope: PolicyScope.GLOBAL,
    // Anti-lockout protected marker (rename-proof; pairs with the
    // legacy name match in PolicyService.PROTECTED_SYSTEM_POLICIES).
    isProtected: true,
    rules: [{ action: 'manage', subject: 'all' }],
  },
  {
    id: '00000000-0000-0000-0001-000000000010',
    name: 'rbac-system-manage',
    description: 'System-level RBAC management - manage all roles, policies, and assignments',
    scope: PolicyScope.GLOBAL,
    // Anti-lockout protected marker (see system-full-access above).
    isProtected: true,
    rules: [
      { action: 'manage', subject: 'Role' },
      { action: 'manage', subject: 'Policy' },
      { action: 'manage', subject: 'RolePolicy' },
      { action: 'manage', subject: 'UserRoleAssignment' },
    ],
  },
  {
    id: '00000000-0000-0000-0001-000000000080',
    name: 'prisma-studio-manage',
    description: 'Access the embedded Prisma Studio database browser (dedicated production-capable grant)',
    scope: PolicyScope.GLOBAL,
    // Prisma Studio runs raw SQL against the unscoped
    // client (untenanted, privileged). Access is a DEDICATED subject so it
    // can be granted/delegated without handing out `manage:all`; the module
    // itself additionally requires the ENABLE_PRISMA_STUDIO env flag
    // (fail-closed default). Granted to the SUPER_ADMIN policy set.
    rules: [{ action: 'manage', subject: 'PrismaStudio' }],
  },

  {
    id: '00000000-0000-0000-0001-000000000081',
    name: 'api-documentation-read',
    description: 'Read the developer API documentation portal in the admin console',
    scope: PolicyScope.GLOBAL,
    // (owner decision D-1, 2026-08-20). A DEDICATED subject, on the
    // `PrismaStudio` precedent above: reading the API reference is its own
    // privilege, grantable to tenant developers without handing out
    // `manage:all` and without implying any data access.
    //
    // GLOBAL scope is deliberate — the API contract is a property of the
    // PLATFORM, not of a tenant's data, so there is no `tenantId` condition to
    // apply. What the reader sees is still audience-split: `read` serves the
    // BUSINESS projection (API-key-reachable routes only), while the
    // ADMINISTRATION projection additionally requires `manage` on this subject,
    // which in practice only `system-full-access` (`manage:all`) grants.
    //
    // The projections themselves are generated from `route-manifest.json`
    // (`pnpm api:portal`), so a route's audience is decided by the guard
    // metadata that protects it, never by this policy.
    rules: [{ action: 'read', subject: 'ApiDocumentation' }],
  },

  // =========================================================================
  // TENANT SCOPE POLICIES - Administration
  // =========================================================================
  {
    id: '00000000-0000-0000-0001-000000000002',
    name: 'tenant-full-access',
    description: 'Full access within tenant context - for Tenant Admins',
    scope: PolicyScope.TENANT,
    rules: [
      // User management
      { action: 'manage', subject: 'User', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'UserProfile' },
      // (owner decision 2026-08-18): a tenant admin may READ the service
      // accounts belonging to their own tenant. Without this, no seeded role below
      // SUPER_ADMIN held `read:ServiceAccount`, so CASL refused every caller with a
      // uniform 403 and the service's own 404-over-403 in `loadOwned` was
      // unreachable. With it, a foreign id now correctly 404s.
      //
      // READ only, deliberately: every MUTATION on this resource
      // (`create`/`update`/`delete`) additionally calls `assertMayIssue()` in
      // `ServiceAccountService`, which is SUPER_ADMIN-only — issuing a machine
      // credential stays a platform act. Granting `manage` here would pass CASL and
      // then be refused by that guard, which is a worse experience than `read`.
      { action: 'read', subject: 'ServiceAccount', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'UserMedia', conditions: { tenantId: '${context.tenantId}' } },
      // Clinical data
      { action: 'manage', subject: 'Consultation', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'ContextItem', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'Media', conditions: { tenantId: '${context.tenantId}' } },
      // Consent & ABAC — a clinician/tenant-admin records the
      // grant (Q1: clinician-recorded grant is sufficient; no patient-facing
      // surface exists). Tenant-scoped like its clinical-data neighbors
      // above; real isolation is enforced at the service/repository layer
      // regardless of whether this `conditions` clause is evaluated
      // (Phase 5/CASL condition evaluation is a separate, not-yet-enabled
      // sub-phase — see consent-design.md).
      { action: 'manage', subject: 'ConsentGrant', conditions: { tenantId: '${context.tenantId}' } },
      // API & Integration
      { action: 'manage', subject: 'ApiKey', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'Webhook', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'WebhookRunHistory', conditions: { tenantId: '${context.tenantId}' } },
      // Settings & Configuration
      { action: 'manage', subject: 'GlobalSetting', conditions: { tenantId: '${context.tenantId}' } },
      // TASK-1050 §11.1 — a tenant admin turns its OWN tenant's guardrail checks and screening
      // directions on/off (`GET/PUT admin/guardrail/policy`). `manage` covers the read. The route's
      // service enforces a FIELD-LEVEL split gate this grant cannot express: only `enabled` flags of
      // unlocked checks; action, locks, thresholds and the SYSTEM row stay platform-admin only
      // (403 GUARDRAIL_FIELD_PLATFORM_ONLY). Requires a reseed to take effect.
      { action: 'manage', subject: 'TenantGuardrailPolicy', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'Tag', conditions: { tenantId: '${context.tenantId}' } },
      // Storage management
      { action: 'manage', subject: 'Storage', conditions: { tenantId: '${context.tenantId}' } },
      // Departments & transcription jobs — close the
      // nav↔backend gap: tenant admins self-serve their own tenant's
      // departments and transcription (ASR) job history, both tenant-scoped.
      // TASK-1006 — the dedicated `AsrPipeline` catalogue is retired
      // (`agentSlug` → the ASR Agent is the only selector); the admin read
      // surface this grant backs (`admin/audio/transcription-jobs/**`) moved
      // its handler-level gate from `read:AsrPipeline` to `read:TranscriptionJob`.
      { action: 'manage', subject: 'Department', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'TranscriptionJob', conditions: { tenantId: '${context.tenantId}' } },
      // DNA writing-style management — tenant admins manage
      // their own tenant's doctor writing-style reports. The service still
      // enforces the PHI/tenant scope guard (`assertReportInScope`); even
      // SUPER_ADMIN cannot cross tenants on these PHI-derived artifacts.
      { action: 'manage', subject: 'DnaWritingStyleReport', conditions: { tenantId: '${context.tenantId}' } },
      // Notifications & Subscriptions
      { action: 'manage', subject: 'Notification', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'ResourceSubscription', conditions: { tenantId: '${context.tenantId}' } },
      // Tenant access
      { action: 'read', subject: 'Tenant', conditions: { id: '${context.tenantId}' } },
      { action: 'update', subject: 'Tenant', conditions: { id: '${context.tenantId}' } },
      { action: 'read', subject: 'AuditLog', conditions: { tenantId: '${context.tenantId}' } },
      // Tenant-scoped telemetry: tenant admins read their
      // own tenant's service sessions/health/uptime (the widened
      // MonitoringController + ApiHealthController `/services` gates accept
      // `read:TenantTelemetry`). SUPER_ADMIN is covered by `manage:all`.
      { action: 'read', subject: 'TenantTelemetry', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'TenantCheckpoint', conditions: { tenantId: '${context.tenantId}' } },
      // Clinical documentation harness — tenant admins
      // self-serve their own tenant's harness: tune the policy + drive the
      // gate/Temporal workflow ops, and read the WORM audit trail + eval
      // runs. All tenant-scoped (the admin controller + policy service
      // additionally pin every read/write to the caller's tenant).
      // HarnessEval is manage (not just read): golden-set
      // curation (`POST /admin/harness/golden-sets*`) is a tenant-admin
      // capability. HarnessAudit stays read-only (WORM).
      { action: 'manage', subject: 'HarnessPolicy', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'HarnessWorkflow', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'HarnessAudit', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'HarnessEval', conditions: { tenantId: '${context.tenantId}' } },
      // The MCP registry and the agent-trajectory read
      // plane no longer borrow `manage:HarnessPolicy`; these explicit
      // grants preserve exactly the access this role had before the
      // subject swap. Per OWNER DECISION OD-7 (2026-09-01), MCP WRITES are
      // NOT super-admin-only: a tenant admin may create, update and delete
      // the connectors owned by its OWN tenant, so `manage` here buys real
      // write access, not just the registry READ. `McpServerAdminService`
      // enforces a SYSTEM-vs-tenant-owned split gate
      // (`assertCanWriteTenant` / `assertCanWriteRow`): a write aimed at the
      // SYSTEM (`00000000-…`) shared registry is 403 for a tenant admin,
      // another tenant's row is 404 (404-over-403), and its own tenant's
      // rows are writable. `AgentTrajectory` is read-only by design.
      { action: 'manage', subject: 'McpServer', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'AgentTrajectory', conditions: { tenantId: '${context.tenantId}' } },
      // TASK-1006 — the `TenantSttConfig` grant that sat here is gone with the
      // model and its admin routes; STT fallback is the ASR Agent's own
      // `fallback` block (`ResolvedAsrSpec.fallback`), and BYO provider
      // credentials already live under `AiProviderConnection` (service='stt').
      // Tenant admins manage their own tenant's nlp.topic/nlp.intent
      // instruction content — tenant-authored CONTENT, not model selection
      // (selection is the super-admin-only `AiRoutingPolicy` plane;
      // SUPER_ADMIN_ONLY_TASK_PREFIXES in @arcaai/applications). Tenant-scoped;
      // the service pins every op to the caller's tenant.
      { action: 'manage', subject: 'TenantNlpTaskInstructions', conditions: { tenantId: '${context.tenantId}' } },
      // TASK-881: the `AiTaskDefault` grant that sat here is gone with the
      // facade and its routes; `AiRoutingPolicy` writes are super-admin-only
      // (`manage:all`), tenants only USE the platform selections.
      // Tenant admins manage their own tenant's external OIDC
      // identity provider config. Tenant-scoped; the controller pins every
      // op to the caller's tenant. `manage` implies `read` (used by the GET
      // routes). SUPER_ADMIN already covers this via the wildcard `manage
      // all` rule above.
      { action: 'manage', subject: 'TenantIdentityProvider', conditions: { tenantId: '${context.tenantId}' } },
      // Tenant admins manage their own tenant's Vox SDK CORS
      // allowed-origin rows. Tenant-scoped; the service pins every
      // op to the caller's tenant and gates wildcard/pattern origins +
      // SYSTEM-tenant rows to SUPER_ADMIN only (not expressible here).
      // SUPER_ADMIN already covers this via the wildcard `manage all` rule.
      { action: 'manage', subject: 'TenantAllowedOrigin', conditions: { tenantId: '${context.tenantId}' } },
      // Tenant admins declare their OWN consultation context
      // schemas (the kinds of context a consultation carries). Tenant-scoped;
      // the service pins every operation to the caller's CLS tenant and
      // answers 404 for a cross-tenant id. Unlike TenantAllowedOrigin above,
      // this resource carries NO narrower imperative gate — the ability IS
      // the whole boundary. Without this grant the feature would be
      // unreachable by the audience names.
      { action: 'manage', subject: 'ConsultationContextSchema', conditions: { tenantId: '${context.tenantId}' } },
      // the clinical-document SHAPE catalog, same posture and for the
      // same reason: `@CanManage('DocumentTemplate')` is the whole boundary
      // (no narrower imperative gate), and without this grant a tenant admin
      // could not author the document shapes their own clinicians produce.
      { action: 'manage', subject: 'DocumentTemplate', conditions: { tenantId: '${context.tenantId}' } },
      // Agentic workflow substrate ( authoring controllers,
      // exposure plane) — tenant admins manage their own tenant's
      // workflow definitions (author/validate/publish, `admin/workflow-
      // definitions/*`) and workflow runs (invoke/status/stream/cancel,
      // `/workflows/:slug/*` — `@CanCreate`/`@CanRead`/`@CanUpdate`
      // `'WorkflowRun'`, all subsumed by `manage`). Tenant-scoped; every
      // route pins reads/writes to the caller's CLS tenant and answers 404
      // for a cross-tenant id (404-over-403). Without this grant BOTH
      // controllers 403 for every principal except a super admin — this is
      // the gap own plan named ("coordinate with, which
      // needs the same subjects... seed them once, in one place").
      { action: 'manage', subject: 'WorkflowDefinition', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'WorkflowRun', conditions: { tenantId: '${context.tenantId}' } },
      // TASK-1102 — the three personalization binding surfaces gate on their OWN subjects (so a
      // DEPARTMENT_ADMIN can hold them without the catalog subjects); tenant admins keep full
      // tenant-wide access through these grants.
      { action: 'manage', subject: 'DocumentTemplateAssignment', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'WorkflowAssignment', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'DnaHouseStyle', conditions: { tenantId: '${context.tenantId}' } },
      // lane A — the consultation-BOUND invocation plane
      // (`POST /consultations/:consultationId/workflows/:slug/runs`). A SEPARATE subject from
      // `WorkflowRun` on purpose: that one covers running a workflow, this one covers running
      // one AGAINST A CONSULTATION, which can write real clinical rows. Keeping them apart is
      // what lets a future role hold ordinary workflow rights without the clinical-write plane.
      // Super admins already reach it through `manage: all`; this grant is what makes it
      // reachable for tenant admins, and it requires a reseed to take effect.
      { action: 'execute', subject: 'ConsultationWorkflow', conditions: { tenantId: '${context.tenantId}' } },
      // Billing: a tenant admin reads its OWN invoices. billing-admin.controller.ts's
      // own contract says "a tenant-bound caller is pinned. Cross-tenant BY-ID access
      // returns 404 (never 403) from the service" — but no policy ever granted
      // `BillingInvoice`, so `@CanManage('BillingInvoice')` rejected every tenant admin
      // at the guard with 403 and that documented pinned-read path was unreachable.
      // `manage` (not `read`) because the class-level decorator checks manage; the
      // MUTATIONS stay super-admin-only regardless, enforced imperatively in
      // BillingService via isSuperAdmin (see that controller's AUTH-NOTE), so this
      // grant widens reads only.
      { action: 'manage', subject: 'BillingInvoice', conditions: { tenantId: '${context.tenantId}' } },
      // Institutional-RAG knowledge corpus governance. Same gap as
      // BillingInvoice above: knowledge.controller.ts says "the class-level
      // `@CanManage('KnowledgeDocument')` is the whole gate", and its by-id paths
      // answer 404-over-403 via findOwnedOrThrow — but no policy granted the
      // subject, so every tenant admin was rejected at the guard with 403 and the
      // documented tenant-scoped path was unreachable.
      { action: 'manage', subject: 'KnowledgeDocument', conditions: { tenantId: '${context.tenantId}' } },
      // Per-tenant saved synthetic Workbench test inputs
      // `WorkflowTestFixtureController` gates on `@CanManage('WorkflowTestFixture')`. Same gap
      // shape as the two grants above: without this row the fixture CRUD surface 403s for every
      // tenant admin (code-correct, unreachable-by-role — flagged as a gap in the ticket's Phase
      // B evidence, closed here now that Phase C's Workbench screen actually consumes it).
      { action: 'manage', subject: 'WorkflowTestFixture', conditions: { tenantId: '${context.tenantId}' } },
      // The validator's rule rows (b). `WorkflowInvariantRuleController` gates on
      // `@CanManage('WorkflowInvariantRule')`; without this row the surface 403s for every tenant
      // admin — the same gap shape as the three grants above.
      //
      // The condition pins the grant to the caller's own tenant, which is exactly right and is NOT
      // in tension with a tenant reading the SYSTEM platform register: that widening is the
      // tenant-scope extension's SYSTEM_SHARED_READ_MODELS list, not an ability. Mutating a
      // SYSTEM-owned row stays SUPER_ADMIN-only, enforced imperatively in the service (see the
      // controller's AUTH-NOTE) — this grant can never reach it.
      { action: 'manage', subject: 'WorkflowInvariantRule', conditions: { tenantId: '${context.tenantId}' } },
      // TASK-863 — the first-class Agent (`/admin/agents/**`, `@CanManage('Agent')`) and its
      // per-scope assignment (`/admin/agent-assignments/**`, which deliberately reuses the
      // `Agent` subject — assigning an agent is agent governance). Tenant-pinned like the
      // grants above; a tenant READS SYSTEM's published agents through the shared-read
      // widening, never through this grant, and can never write a SYSTEM row (404-over-403
      // in the service).
      { action: 'manage', subject: 'Agent', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'AgentAssignment', conditions: { tenantId: '${context.tenantId}' } },
      // TASK-890 — the model PICKER (`GET admin/ai-models/catalogue`). An agent
      // author cannot bind a model it may not see, so `manage:Agent` without this
      // is a code-correct, unreachable surface (the shape `tenant-admin-authority`
      // exists to catch).
      //
      // READ ONLY, and deliberately so: the registry itself stays a super-admin
      // plane (`manage:all` on every write, plus an imperative platform-admin
      // assertion in the service). The tenant condition is the house form even
      // though the rows this reads are SYSTEM-owned — a class-level CASL check
      // carries no subject instance, so the condition constrains nothing here and
      // is kept for the day one is supplied; the SYSTEM rows are reached through
      // the shared-read widening, never through this grant.
      { action: 'read', subject: 'AiModel', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },
  {
    id: '00000000-0000-0000-0001-000000000011',
    name: 'rbac-tenant-manage',
    description: 'Tenant-level RBAC management - manage custom roles and user assignments within tenant',
    scope: PolicyScope.TENANT,
    rules: [
      // Can create/update/delete custom roles (non-system)
      { action: 'create', subject: 'Role', conditions: { isSystemRole: false } },
      { action: ['read', 'update', 'delete', 'list'], subject: 'Role', conditions: { isSystemRole: false } },
      // Can read system roles (for reference)
      { action: 'read', subject: 'Role', conditions: { isSystemRole: true } },
      // Can read policies (for assignment)
      { action: ['read', 'list'], subject: 'Policy' },
      // Can manage role-policy assignments for custom roles only
      { action: 'manage', subject: 'RolePolicy' },
      // Can manage user role assignments within tenant
      { action: 'manage', subject: 'UserRoleAssignment', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },
  {
    id: '00000000-0000-0000-0001-000000000012',
    name: 'rbac-delegate',
    description: 'Delegated RBAC management - for department heads to manage staff roles',
    scope: PolicyScope.TENANT,
    rules: [
      // Can read all roles (for UI)
      { action: ['read', 'list'], subject: 'Role' },
      // Can assign DOCTOR and NURSE roles only (no privilege escalation)
      { action: 'manage', subject: 'UserRoleAssignment', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },

  // =========================================================================
  // TENANT SCOPE POLICIES - Healthcare Clinical Roles
  // =========================================================================
  {
    id: '00000000-0000-0000-0001-000000000020',
    name: 'consultation-own-manage',
    description: 'Doctor - full access to own consultations (by doctorId)',
    scope: PolicyScope.TENANT,
    rules: [
      // Can create consultations
      { action: 'create', subject: 'Consultation', conditions: { tenantId: '${context.tenantId}' } },
      // can READ the tenant's consent register. The Consultation
      // Scribe pre-flights the patient's AI_DOCUMENTATION consent through
      // `GET /admin/consent-grants` before Start; without `read` every clinician
      // session (or a super admin impersonating one) surfaced a 403 there.
      // Recording/revoking a grant stays `manage` (tenant-full-access only).
      { action: 'read', subject: 'ConsentGrant', conditions: { tenantId: '${context.tenantId}' } },
      // Can read/update/delete/list own consultations (where doctorId matches)
      {
        action: ['read', 'update', 'delete', 'list'],
        subject: 'Consultation',
        conditions: { tenantId: '${context.tenantId}', doctorId: '${user.id}' },
      },
      // Can manage context items for own consultations
      { action: 'manage', subject: 'ContextItem', conditions: { tenantId: '${context.tenantId}' } },
      // Can manage own media
      { action: 'manage', subject: 'Media', conditions: { tenantId: '${context.tenantId}', createdBy: '${user.id}' } },
      // Can upload new media
      { action: 'create', subject: 'Media', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },
  {
    id: '00000000-0000-0000-0001-000000000021',
    name: 'consultation-read-assigned',
    description: 'Nurse - read-only access to consultations within tenant',
    scope: PolicyScope.TENANT,
    rules: [
      // Can read/list consultations (scoping can be narrowed via scopeOverrides)
      { action: ['read', 'list'], subject: 'Consultation', conditions: { tenantId: '${context.tenantId}' } },
      // Can read context items
      { action: 'read', subject: 'ContextItem', conditions: { tenantId: '${context.tenantId}' } },
      // Can read media
      { action: 'read', subject: 'Media', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },
  {
    id: '00000000-0000-0000-0001-000000000023',
    name: 'consultation-shared-patient-read',
    description: "Doctor - read-only access to other doctors' consultations for shared patients (continuity of care)",
    scope: PolicyScope.TENANT,
    rules: [
      { action: 'read', subject: 'Consultation', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'ContextItem', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },
  {
    id: '00000000-0000-0000-0001-000000000022',
    name: 'consultation-department-read',
    description: 'Department Head - read all consultations in department',
    scope: PolicyScope.TENANT,
    rules: [
      // Can read all consultations in tenant (department filtering via scopeOverrides)
      { action: ['read', 'list'], subject: 'Consultation', conditions: { tenantId: '${context.tenantId}' } },
      // Can read all context items
      { action: 'read', subject: 'ContextItem', conditions: { tenantId: '${context.tenantId}' } },
      // Can read users for team management
      { action: ['read', 'list'], subject: 'User', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'UserProfile' },
    ],
  },

  // =========================================================================
  // TENANT SCOPE POLICIES - Common/Shared
  // =========================================================================
  {
    id: '00000000-0000-0000-0001-000000000030',
    name: 'user-profile-own',
    description: 'All authenticated users - manage own profile and settings',
    scope: PolicyScope.TENANT,
    rules: [
      // Own user record
      { action: ['read', 'update'], subject: 'User', conditions: { id: '${user.id}' } },
      // Own profile
      { action: ['read', 'update'], subject: 'UserProfile', conditions: { userId: '${user.id}' } },
      // Own settings
      { action: 'manage', subject: 'UserSettings', conditions: { userId: '${user.id}' } },
      // Own voice profile (biometric data — user-owned only, not exposed to tenant admins)
      { action: 'manage', subject: 'UserVoiceProfile', conditions: { userId: '${user.id}' } },
      // Own media shares
      { action: ['read', 'list'], subject: 'UserMedia', conditions: { userId: '${user.id}' } },
      { action: 'create', subject: 'UserMedia' },
      // Own notifications
      { action: ['read', 'update'], subject: 'Notification', conditions: { targetUserId: '${user.id}' } },
      // Own subscriptions
      { action: 'manage', subject: 'ResourceSubscription', conditions: { targetUserId: '${user.id}' } },
      // Read tenant info
      { action: 'read', subject: 'Tenant', conditions: { id: '${context.tenantId}' } },
      // two READER-PLANE abilities that exist ONLY to make the
      // minting ceiling agree with the routes that already exist.
      //
      // `ChangelogController` (`/changelog/*`) and `MyTenantContextSchemaController`
      // (`/tenant/me/context-schema`) are both `@Authorize()` with NO ability:
      // any authenticated user may call them, and the row-level filtering lives
      // in the service. But gave each a business-plane scope
      // (`platform:changelog:read`, `tenant:context-schema:read`), and
      // `ApiKeyService.assertScopeCeiling` refuses to mint a scope whose implied
      // CASL pair the CALLER does not hold. No seeded policy granted
      // `read:ChangelogEntry` at all, and `read:ConsultationContextSchema` only
      // via the tenant-admin `manage:` grant — so a clinician could USE both
      // surfaces in a session but could not mint an SDK key for either, and
      // `platform:changelog:read` was unmintable by anyone below SUPER_ADMIN.
      //
      // Granted here (the "every authenticated user" policy) rather than in
      // `tenant-full-access`, because that is exactly the audience the two
      // routes already have. Neither widens any request-time surface: the only
      // routes declaring these subjects are the ADMIN controllers, and both
      // require `manage:` (`@CanManage('ChangelogEntry')`,
      // `@CanManage('ConsultationContextSchema')`), which `read` does not imply.
      { action: 'read', subject: 'ChangelogEntry' },
      { action: 'read', subject: 'ConsultationContextSchema', conditions: { tenantId: '${context.tenantId}' } },
      // the sibling DISCOVERY read (`GET /tenants/me/document-template`).
      // Same reasoning as the context-schema read above: a clinician's client
      // must resolve the document shape at session open, so requiring an admin
      // ability would make the feature unreachable by its actual consumer. It
      // widens nothing — the only routes declaring `manage:DocumentTemplate`
      // are the admin controllers, which `read` does not imply.
      { action: 'read', subject: 'DocumentTemplate', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },
  {
    id: '00000000-0000-0000-0001-000000000031',
    name: 'api-key-own-manage',
    description: 'Users who can create API keys - manage own API keys',
    scope: PolicyScope.TENANT,
    rules: [
      // Can create API keys
      { action: 'create', subject: 'ApiKey', conditions: { tenantId: '${context.tenantId}' } },
      // Can manage own API keys
      { action: ['read', 'update', 'delete', 'list'], subject: 'ApiKey', conditions: { tenantId: '${context.tenantId}', userId: '${user.id}' } },
    ],
  },

  // =========================================================================
  // TENANT SCOPE POLICIES - Service Accounts
  // =========================================================================
  {
    id: '00000000-0000-0000-0001-000000000040',
    name: 'service-integration',
    description: 'Service account - limited API access for backend integrations',
    scope: PolicyScope.TENANT,
    rules: [
      // Can read/create consultations
      { action: ['read', 'create', 'list'], subject: 'Consultation', conditions: { tenantId: '${context.tenantId}' } },
      // Can read/create context items
      { action: ['read', 'create', 'list'], subject: 'ContextItem', conditions: { tenantId: '${context.tenantId}' } },
      // Can read/create media
      { action: ['read', 'create', 'list'], subject: 'Media', conditions: { tenantId: '${context.tenantId}' } },
      // Can read/create tags for data annotation
      { action: ['read', 'create', 'list'], subject: 'Tag', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },
  {
    id: '00000000-0000-0000-0001-000000000041',
    name: 'federated-learning-access',
    description: 'Service account - access to federated learning resources',
    scope: PolicyScope.GLOBAL,
    rules: [
      { action: ['read', 'create', 'update', 'list'], subject: 'FedlClient' },
      { action: ['read', 'create', 'update', 'list'], subject: 'FedlRound' },
      { action: ['read', 'create', 'list'], subject: 'FedlUpdate' },
      { action: ['read', 'create', 'update', 'list'], subject: 'FedlModelVersion' },
    ],
  },

  // =========================================================================
  // TENANT SCOPE POLICIES - Prompt & Settings Management
  // =========================================================================
  {
    id: '00000000-0000-0000-0001-000000000050',
    name: 'prompt-template-manage',
    description: 'Manage prompt templates and versions within tenant',
    scope: PolicyScope.TENANT,
    rules: [
      { action: 'manage', subject: 'PromptTemplate', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'PromptVersion', conditions: { tenantId: '${context.tenantId}' } },
      { action: ['read', 'list'], subject: 'PromptUsageRecord', conditions: { tenantId: '${context.tenantId}' } },
      // TASK-890 — a prompt author picks the model a test-run executes on, from
      // the same catalogue (`GET admin/ai-models/catalogue`). Read only.
      { action: 'read', subject: 'AiModel', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },
  // End-user (clinician) read-only prompt-template ability.
  // Clinicians need to populate the Pre-Summary / Summary template selector
  // via the end-user `GET /prompt-templates/available` route. This grants ONLY
  // `read`+`list` on PromptTemplate (tenant-scoped) — NOT `manage`. Combined
  // with the admin read surface (bumped to `manage:PromptTemplate`),
  // this ability satisfies the end-user controller without opening the admin
  // `/admin/prompt-templates` GET routes (list-all / drafts / peers' personal
  // templates / usage analytics) to doctors.
  {
    id: '00000000-0000-0000-0001-000000000053',
    name: 'prompt-template-read',
    description: 'Read-only access to prompt templates within tenant (clinician template selector)',
    scope: PolicyScope.TENANT,
    rules: [{ action: ['read', 'list'], subject: 'PromptTemplate', conditions: { tenantId: '${context.tenantId}' } }],
  },
  {
    id: '00000000-0000-0000-0001-000000000051',
    name: 'global-settings-manage',
    description: 'Manage global settings and feature flags within tenant',
    scope: PolicyScope.TENANT,
    rules: [{ action: 'manage', subject: 'GlobalSetting', conditions: { tenantId: '${context.tenantId}' } }],
  },
  {
    id: '00000000-0000-0000-0001-000000000052',
    name: 'audit-log-read',
    description: 'Read audit log entries within tenant for compliance',
    scope: PolicyScope.TENANT,
    rules: [{ action: ['read', 'list'], subject: 'AuditLog', conditions: { tenantId: '${context.tenantId}' } }],
  },
  {
    id: '00000000-0000-0000-0001-000000000060',
    name: 'storage-upload',
    description: 'Upload files to storage buckets (required for consultation attachments)',
    scope: PolicyScope.TENANT,
    rules: [{ action: 'create', subject: 'Storage', conditions: { tenantId: '${context.tenantId}' } }],
  },

  // =========================================================================
  // CLINICAL DOCUMENTATION HARNESS
  // =========================================================================
  // Subjects: HarnessPolicy (the runtime knobs that drive the document loop),
  // HarnessWorkflow (Temporal document-workflow ops + the clinician gate queue),
  // HarnessAudit (the append-only WORM audit trail), HarnessEval (eval runs +
  // per-case scores). Used by `/admin/harness/*` (`HarnessAdminController`).
  {
    // Platform operators: administer the harness across ALL tenants. (Super
    // admins are already covered by `system-full-access`; this is the discrete,
    // re-usable platform grant for a non-super harness-operator role.)
    id: '00000000-0000-0000-0001-000000000070',
    name: 'harness-platform-manage',
    description:
      'Platform-level clinical documentation harness administration — manage policy + Temporal workflow ops + eval datasets/runs and read the WORM audit trail across all tenants',
    scope: PolicyScope.GLOBAL,
    rules: [
      { action: 'manage', subject: 'HarnessPolicy' },
      { action: 'manage', subject: 'HarnessWorkflow' },
      { action: 'read', subject: 'HarnessAudit' },
      // Manage (was read): golden-set curation.
      { action: 'manage', subject: 'HarnessEval' },
      // Dedicated subjects for the MCP registry and the
      // agent-trajectory read plane (previously reached via
      // `manage:HarnessPolicy`). Unconditional at platform scope.
      { action: 'manage', subject: 'McpServer' },
      { action: 'read', subject: 'AgentTrajectory' },
    ],
  },
  {
    // Tenant-scoped harness administration — the same grant as
    // `harness-platform-manage` but pinned to the caller's tenant. The
    // tenant-scoped abilities are also folded into `tenant-full-access` so
    // tenant admins get them out of the box; this stays a discrete re-usable
    // policy for custom (e.g. harness-operator) tenant roles.
    id: '00000000-0000-0000-0001-000000000071',
    name: 'harness-tenant-manage',
    description:
      'Tenant-scoped clinical documentation harness administration — manage the tenant policy + Temporal workflow ops + eval datasets/runs and read the WORM audit trail within the tenant',
    scope: PolicyScope.TENANT,
    rules: [
      { action: 'manage', subject: 'HarnessPolicy', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'manage', subject: 'HarnessWorkflow', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'HarnessAudit', conditions: { tenantId: '${context.tenantId}' } },
      // Manage (was read): golden-set curation.
      { action: 'manage', subject: 'HarnessEval', conditions: { tenantId: '${context.tenantId}' } },
      // Dedicated subjects for the MCP registry and the
      // agent-trajectory read plane (previously reached via
      // `manage:HarnessPolicy`). Tenant-scoped; MCP writes stay
      // super-admin-only in the service.
      { action: 'manage', subject: 'McpServer', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'AgentTrajectory', conditions: { tenantId: '${context.tenantId}' } },
    ],
  },

  // =========================================================================
  // TENANT SCOPE POLICIES - Department administration (TASK-1102 AC-12, OD-3)
  // =========================================================================
  {
    id: '00000000-0000-0000-0001-000000000090',
    name: 'department-admin-manage',
    description: 'Department Admin - manage the template bindings, house style and workflow set of the departments the user administers',
    scope: PolicyScope.TENANT,
    // `${context.departmentIds}` is filled by the PolicyEngine from the user's role assignments in
    // the request tenant (`UserRoleAssignment.scopeOverrides.departmentIds`, D-W0-1 c); absent, it
    // is `[]` and every rule below matches nothing. No rule reaches a TENANT-tier row, and the
    // catalogs (templates, workflows) are read-only. CASL conditions are not enforced at the guard
    // today (type-only verdicts), so the services ALSO call `assertMayManageDepartment` after the
    // row lookup — these conditions are the declared intent and the shadow-mode signal.
    rules: [
      // A DEPARTMENT row is the department's own; a DOCTOR row bound to the department is a doctor's
      // binding in it. A doctor's general binding (no department) is not the department's.
      {
        action: 'manage',
        subject: 'DocumentTemplateAssignment',
        conditions: { tenantId: '${context.tenantId}', scope: 'DEPARTMENT', scopeId: { in: '${context.departmentIds}' } },
      },
      {
        action: 'manage',
        subject: 'DocumentTemplateAssignment',
        conditions: { tenantId: '${context.tenantId}', scope: 'DOCTOR', departmentId: { in: '${context.departmentIds}' } },
      },
      {
        action: 'manage',
        subject: 'WorkflowAssignment',
        conditions: { tenantId: '${context.tenantId}', scope: 'DEPARTMENT', scopeId: { in: '${context.departmentIds}' } },
      },
      {
        action: 'manage',
        subject: 'DnaHouseStyle',
        conditions: { tenantId: '${context.tenantId}', scope: 'DEPARTMENT', departmentId: { in: '${context.departmentIds}' } },
      },
      { action: 'read', subject: 'DocumentTemplate', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'WorkflowDefinition', conditions: { tenantId: '${context.tenantId}' } },
      { action: 'read', subject: 'Department', conditions: { tenantId: '${context.tenantId}', id: { in: '${context.departmentIds}' } } },
    ],
  },
];

/** TASK-1102 — the policy the `DEPARTMENT_ADMIN` role carries. */
export const DEPARTMENT_ADMIN_POLICY_NAME = 'department-admin-manage';

/**
 * TASK-1102 AC-12 (OD-3) — the `DEPARTMENT_ADMIN` role, a SYSTEM-tenant role every tenant reads
 * through `SYSTEM_SHARED_READ_MODELS` (the same posture as TENANT_ADMIN / DOCTOR). Its departments
 * are NOT on the role: each assignment names them in `scopeOverrides.departmentIds`, validated on
 * write against the tenant's live departments. Defined here beside its policy; `03-role.ts` seeds it
 * by listing it in its role set (see the TASK-1102 README, L-ROLE follow-up).
 */
export const DEPARTMENT_ADMIN_ROLE = {
  id: SEED_ROLE_IDS.DEPARTMENT_ADMIN,
  name: 'DEPARTMENT_ADMIN',
  description: 'Department administrator - manages the template bindings, house style and workflow set of the departments they administer',
  externalName: 'Department Administrator',
  isSystemRole: true,
  parentRoleId: null,
  policies: [DEPARTMENT_ADMIN_POLICY_NAME, 'user-profile-own'],
};

export const seedPolicy = async (client: CorePrismaClient) => {
  console.log('Seeding policies...');

  for (const policyData of DEFAULT_POLICIES) {
    // Only assert `isProtected` when the seed data explicitly
    // defines it (the two system-critical policies). Policies without the
    // marker rely on the column default and are never clobbered here.
    const isProtected = (policyData as { isProtected?: boolean }).isProtected;
    const protectedPatch = isProtected === undefined ? {} : { isProtected };

    // Use findFirst instead of findUnique for Prisma 7 compatibility
    const existing = await client.policy.findFirst({
      where: { name: policyData.name },
    });

    if (existing) {
      console.log(`  Policy "${policyData.name}" already exists, updating...`);
      await client.policy.update({
        where: { id: existing.id },
        data: {
          description: policyData.description,
          scope: policyData.scope,
          rules: policyData.rules as unknown as Prisma.InputJsonValue,
          ...protectedPatch,
        },
      });
    } else {
      console.log(`  Creating policy "${policyData.name}"...`);
      await client.policy.create({
        data: {
          id: policyData.id,
          name: policyData.name,
          description: policyData.description,
          scope: policyData.scope,
          rules: policyData.rules as unknown as Prisma.InputJsonValue,
          ...protectedPatch,
        },
      });
    }
  }

  console.log(`Seeded ${DEFAULT_POLICIES.length} policies`);
  return { success: true, count: DEFAULT_POLICIES.length };
};
