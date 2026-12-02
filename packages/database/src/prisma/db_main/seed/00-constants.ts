/**
 * Seed Constants — Single Source of Truth
 *
 * All hardcoded IDs used across seed files are defined here.
 * Every seed file imports from this module instead of declaring local constants.
 *
 * ID Prefix Convention:
 *   00000000-0000-0000-0000-000000000000 → Reserved system tenant (platform-wide rows)
 *   00000000-0000-0000-0000-XXXXXXXXXXXX → Roles (RBAC)
 *   00000000-0000-0000-0001-XXXXXXXXXXXX → Policies (RBAC)
 *   50000000-xxxx → Customer Tenants (Global, ArcaAI)
 *   60000000-xxxx → API Keys + System User
 *   70000000-xxxx → Users (0001-0009 admin, 0010-0029 clinical, 0030+ service)
 *   70000000-xxxx → Departments (separate entity, same prefix range but dept block)
 *   71000000-xxxx → Prompt Templates
 *   71000000-…-0001-0000000000XX → ArcaAI-tenant prompt templates
 *                     (001-004 demo cross-tenant set; 010-024 = the first 15
 * ArcaAI clinical templates —;
 * 025-032 = the 8 added by, bringing the
 *                     set to 23 = 11 departments × 2 visit types + 1 shared
 *                     pre-summary)
 *   72000000-xxxx → Prompt Versions
 *   72000000-…-0001-0000000000XX → ArcaAI-tenant prompt versions (mirror of
 *                     the template slot above)
 *   72000000-0000-000V-0001-0000000000XX → versionNumber V of that template.
 *                     The THIRD group carries the version number (the fourth
 *                     stays the tenant slot); `…-0000-…` is versionNumber 1, so
 *                     the original v1 ids are unchanged. The ArcaAI clinical
 *                     prompt snapshots are `…-0002-0001-…` (v2, "hardened") and
 *                     `…-0003-0001-…` (v3, current).
 *   73000000-xxxx → DNA Writing Style Reports
 *   74000000-xxxx → DNA Writing Style Versions
 *   75000000-xxxx → DNA Usage Records
 *   76000000-xxxx → Prompt Usage Records
 *   77000000-xxxx → DNA Regeneration Settings
 *   78000000-xxxx → Department Agents (0002 SYSTEM golden, 0000 Global-tenant
 * clones, 0001 ArcaAI clones — agent golden library)
 * 70000000-…-0002-… → SYSTEM golden departments
 * 71000000-…-0002-… → SYSTEM golden prompt templates
 * 72000000-…-0002-… → SYSTEM golden prompt versions
 * 71000000-…-0004-… → SYSTEM platform-default prompt templates
 *   72000000-…-0004-… → their v1 PromptVersion snapshots (mirror slot)
 *                     A fresh STATIC block, deliberately NOT the golden
 *                     `…-0002-…` generator (whose ids derive from
 *                     `uniqueSourceIds` insertion order in
 *                     07a-agent-golden-library.ts — appending there would
 *                     couple a platform-default id to fixture ordering).
 * 79000000-…-XXXX-… → Consultation Context Schemas (day-1 default;
 *                     tenant slot mirrors the 78000000 agent block — 0002
 *                     SYSTEM, 0000 Global, 0001 ArcaAI)
 *   89000000-…-XXXX-… → their published ConsultationContextSchemaVersion
 *                     snapshots (mirror slot)
 *   79000000-…-0001-… → the ArcaAI slot — allocated by name in
 *                     SEED_ARCAAI_CONTEXT_SCHEMA_IDS below (TASK-951). Slots
 *                     …010 / …011 are BURNED: they held the two DEPARTMENT
 *                     -scoped rows that ticket retired.
 *   D0000000-xxxx → DepartmentAgentVersion rows. NOT a free-standing block:
 *                     each id is its agent's id with the `78000000` prefix
 *                     swapped for `D0000000` (`agentVersionIdFor`), so agent
 *                     and version stay 1:1 without a second numbering scheme.
 *   80000000-0001 → AI Models (ASR)
 *   80000000-0002 → AI Models (VAD)
 *   80000000-0003 → AI Models (Noise Reduction)
 *   80000000-0004 → AI Models (ONNX Community)
 *   80000000-0005 → AI Models (LLM/Summarization — TEXT v2)
 *   80000000-0006 → AI Models (Local Browser STT)
 *   81000000-xxxx → ASR Pipelines
 *   82000000-xxxx → STT Global Settings
 *   83000000-xxxx → General User Settings
 *   84000000-xxxx → SDK User Preferences
 *   85000000-xxxx → Per-Tenant Global Settings (general, feature-flags, stt, text)
 *   8a000000-…-XXXX-… → Document Templates — the platform document-template
 *                     reference library (`27-document-template-library.ts`).
 *                     Slot `…-0000-…` is the SYSTEM reference row; the
 *                     per-tenant CLONES are not in this block at all — their
 *                     ids are DERIVED from `(targetTenant, sourceId)` by that
 *                     file's `cloneId`, so they need no allocation here.
 *   8b000000-…-XXXX-… → their pinned v1 DocumentTemplateVersion snapshots
 *                     (mirror slot, same rule for the clones)
 *   8d000000-xxxx → SYSTEM InferenceEngine rows (TASK-1188, `17a-inference-engine.ts`)
 *                     LOWER-CASE hex, deliberately: PostgreSQL `uuid` is
 *                     CASE-INSENSITIVE, and the E0/F0 collision recorded below
 *                     came from mixing cases across two blocks. Never write
 *                     these as `8A`/`8B`.
 *   90000000-xxxx → Consultations
 *   91000000-xxxx → Context Items
 *   92000000-xxxx → Summary Metas
 *   93000000-xxxx → Audio Recordings
 *   94000000-xxxx → Context Item Versions
 *   95000000-xxxx → Named Entities
 *   96000000-xxxx → Media (dual-capture demo blobs; defined in 09-consultation)
 *   97000000-xxxx → User Voice Profiles (diarization enrollment)
 *   98000000-xxxx → Transcription Jobs (ASR job queue rows)
 * 99000000-xxxx → Workflow Definitions ( model; seeds the
 *                     SYSTEM-tenant platform-default Summarization row)
 * 99000000-…-0001-… → ArcaAI tenant-authored consultation definitions
 *   9A000000-xxxx → Workflow Assignments. The THIRD UUID group discriminates the
 *                     two tables that share the block: `…-0000-…` is a
 *                     WorkflowAssignment row, `…-0001-…` its WorkflowAssignmentChange
 *                     WORM entry. One block because a change row has no identity
 *                     apart from the assignment it records.
 *   9B000000-xxxx → Workflow Test Fixtures (Workbench synthetic inputs)
 *   A0000000-xxxx → Audit Log Entries
 *   F0000000-xxxx → Consent Grants (patient AI-documentation consent). MOVED here
 * from `E0000000-…` by: that block belongs to
 *                     Service Accounts, and both blocks had issued
 *                     `…-000000000001`. PostgreSQL `uuid` is CASE-INSENSITIVE,
 *                     so the lowercase service-account id and the uppercase
 *                     consent-grant id were literally the SAME UUID. No insert
 *                     ever collided only because the rows live in different
 *                     tables — which is luck, not design, and exactly the
 *                     "sharing a numbering block is the first step towards
 *                     sharing a mechanism" failure the E0 note below warns
 *                     against.
 * E0000000-xxxx → Service Accounts ( machine identity; seeded by
 * ). A block of its own rather than an extension of
 *                     the `60000000-…` API-key block, because a ServiceAccount
 *                     is a DIFFERENT credential class — sharing a numbering
 *                     block would be the first step towards sharing a mechanism.
 *   B0000000-xxxx → Plan Entitlements
 *   C0000000-xxxx → Tenant Allowed Origins — bootstrap loopback rows ONLY.
 *                     Not used by any seed file: these ids are allocated by
 *                     `migrations/20260808160000_task_641_bootstrap_loopback_origins`,
 *                     which guarantees the six SYSTEM loopback rows exist in
 * environments that never run the seed.
 *                     Listed here so the block is not handed out twice.
 */

// =============================================================================
// SYSTEM
// =============================================================================

export const SYSTEM_USER_ID = '60000000-0000-0000-0000-000000000000';

// =============================================================================
// TENANTS
// =============================================================================

/**
 * Reserved system tenant — used as the `tenantId` owner for platform-wide rows
 * (system policies, RBAC roles, system AI models / pipelines, system-wide
 * settings) that are NOT customer data. Replaces the previous
 * `tenantId IS NULL` / sentinel-default semantics.
 *
 * DO NOT use this tenant for any customer-facing data.
 */
export const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Global customer tenant — pre-existing seed tenant. Kept for backward
 * compatibility with existing tests and per-tenant default settings.
 */
export const SEED_TENANT_ID = '50000000-0000-0000-0000-000000000000';

export const SEED_CUSTOMER_TENANT_IDS = {
  // ArcaAI is the single retained customer/demo tenant. It exists to back the
  // cross-tenant isolation E2E suite (a "second tenant" to prove 404/scoping
  // contracts). The former 4bits + Mumbai demo tenants were removed.
  ARCAAI: '50000000-0000-0000-0000-000000000001',
} as const;

// =============================================================================
// POLICIES
// =============================================================================

export const SEED_POLICY_IDS = {
  SYSTEM_FULL_ACCESS: '00000000-0000-0000-0001-000000000001',
  RBAC_SYSTEM_MANAGE: '00000000-0000-0000-0001-000000000010',
  TENANT_FULL_ACCESS: '00000000-0000-0000-0001-000000000002',
  RBAC_TENANT_MANAGE: '00000000-0000-0000-0001-000000000011',
  RBAC_DELEGATE: '00000000-0000-0000-0001-000000000012',
  CONSULTATION_OWN_MANAGE: '00000000-0000-0000-0001-000000000020',
  CONSULTATION_READ_ASSIGNED: '00000000-0000-0000-0001-000000000021',
  CONSULTATION_SHARED_PATIENT_READ: '00000000-0000-0000-0001-000000000023',
  CONSULTATION_DEPARTMENT_READ: '00000000-0000-0000-0001-000000000022',
  USER_PROFILE_OWN: '00000000-0000-0000-0001-000000000030',
  API_KEY_OWN_MANAGE: '00000000-0000-0000-0001-000000000031',
  SERVICE_INTEGRATION: '00000000-0000-0000-0001-000000000040',
  FEDERATED_LEARNING_ACCESS: '00000000-0000-0000-0001-000000000041',
  PROMPT_TEMPLATE_MANAGE: '00000000-0000-0000-0001-000000000050',
  GLOBAL_SETTINGS_MANAGE: '00000000-0000-0000-0001-000000000051',
  AUDIT_LOG_READ: '00000000-0000-0000-0001-000000000052',
  STORAGE_UPLOAD: '00000000-0000-0000-0001-000000000060',
} as const;

// =============================================================================
// ROLES
// =============================================================================

export const SEED_ROLE_IDS = {
  // 00000000-0000-0000-0000-000000000001 is a retired legacy role id.
  // Reserved forever — never reuse it for a new role.
  TENANT_ADMIN: '00000000-0000-0000-0000-000000000002',
  // Elevated platform-wide role; the single elevated role recognized by
  // tenant-guards.ELEVATED_ROLES. UUID is stable; Role.name is SUPER_ADMIN.
  SUPER_ADMIN: '00000000-0000-0000-0000-000000000003',
  DOCTOR: '00000000-0000-0000-0000-000000000010',
  NURSE: '00000000-0000-0000-0000-000000000011',
  SERVICE_ACCOUNT: '00000000-0000-0000-0000-000000000012',
  // TASK-1102 AC-12 — department-limited administrator (departments live on each assignment's
  // scopeOverrides.departmentIds).
  DEPARTMENT_ADMIN: '00000000-0000-0000-0000-000000000013',
  DEPARTMENT_HEAD: '00000000-0000-0000-0000-000000000020',
  SENIOR_NURSE: '00000000-0000-0000-0000-000000000021',
} as const;

// =============================================================================
// USERS
// =============================================================================

export const SEED_USER_IDS = {
  SYSTEM: SYSTEM_USER_ID,
  // Seeded `super_admin` user (login identifier); carries the SUPER_ADMIN role.
  SUPER_ADMIN: '70000000-0000-0000-0000-000000000001',
  TENANT_ADMIN: '70000000-0000-0000-0000-000000000002',
  ARCAAI_ADMIN: '70000000-0000-0000-0000-000000000003',
  DOCTOR: '70000000-0000-0000-0000-000000000010',
  DOCTOR2: '70000000-0000-0000-0000-000000000011',
  DEPT_HEAD: '70000000-0000-0000-0000-000000000012',
  NURSE: '70000000-0000-0000-0000-000000000013',
  SENIOR_NURSE: '70000000-0000-0000-0000-000000000014',
  DOCTOR_SURGERY: '70000000-0000-0000-0000-000000000015',
  DOCTOR_NEURO: '70000000-0000-0000-0000-000000000016',
  DOCTOR_PEDS: '70000000-0000-0000-0000-000000000017',
  DOCTOR_ER: '70000000-0000-0000-0000-000000000018',
  DOCTOR_BREN: '70000000-0000-0000-0000-000000000019',
  DOCTOR_RHEUM: '70000000-0000-0000-0000-000000000020',
  DOCTOR_HEME: '70000000-0000-0000-0000-000000000021',
  DOCTOR_DERM: '70000000-0000-0000-0000-000000000022',
  DOCTOR_DIET: '70000000-0000-0000-0000-000000000023',
  DOCTOR_NEPH: '70000000-0000-0000-0000-000000000024',
  DOCTOR_SONC: '70000000-0000-0000-0000-000000000025',
  DOCTOR_MED: '70000000-0000-0000-0000-000000000026',
  NURSE_CARD: '70000000-0000-0000-0000-000000000027',
  NURSE_MED: '70000000-0000-0000-0000-000000000028',
  SERVICE_ACCOUNT: '70000000-0000-0000-0000-000000000030',
  // One impersonatable DOCTOR + NURSE for the ArcaAI
  // customer tenant. The ~17 clinical users above all live on the Global
  // tenant; tenant admins are confined to their own tenant, so
  // ArcaAI needs its own non-admin clinical users to impersonate.
  ARCAAI_DOCTOR: '70000000-0000-0000-0000-000000000040',
  ARCAAI_NURSE: '70000000-0000-0000-0000-000000000041',
  // One DOCTOR per ArcaAI clinical department (day-1 production coverage).
  // ARCAAI_DOCTOR (Olivia Tan, above) covers General Medicine (GEN); these six
  // cover the remaining ArcaAI departments so every ArcaAI department has a
  // resident clinician. Primary department resolves by (tenantId, code) via
  // PRIMARY_DEPARTMENT_CODE_BY_USERNAME in 91-user.ts.
  ARCAAI_DOCTOR_SURG: '70000000-0000-0000-0000-000000000042',
  ARCAAI_DOCTOR_RHEUM: '70000000-0000-0000-0000-000000000043',
  ARCAAI_DOCTOR_NEUR: '70000000-0000-0000-0000-000000000044',
  ARCAAI_DOCTOR_ORTH: '70000000-0000-0000-0000-000000000045',
  ARCAAI_DOCTOR_HEME: '70000000-0000-0000-0000-000000000046',
  ARCAAI_DOCTOR_BREN: '70000000-0000-0000-0000-000000000047',
} as const;

// =============================================================================
// DEPARTMENTS
// =============================================================================

export const SEED_DEPARTMENT_IDS = {
  // ---------------------------------------------------------------------------
  // Global customer tenant (50000000-…) — the PLATFORM-GENERIC day-1 catalog.
  //
  // OWNER RULING (2026-08-20, OD-8): "what belong to BCMCH keep
  // those in ArcaAI, for SYSTEM and GLOBAL, use different ones."
  //
  // The former Global catalog was EIGHTEEN rows whose first eleven
  // (GEN/NEUR/ORTH/DERM/SURG/BREN/RHEUM/HEME/DIET/NEPH/SONC) duplicated the
  // ArcaAI/BCMCH v1 specialty roster code-for-code, name-for-name — and whose
  // `promptConfig.preferredSections` carried BCMCH's house vocabulary
  // ('BIODATA', 'Fitness for Surgery', 'MDT Plan',
  // 'style_DNA_doctor_department_dermatology'). Because 07a-agent-golden-library
  // promotes THIS array 1:1 onto the SYSTEM tenant, that roster was also the
  // GOLDEN library — i.e. every newly-provisioned tenant inherited another
  // hospital's department list and documentation format on day 1.
  //
  // The replacement is deliberately on a DIFFERENT AXIS: eight CARE SETTINGS
  // rather than clinical specialties. A care setting is something every
  // healthcare organisation has, which is what a platform default must be; a
  // specialty roster is a tenant's own configuration and is now exclusively
  // ArcaAI's (SEED_DEPARTMENT_IDS.*_ARCAAI below). The golden set is the FLOOR a
  // tenant builds on, not a roster it must prune.
  //
  // 4th UUID group 0003 = Global generic care-setting departments. The retired
  // 0000-group slots 001-018 are NOT reused: within the
  // `70000000-0000-0000-0000-…` prefix, slots 019+ already belong to
  // SEED_USER_IDS, so that block is not extensible, and re-pointing a retired
  // slot at a different code would collide with rows in long-lived dev DBs.
  OPD: '70000000-0000-0000-0003-000000000001',
  IPD: '70000000-0000-0000-0003-000000000002',
  ER: '70000000-0000-0000-0003-000000000003',
  PERI: '70000000-0000-0000-0003-000000000004',
  RAD: '70000000-0000-0000-0003-000000000005',
  LAB: '70000000-0000-0000-0003-000000000006',
  BEH: '70000000-0000-0000-0003-000000000007',
  PEDS: '70000000-0000-0000-0003-000000000008',
  // ArcaAI customer-tenant CLINICAL departments (;
  // completed to v1 parity by).
  //
  // The ArcaAI tenant carries the ELEVEN v1 clinical departments — and exactly
  // eleven. v1 has no Department table; its department set is defined by what
  // its TEXT recognises, and BOTH authoritative sources on the running v1 pod
  // agree on eleven: `DEPT_VISIT_SCHEMAS` (22 = 11 × {new_referral, followup})
  // and `select_prompt_template` (11 branches). The v1 keys map to the codes
  // below as: breast_endocrine→BREN, dermatology→DERM, dietetics→DIET,
  // hematology→HEME, medicine→GEN, nephrology→NEPH, neurology→NEUR,
  // orthopedics→ORTH, rheumatology→RHEUM, surgery→SURG,
  // surgical_oncology→SONC.
  //
  // Each is wired via the LEGACY Department prompt-id columns
  // (newPatientPromptId / revisitPromptId) to its own APPROVED, per-visit-type
  // `PromptTemplate`s (see 07b-arcaai-clinical-templates.ts).
  // `preSummaryPromptId` is deliberately NULL on every one of them: pre-summary
  // has no department axis.
  //
  // The first seven ALSO carry a per-visit-type default `DepartmentAgent`
  // (ARCAAI_TENANT_AGENTS in 07a-agent-golden-library.ts),
  // binding the same ids. The four added by Phase 8b carry NO default agent —
  // the visit-type columns are the v1-faithful path and an agent tier adds
  // nothing here.
  //
  // GEN_ARCAAI is RETAINED (existing consultation / user / DNA / audit seed
  // references point at it) and REPURPOSED as General Medicine. The former
  // CARD_ARCAAI / ER_ARCAAI demo departments were retired.
  //
  // 4th UUID group 0001 = ArcaAI tenant; trailing slot 001 = General Medicine
  // (kept), 010-015 = the six specialty departments added by,
  // 016-019 = the four added by.
  GEN_ARCAAI: '70000000-0000-0000-0001-000000000001',
  SURG_ARCAAI: '70000000-0000-0000-0001-000000000010',
  RHEUM_ARCAAI: '70000000-0000-0000-0001-000000000011',
  NEUR_ARCAAI: '70000000-0000-0000-0001-000000000012',
  ORTH_ARCAAI: '70000000-0000-0000-0001-000000000013',
  HEME_ARCAAI: '70000000-0000-0000-0001-000000000014',
  BREN_ARCAAI: '70000000-0000-0000-0001-000000000015',
  DERM_ARCAAI: '70000000-0000-0000-0001-000000000016',
  DIET_ARCAAI: '70000000-0000-0000-0001-000000000017',
  NEPH_ARCAAI: '70000000-0000-0000-0001-000000000018',
  SONC_ARCAAI: '70000000-0000-0000-0001-000000000019',
} as const;

// =============================================================================
// API KEYS
// =============================================================================

export const SEED_API_KEY_IDS = {
  SDK_DOCTOR: '60000000-0000-0000-0000-000000000001',
  SDK_DOCTOR2: '60000000-0000-0000-0000-000000000002',
  WEBHOOK_ADMIN: '60000000-0000-0000-0000-000000000003',
  SERVICE_ACCOUNT: '60000000-0000-0000-0000-000000000004',
  SDK_ARCAAI: '60000000-0000-0000-0000-000000000005',
  REVOKED_DOCTOR: '60000000-0000-0000-0000-000000000006',
  SDK_SURGERY: '60000000-0000-0000-0000-000000000007',
  INTEGRATION_ARCAAI: '60000000-0000-0000-0000-000000000008',
  EXPIRED_DOCTOR2: '60000000-0000-0000-0000-000000000009',
} as const;

export const SEED_API_KEY_RAW = {
  SDK_DOCTOR: 'hope_sk_test_a5c5e56x54c4437fbd6ce7dee9_631238',
  SDK_DOCTOR2: 'hope_sk_test_b7d8f67y65d5548gce8df8eef0_742349',
  WEBHOOK_ADMIN: 'hope_wh_test_c8e9g78z76e6659hdf9eg9ffg1_853460',
  SERVICE_ACCOUNT: 'hope_sa_test_d9f0h89a87f7760ieg0fh0ggh2_964571',
  SDK_ARCAAI: 'hope_sk_test_e0g1i90b98g8871jfh1gi1hhi3_075682',
  REVOKED_DOCTOR: 'hope_sk_test_f1h2j01c09h9982kgi2hj2iij4_186793',
  SDK_SURGERY: 'hope_sk_test_g2i3k12d10i0093lhj3ik3jjk5_297804',
  INTEGRATION_ARCAAI: 'hope_ig_test_h3j4l23e21j1104mik4jl4kkl6_308915',
  EXPIRED_DOCTOR2: 'hope_sk_test_i4k5m34f32k2215njl5km5llm7_419026',
} as const;

// =============================================================================
// SERVICE ACCOUNTS ( machine identity — seeded by)
//
// A ServiceAccount is the THIRD credential class. It shares no mechanism with
// the `ApiKey` block above: its own `svc:*` scope namespace, its own issuance
// path, its own guard branch — and so its own id block.
//
// NOTE ON SECRETS: unlike `SEED_API_KEY_RAW`, there is deliberately NO raw
// secret constant for a PRODUCTION path. The dev/test fixture secret below is
// gated exactly like the demo API keys (`shouldSeedApiKeys()` → NODE_ENV
// development|test only). Outside dev/test the seed creates the ROW with an
// unguessable, immediately-discarded secret, so the account exists, is visible
// with its scopes, and becomes usable through `POST /admin/service-accounts/
// id/rotate` — which is the only honest answer given rule that the
// secret is shown once and never persisted recoverably.
// =============================================================================

export const SEED_SERVICE_ACCOUNT_IDS = {
  /** ArcaAI tenant-bound administration identity. */
  ARCAAI_ADMIN: 'e0000000-0000-0000-0000-000000000001',
} as const;

/**
 * Public, NON-SECRET client identifiers. Deterministic so an e2e spec or a dev
 * script can name the account without first reading it back from the database.
 * The runtime mints these as `hope_svc_<24 hex>` (`ServiceAccountService.
 * create`); these follow the same shape so nothing has to special-case them.
 */
export const SEED_SERVICE_ACCOUNT_CLIENT_IDS = {
  ARCAAI_ADMIN: 'hope_svc_a4ca1a11ad3141b0c0de0001',
} as const;

/**
 * DEV/TEST ONLY fixture secrets. Double-gated exactly like `SEED_API_KEY_RAW`:
 * the phase is skipped outside `NODE_ENV` development/test AND the seed
 * function re-checks. Carrying `_test_` in the value keeps the intent visible
 * to a secret scanner and to a human reading a log line.
 */
export const SEED_SERVICE_ACCOUNT_DEV_SECRETS = {
  ARCAAI_ADMIN: 'hope_svcsec_test_4f0b1d7a2e6c48b39a15d0c7e2f83b6104d9a7c5e18f2b6039d4c8a71e0b5f2d',
} as const;

// =============================================================================
// PROMPT TEMPLATES
// =============================================================================

// Mirrors TEMPLATE_IDS in 07-prompt-template.ts. The 22 BCMCH/v1-format
// specialty template ids (SURGERY/MEDICINE/BREN/RHEUM/ORTH/NEUR/HEME/DERM/DIET/
// NEPH/SONC x {new referral, revisit}) were retired from the Global catalog by
// and are NOT re-listed here: those bodies live on the tenant they
// belong to, as ARCAAI_CLINICAL_TEMPLATE_IDS in 07b-arcaai-clinical-templates.ts.
// The Global generic replacements are TEMPLATE_IDS.GENERIC_* (block 0003).
export const SEED_TEMPLATE_IDS = {
  SYSTEM_DEFAULT: '71000000-0000-0000-0000-000000000001',
  SOAP_SUMMARY: '71000000-0000-0000-0000-000000000002',
  DNA_ANALYSIS: '71000000-0000-0000-0000-000000000003',
  CARD_CUSTOM: '71000000-0000-0000-0000-000000000004',
  TEXT_SYSTEM_BASE: '71000000-0000-0000-0000-000000000005',
  TEXT_SYSTEM_ER: '71000000-0000-0000-0000-000000000006',
  TEXT_SYSTEM_PEDS: '71000000-0000-0000-0000-000000000007',
  TEXT_SYSTEM_CARD: '71000000-0000-0000-0000-000000000008',
  TEXT_SYSTEM_PSYCH: '71000000-0000-0000-0000-000000000009',
  JSON_ENFORCEMENT: '71000000-0000-0000-0000-000000000024',
  CORRECTIVE_RETRY: '71000000-0000-0000-0000-000000000025',
  PRE_SUMMARY_SYSTEM: '71000000-0000-0000-0000-000000000026',
  PREVIOUS_VISIT_SYSTEM: '71000000-0000-0000-0000-000000000027',
  CATCHALL_SOAP: '71000000-0000-0000-0000-000000000036',
  PRE_SUMMARY_DEFAULT: '71000000-0000-0000-0000-000000000040',
} as const;

// =============================================================================
// SYSTEM PLATFORM-DEFAULT PROMPT TEMPLATES (`…-0004-…` block)
//
// Owned by the SYSTEM tenant and readable by EVERY tenant (PromptTemplate /
// PromptVersion joined `SYSTEM_SHARED_READ_MODELS`), so
// a tenant with no configuration of its own still resolves a governed prompt.
// Distinct from the `…-0002-…` golden LIBRARY (which is a per-tenant CLONE
// source): these rows are resolved DIRECTLY, by explicit id, from
// `SYSTEM_DEFAULTS` in PromptResolutionService.
// =============================================================================

export const SYSTEM_LIVE_SOAP_TEMPLATE_ID = '71000000-0000-0000-0004-000000000001';
export const SYSTEM_LIVE_SOAP_VERSION_ID = '72000000-0000-0000-0004-000000000001';

/**
 * RESERVED for: the department-free pre-summary
 * fork served to NATIVE callers. Declared here so the id is claimed and cannot
 * be reused; D2 seeds the row and flips the native call sites to
 * `preSummaryVariant: 'dept-free'`. Nothing resolves it before then.
 */
export const SYSTEM_DEPT_FREE_PRE_SUMMARY_TEMPLATE_ID = '71000000-0000-0000-0004-000000000002';
export const SYSTEM_DEPT_FREE_PRE_SUMMARY_VERSION_ID = '72000000-0000-0000-0004-000000000002';

/**
 * TASK-1001 (OD-8) — the SYSTEM promoted copy of the OUTPUT LANGUAGE POLICY
 * (`07-prompt-template.ts`), the reference-set row every new tenant clones and
 * its note-writing agents point at. Not a `SYSTEM_DEFAULTS` pointer: it is
 * reached only through the agents' `instruction.fragments[]`.
 */
export const SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID = '71000000-0000-0000-0004-000000000003';
export const SYSTEM_OUTPUT_LANGUAGE_POLICY_VERSION_ID = '72000000-0000-0000-0004-000000000003';

/**
 * TASK-930 §8.3 — the SYSTEM promoted copy of the General Medicine consultation summary
 * (`07-prompt-template.ts`), bound by the SYSTEM `general-medicine-summarization` agent.
 *
 * TASK-1001 — MOVED here from `…-0004-000000000002`. TASK-930 declared it in `07-prompt-template.ts`
 * on the slot this block had already reserved for the department-free pre-summary (above), and
 * `seedDeptFreePreSummaryDefault` runs AFTER `seedPromptTemplate`, so every fresh database ended
 * with the PRE-SUMMARY body in that row — and the SYSTEM agent (and every tenant's clone of it)
 * froze the pre-summary prompt as its running note. `…002` belongs to the pre-summary alone;
 * `prompt-seed-id-uniqueness.test.ts` now fails on any id two seeded rows share.
 */
export const SYSTEM_GENERAL_MEDICINE_SUMMARY_TEMPLATE_ID = '71000000-0000-0000-0004-000000000004';
export const SYSTEM_GENERAL_MEDICINE_SUMMARY_VERSION_ID = '72000000-0000-0000-0004-000000000004';

// Version IDs are generated dynamically — one per template.
// Use helper: SEED_VERSION_ID(n) → '72000000-0000-0000-0000-' + n.toString().padStart(12, '0')
export const SEED_VERSION_ID = (n: number): string => `72000000-0000-0000-0000-${n.toString().padStart(12, '0')}`;

// =============================================================================
// DNA WRITING STYLE
// =============================================================================

export const SEED_DNA_REPORT_IDS = {
  REPORT_DOCTOR_OLD: '73000000-0000-0000-0000-000000000001',
  REPORT_DOCTOR: '73000000-0000-0000-0000-000000000002',
  REPORT_DOCTOR2: '73000000-0000-0000-0000-000000000003',
  REPORT_DEPT_HEAD: '73000000-0000-0000-0000-000000000004',
  REPORT_SURGERY: '73000000-0000-0000-0000-000000000005',
  REPORT_NEURO: '73000000-0000-0000-0000-000000000006',
  REPORT_BREN: '73000000-0000-0000-0000-000000000007',
  REPORT_RHEUM: '73000000-0000-0000-0000-000000000008',
} as const;

// =============================================================================
// CONSULTATIONS (for e2e testing)
//
// Seeded in 09-consultation.ts:
//   GEN_COMPLETED, GEN_REOPENED, CARD_NEW, SURG_NEW, SURG_FOLLOWUP,
//   NEUR_REFERRAL, PEDS_COMPLETED, ER_RECORDING, CARD_CROSS_DEPT
//   + customer-tenant: ARCAAI_GEN_{NEW,REVISIT} (doc-08 F1)
//
// Reserved (ID allocated, not yet seeded in 09-consultation.ts):
//   CARD_REVISIT, BREN_NEW, RHEUM_NEW, RHEUM_REVISIT, HEME_NEW,
//   DERM_NEW, DIET_NEW, NEPH_NEW, SONC_NEW
// =============================================================================

export const SEED_CONSULTATION_IDS = {
  // --- Seeded ---
  GEN_COMPLETED: '90000000-0000-0000-0000-000000000001',
  GEN_REOPENED: '90000000-0000-0000-0000-000000000002',
  CARD_NEW: '90000000-0000-0000-0000-000000000003',
  SURG_NEW: '90000000-0000-0000-0000-000000000005',
  SURG_FOLLOWUP: '90000000-0000-0000-0000-000000000006',
  NEUR_REFERRAL: '90000000-0000-0000-0000-000000000007',
  PEDS_COMPLETED: '90000000-0000-0000-0000-000000000016',
  ER_RECORDING: '90000000-0000-0000-0000-000000000017',
  CARD_CROSS_DEPT: '90000000-0000-0000-0000-000000000018',
  // --- Reserved (not yet seeded — used by audit-log and prompt-template seeds) ---
  CARD_REVISIT: '90000000-0000-0000-0000-000000000004',
  BREN_NEW: '90000000-0000-0000-0000-000000000008',
  RHEUM_NEW: '90000000-0000-0000-0000-000000000009',
  RHEUM_REVISIT: '90000000-0000-0000-0000-000000000010',
  HEME_NEW: '90000000-0000-0000-0000-000000000011',
  DERM_NEW: '90000000-0000-0000-0000-000000000012',
  DIET_NEW: '90000000-0000-0000-0000-000000000013',
  NEPH_NEW: '90000000-0000-0000-0000-000000000014',
  SONC_NEW: '90000000-0000-0000-0000-000000000015',
  // --- Customer-tenant consultations (seeded in 09-consultation.ts) ---
  // 4th UUID group encodes the customer tenant (0001 ArcaAI).
  ARCAAI_GEN_NEW: '90000000-0000-0000-0001-000000000001',
  ARCAAI_GEN_REVISIT: '90000000-0000-0000-0001-000000000002',
} as const;

// Context item IDs are generated with a helper for scalability.
// Format: 91000000-0000-0000-0000-XXXXXXXXXXXX
export const SEED_CTX_ID = (n: number): string => `91000000-0000-0000-0000-${n.toString().padStart(12, '0')}`;

export const SEED_CONTEXT_ITEM_IDS = {
  // --- Seeded in 09-consultation.ts ---
  GEN_TRANSCRIPT: SEED_CTX_ID(1),
  GEN_RAW_SUMMARY: SEED_CTX_ID(2),
  GEN_AUDIO: SEED_CTX_ID(3),
  GEN_MODIFIED_SUMMARY: SEED_CTX_ID(4),
  GEN_CASE_NOTE: SEED_CTX_ID(5),
  GEN_PRE_SUMMARY: SEED_CTX_ID(6),
  GEN_REOPENED_TRANSCRIPT: SEED_CTX_ID(7),
  GEN_REOPENED_WORKNOTE: SEED_CTX_ID(8),
  CARD_TRANSCRIPT: SEED_CTX_ID(10),
  CARD_WORKNOTE: SEED_CTX_ID(11),
  CARD_PRE_SUMMARY: SEED_CTX_ID(12),
  CARD_CROSS_TRANSCRIPT: SEED_CTX_ID(14),
  SURG_TRANSCRIPT: SEED_CTX_ID(20),
  SURG_AUDIO: SEED_CTX_ID(21),
  SURG_CASE_NOTE: SEED_CTX_ID(22),
  SURG_FOLLOWUP_TRANSCRIPT: SEED_CTX_ID(24),
  NEUR_TRANSCRIPT: SEED_CTX_ID(30),
  PEDS_TRANSCRIPT: SEED_CTX_ID(110),
  PEDS_RAW_SUMMARY: SEED_CTX_ID(111),
  PEDS_AUDIO: SEED_CTX_ID(112),
  ER_AUDIO: SEED_CTX_ID(120),
  // --- Reserved (ID allocated, not yet seeded in 09-consultation.ts) ---
  CARD_REVISIT_TRANSCRIPT: SEED_CTX_ID(13),
  SURG_RAW_SUMMARY: SEED_CTX_ID(23),
  BREN_TRANSCRIPT: SEED_CTX_ID(40),
  BREN_RAW_SUMMARY: SEED_CTX_ID(41),
  RHEUM_TRANSCRIPT: SEED_CTX_ID(50),
  RHEUM_RAW_SUMMARY: SEED_CTX_ID(51),
  RHEUM_REVISIT_TRANSCRIPT: SEED_CTX_ID(52),
  HEME_TRANSCRIPT: SEED_CTX_ID(60),
  DERM_TRANSCRIPT: SEED_CTX_ID(70),
  DIET_TRANSCRIPT: SEED_CTX_ID(80),
  NEPH_TRANSCRIPT: SEED_CTX_ID(90),
  SONC_TRANSCRIPT: SEED_CTX_ID(100),
  // Historical case notes for DNA testing (doctor Smith - GEN)
  DNA_CASE_NOTE_SMITH_1: SEED_CTX_ID(200),
  DNA_CASE_NOTE_SMITH_2: SEED_CTX_ID(201),
  DNA_CASE_NOTE_SMITH_3: SEED_CTX_ID(202),
  DNA_CASE_NOTE_SMITH_4: SEED_CTX_ID(203),
  DNA_CASE_NOTE_SMITH_5: SEED_CTX_ID(204),
  // Historical case notes for DNA testing (doctor Patel - SURG)
  DNA_CASE_NOTE_PATEL_1: SEED_CTX_ID(210),
  DNA_CASE_NOTE_PATEL_2: SEED_CTX_ID(211),
  DNA_CASE_NOTE_PATEL_3: SEED_CTX_ID(212),
  DNA_CASE_NOTE_PATEL_4: SEED_CTX_ID(213),
  DNA_CASE_NOTE_PATEL_5: SEED_CTX_ID(214),
  // Historical case notes for DNA testing (doctor Doe - CARD)
  DNA_CASE_NOTE_DOE_1: SEED_CTX_ID(220),
  DNA_CASE_NOTE_DOE_2: SEED_CTX_ID(221),
  DNA_CASE_NOTE_DOE_3: SEED_CTX_ID(222),
  DNA_CASE_NOTE_DOE_4: SEED_CTX_ID(223),
  DNA_CASE_NOTE_DOE_5: SEED_CTX_ID(224),
  // --- Customer-tenant transcripts (seeded in 09-consultation.ts) ---
  // 4th UUID group encodes the customer tenant (0001 ArcaAI).
  ARCAAI_GEN_NEW_TRANSCRIPT: '91000000-0000-0000-0001-000000000001',
  ARCAAI_GEN_REVISIT_TRANSCRIPT: '91000000-0000-0000-0001-000000000002',
} as const;

export const SEED_SUMMARY_META_IDS = {
  GEN_SUMMARY: '92000000-0000-0000-0000-000000000001',
  SURG_SUMMARY: '92000000-0000-0000-0000-000000000002',
  BREN_SUMMARY: '92000000-0000-0000-0000-000000000003',
  RHEUM_SUMMARY: '92000000-0000-0000-0000-000000000004',
  PEDS_SUMMARY: '92000000-0000-0000-0000-000000000005',
} as const;

export const SEED_AUDIO_RECORDING_IDS = {
  GEN_AUDIO: '93000000-0000-0000-0000-000000000001',
  SURG_AUDIO: '93000000-0000-0000-0000-000000000002',
  PEDS_AUDIO: '93000000-0000-0000-0000-000000000003',
  ER_AUDIO: '93000000-0000-0000-0000-000000000004',
} as const;

// =============================================================================
// USER VOICE PROFILES
//
// Deterministic voice-enrollment rows for the two primary seed doctors so the
// Voice Profile playground, the active-profile diarization seeding, and the
// `voiceProfileSeeded` indicator are demonstrable out-of-the-box. The embedding
// column is pgvector `vector(256)` (Unsupported by the Prisma client), so the
// rows are written with raw SQL in 91-user.ts. One ACTIVE + one inactive per
// doctor — the DB enforces at most one active per user via a partial unique
// index, so exactly one id per doctor carries `isActive: true`.
// =============================================================================

export const SEED_VOICE_PROFILE_IDS = {
  DOCTOR_ACTIVE: '97000000-0000-0000-0000-000000000001',
  DOCTOR_INACTIVE: '97000000-0000-0000-0000-000000000002',
  DOCTOR2_ACTIVE: '97000000-0000-0000-0000-000000000003',
  DOCTOR2_INACTIVE: '97000000-0000-0000-0000-000000000004',
  // One ACTIVE enrollment for the ArcaAI customer-tenant
  // doctor so voice-enrollment demos are populated for the customer tenant,
  // not just the Global-tenant doctors above.
  ARCAAI_DOCTOR_ACTIVE: '97000000-0000-0000-0001-000000000001',
} as const;

// =============================================================================
// TRANSCRIPTION JOBS
// =============================================================================
// ASR job-queue rows across the full status lifecycle so the admin "jobs"
// views and EU analytics are populated. The 4th UUID group encodes the owning
// tenant (0000=Global/SEED, 0001=ArcaAI); every row references a real seeded
// ASR pipeline (FK) and a real seeded consultation (soft ref) in the SAME
// tenant. Idempotent upsert-by-id.
// =============================================================================

export const SEED_TRANSCRIPTION_JOB_IDS = {
  // Global customer tenant (SEED_TENANT_ID) — full lifecycle coverage.
  GEN_COMPLETED: '98000000-0000-0000-0000-000000000001',
  NEUR_PROCESSING: '98000000-0000-0000-0000-000000000002',
  ER_QUEUED: '98000000-0000-0000-0000-000000000003',
  CARD_FAILED: '98000000-0000-0000-0000-000000000004',
  // ArcaAI customer tenant — at least one completed + one queued.
  ARCAAI_COMPLETED: '98000000-0000-0000-0001-000000000001',
  ARCAAI_QUEUED: '98000000-0000-0000-0001-000000000002',
} as const;

// =============================================================================
// CONTEXT ITEM VERSIONS (for summary edit history)
// =============================================================================

export const SEED_CONTEXT_VERSION_IDS = {
  // GEN_COMPLETED — raw summary edit history (v1 initial AI, v2 doctor correction)
  GEN_SUMMARY_V1: '94000000-0000-0000-0000-000000000001',
  GEN_SUMMARY_V2: '94000000-0000-0000-0000-000000000002',
  // GEN_COMPLETED — modified summary (v1 initial user edit)
  GEN_MODIFIED_SUMMARY_V1: '94000000-0000-0000-0000-000000000003',
  // GEN_COMPLETED — transcript (v1 initial)
  GEN_TRANSCRIPT_V1: '94000000-0000-0000-0000-000000000004',
  // GEN_COMPLETED — case note (v1 initial)
  GEN_CASE_NOTE_V1: '94000000-0000-0000-0000-000000000005',
  // GEN_COMPLETED — pre-summary (v1 initial)
  GEN_PRE_SUMMARY_V1: '94000000-0000-0000-0000-000000000006',
  // CARD_NEW — worknote edit history (v1 initial, v2 addendum)
  CARD_WORKNOTE_V1: '94000000-0000-0000-0000-000000000010',
  CARD_WORKNOTE_V2: '94000000-0000-0000-0000-000000000011',
  // CARD_NEW — transcript (v1 initial)
  CARD_TRANSCRIPT_V1: '94000000-0000-0000-0000-000000000012',
  // CARD_NEW — pre-summary (v1 initial)
  CARD_PRE_SUMMARY_V1: '94000000-0000-0000-0000-000000000013',
  // SURG_NEW — case note edit history (v1 initial, v2 post-op addendum)
  SURG_CASE_NOTE_V1: '94000000-0000-0000-0000-000000000020',
  SURG_CASE_NOTE_V2: '94000000-0000-0000-0000-000000000021',
  // SURG_NEW — transcript (v1 initial)
  SURG_TRANSCRIPT_V1: '94000000-0000-0000-0000-000000000022',
  // PEDS_COMPLETED — raw summary (v1 initial)
  PEDS_SUMMARY_V1: '94000000-0000-0000-0000-000000000030',
  // PEDS_COMPLETED — transcript (v1 initial)
  PEDS_TRANSCRIPT_V1: '94000000-0000-0000-0000-000000000031',
} as const;

// =============================================================================
// NAMED ENTITIES (NER results)
// =============================================================================

export const SEED_NAMED_ENTITY_IDS = {
  GEN_MED_AMOXICILLIN: '95000000-0000-0000-0000-000000000001',
  GEN_MED_PARACETAMOL: '95000000-0000-0000-0000-000000000002',
  GEN_COND_PNEUMONIA: '95000000-0000-0000-0000-000000000003',
  GEN_PROC_CHEST_XRAY: '95000000-0000-0000-0000-000000000004',
  GEN_ANAT_RIGHT_LOWER_LOBE: '95000000-0000-0000-0000-000000000005',
  PEDS_MED_AMOXICILLIN: '95000000-0000-0000-0000-000000000006',
  PEDS_COND_OTITIS_MEDIA: '95000000-0000-0000-0000-000000000007',
  PEDS_ANAT_TYMPANIC_MEMBRANE: '95000000-0000-0000-0000-000000000008',
} as const;

// =============================================================================
// GLOBAL SETTINGS (per-tenant general, feature-flags, stt)
// =============================================================================

export const SEED_GLOBAL_SETTING_IDS = {
  // ArcaAI — general
  ARCAAI_MAX_CONCURRENT_SESSIONS: '85000000-0000-0000-0001-000000000001',
  ARCAAI_DEFAULT_LANGUAGE: '85000000-0000-0000-0001-000000000002',
  ARCAAI_SESSION_TIMEOUT: '85000000-0000-0000-0001-000000000003',
  // ArcaAI — feature-flags
  ARCAAI_FF_TRANSCRIPTION: '85000000-0000-0000-0001-000000000010',
  ARCAAI_FF_DNA_STYLE: '85000000-0000-0000-0001-000000000011',
  ARCAAI_FF_CROSS_CHAIN: '85000000-0000-0000-0001-000000000012',
  ARCAAI_FF_NER: '85000000-0000-0000-0001-000000000013',
  ARCAAI_FF_CODE_SWITCHING: '85000000-0000-0000-0001-000000000014',
  // ArcaAI — stt
  ARCAAI_STT_MODEL: '85000000-0000-0000-0001-000000000020',
  ARCAAI_STT_VAD: '85000000-0000-0000-0001-000000000021',
  // ArcaAI — text Azure deployment-name (non-secret)
  // ARCAAI_TEXT_PROVIDER (…030) / ARCAAI_TEXT_MODEL (…031) /
  // ARCAAI_GUARDRAIL_* (…033-035) / ARCAAI_UX_TEXT_PROVIDER_MODELS (…043)
  // retired (rows swept to DELETED); ids stay reserved — never reuse them.
  ARCAAI_TEXT_AZURE_DEPLOYMENT: '85000000-0000-0000-0001-000000000032',
  // ArcaAI — ux-constants
  ARCAAI_UX_LOCAL_ASR_MODELS: '85000000-0000-0000-0001-000000000040',
  ARCAAI_UX_LOCAL_VAD_MODELS: '85000000-0000-0000-0001-000000000041',
  ARCAAI_UX_LOCAL_NOISE_SUPPRESSION_MODELS: '85000000-0000-0000-0001-000000000042',
  ARCAAI_UX_GUARDRAIL_PROVIDER_MODELS: '85000000-0000-0000-0001-000000000044',

  // Global tenant — general
  GLOBAL_MAX_CONCURRENT_SESSIONS: '85000000-0000-0000-0000-000000000001',
  GLOBAL_DEFAULT_LANGUAGE: '85000000-0000-0000-0000-000000000002',
  GLOBAL_SESSION_TIMEOUT: '85000000-0000-0000-0000-000000000003',
  // Global tenant — feature-flags
  GLOBAL_FF_TRANSCRIPTION: '85000000-0000-0000-0000-000000000010',
  GLOBAL_FF_DNA_STYLE: '85000000-0000-0000-0000-000000000011',
  GLOBAL_FF_CROSS_CHAIN: '85000000-0000-0000-0000-000000000012',
  GLOBAL_FF_NER: '85000000-0000-0000-0000-000000000013',
  GLOBAL_FF_CODE_SWITCHING: '85000000-0000-0000-0000-000000000014',
  // Global tenant — stt
  GLOBAL_STT_MODEL: '85000000-0000-0000-0000-000000000020',
  GLOBAL_STT_VAD: '85000000-0000-0000-0000-000000000021',
  // Global tenant — text Azure deployment-name (non-secret)
  // GLOBAL_TEXT_PROVIDER (…030) / GLOBAL_TEXT_MODEL (…031) /
  // GLOBAL_GUARDRAIL_* (…033-035) / GLOBAL_UX_TEXT_PROVIDER_MODELS (…043)
  // retired (rows swept to DELETED); ids stay reserved — never reuse them.
  GLOBAL_TEXT_AZURE_DEPLOYMENT: '85000000-0000-0000-0000-000000000032',
  // Global tenant — ux-constants (static model lists for UI dropdowns)
  GLOBAL_UX_LOCAL_ASR_MODELS: '85000000-0000-0000-0000-000000000040',
  GLOBAL_UX_LOCAL_VAD_MODELS: '85000000-0000-0000-0000-000000000041',
  GLOBAL_UX_LOCAL_NOISE_SUPPRESSION_MODELS: '85000000-0000-0000-0000-000000000042',
  GLOBAL_UX_GUARDRAIL_PROVIDER_MODELS: '85000000-0000-0000-0000-000000000044',
  GLOBAL_LOCKED_CONFIG_PATHS: '85000000-0000-0000-0000-000000000050',

  // Consultation sharing feature flag
  GLOBAL_FF_CONSULTATION_SHARING: '85000000-0000-0000-0000-000000000015',
  ARCAAI_FF_CONSULTATION_SHARING: '85000000-0000-0000-0001-000000000015',

  ARCAAI_LOCKED_CONFIG_PATHS: '85000000-0000-0000-0001-000000000050',

  // Per-tenant admin-console menu-order default
  // (namespace `arcaai-admin`, key `menuOrder`). Seeds the TENANT tier of the
  // resolver's USER → TENANT → DEFAULT precedence. Suffix `051` mirrors the
  // `050` locked-config-paths numbering; the 4th UUID group encodes the tenant.
  // Named GLOBAL_TENANT_* so the key is not read as the retired GLOBAL_ADMIN
  // role token. Sibling for the ArcaAI tenant stays ARCAAI_ADMIN_MENU_ORDER.
  GLOBAL_TENANT_ADMIN_MENU_ORDER: '85000000-0000-0000-0000-000000000051',
  ARCAAI_ADMIN_MENU_ORDER: '85000000-0000-0000-0001-000000000051',

  // Platform capability for local raw-stream dual-capture. A single
  // `locked` row owned by SYSTEM_TENANT_ID (the reserved platform tenant). The
  // 4th UUID group `0002` is a fresh system-tenant block (roles use `0000`,
  // policies `0001`). Read flat-by-key from the AppSettings boot cache.
  SYSTEM_FF_LOCAL_RAW_CAPTURE: '00000000-0000-0000-0002-000000000001',

  // RETIRED (TASK-1006): the nightly SYSTEM-template resync sweep they
  // controlled reconciled a tenant's ASR pipeline catalog against SYSTEM
  // templates — that whole catalogue is gone (`agentSlug` is the only
  // selector), so the two rows are no longer emitted. Ids stay reserved in
  // the same `0002` system-tenant block as the capability flag above, like
  // every other retired block.
  SYSTEM_PIPELINE_TEMPLATE_RESYNC_ENABLED: '00000000-0000-0000-0002-000000000002',
  SYSTEM_PIPELINE_TEMPLATE_RESYNC_CRON: '00000000-0000-0000-0002-000000000003',

  // DB-backed rate-limit config (platform tenant only; gateway-wide).
  RATE_LIMIT_ENABLED: '85000000-0000-0000-0000-000000000300',
  RATE_LIMIT_TIER_DEFAULT_LIMIT: '85000000-0000-0000-0000-000000000301',
  RATE_LIMIT_TIER_DEFAULT_TTL: '85000000-0000-0000-0000-000000000302',
  RATE_LIMIT_TIER_STRICT_LIMIT: '85000000-0000-0000-0000-000000000303',
  RATE_LIMIT_TIER_STRICT_TTL: '85000000-0000-0000-0000-000000000304',
  RATE_LIMIT_TIER_HEAVY_LIMIT: '85000000-0000-0000-0000-000000000305',
  RATE_LIMIT_TIER_HEAVY_TTL: '85000000-0000-0000-0000-000000000306',
  RATE_LIMIT_TIER_RELAXED_LIMIT: '85000000-0000-0000-0000-000000000307',
  RATE_LIMIT_TIER_RELAXED_TTL: '85000000-0000-0000-0000-000000000308',
  // TASK-993: the per-principal bucket (OD-2) and the breach posture (D-2).
  // Same `0300` rate-limit block, continuing the sequence.
  RATE_LIMIT_PRINCIPAL_ENABLED: '85000000-0000-0000-0000-000000000309',
  RATE_LIMIT_PRINCIPAL_LIMIT: '85000000-0000-0000-0000-000000000310',
  RATE_LIMIT_PRINCIPAL_TTL: '85000000-0000-0000-0000-000000000311',
  RATE_LIMIT_LOCKOUT_ENABLED: '85000000-0000-0000-0000-000000000312',

  // Entitlements enforcement kill-switch (platform tenant only).
  // Seeded OFF (Q9); flip per-env to turn quota/feature enforcement on.
  ENTITLEMENTS_ENABLED: '85000000-0000-0000-0000-000000000400',

  // TenantUsageMeter reconcile-sweep kill-switch (platform
  // tenant only). Same `0400` block as ENTITLEMENTS_ENABLED; seeded OFF by
  // default, env-driven ON for a fresh DEV/STAGING database (OQ3) via
  // METERING_RECONCILE_ENABLED_DEFAULT — mirrors ENTITLEMENTS_ENABLED_DEFAULT.
  METERING_RECONCILE_ENABLED: '85000000-0000-0000-0000-000000000401',
} as const;

// =============================================================================
// PLAN ENTITLEMENTS (platform-wide per-plan default matrix)
// =============================================================================
// One row per TenantPlan (the `plan` column is @unique). NOT tenant-scoped —
// a platform reference table like Role/Permission. Values mirror
// packages/applications/src/services/entitlements/entitlements.constants.ts
// (PLAN_ENTITLEMENT_DEFAULTS) — kept in sync manually (the database package
// must not depend on @arcaai/applications).
// =============================================================================

export const SEED_PLAN_ENTITLEMENT_IDS = {
  STARTER: 'B0000000-0000-0000-0000-000000000001',
  PRO: 'B0000000-0000-0000-0000-000000000003',
  ENTERPRISE: 'B0000000-0000-0000-0000-000000000004',
} as const;

// =============================================================================
// AUDIT LOG ENTRIES
// =============================================================================

export const SEED_AUDIT_LOG_IDS = {
  LOGIN_SUPER_ADMIN: 'A0000000-0000-0000-0000-000000000001',
  LOGIN_DOCTOR: 'A0000000-0000-0000-0000-000000000002',
  CREATE_USER_NURSE: 'A0000000-0000-0000-0000-000000000003',
  ASSIGN_ROLE_DOCTOR: 'A0000000-0000-0000-0000-000000000004',
  CREATE_APIKEY: 'A0000000-0000-0000-0000-000000000005',
  CREATE_CONSULTATION: 'A0000000-0000-0000-0000-000000000006',
  UPDATE_CONSULTATION_STATUS: 'A0000000-0000-0000-0000-000000000007',
  GENERATE_SUMMARY: 'A0000000-0000-0000-0000-000000000008',
  EDIT_SUMMARY: 'A0000000-0000-0000-0000-000000000009',
  REOPEN_CONSULTATION: 'A0000000-0000-0000-0000-000000000010',
  // Per-customer-tenant audit logs
  ARCAAI_LOGIN_ADMIN: 'A0000000-0000-0000-0001-000000000001',
  ARCAAI_CREATE_DEPT: 'A0000000-0000-0000-0001-000000000002',
  ARCAAI_CREATE_CONSULTATION: 'A0000000-0000-0000-0001-000000000003',
  ARCAAI_UPDATE_SETTINGS: 'A0000000-0000-0000-0001-000000000004',
  ARCAAI_ASSIGN_ROLE: 'A0000000-0000-0000-0001-000000000005',
} as const;

// =============================================================================
// ARCAAI CONSULTATION CONTEXT SCHEMAS (TASK-951)
//
// The `79000000-...-0001-...` slot of the context-schema block documented at
// the top of this file (`0002` SYSTEM, `0000` Global, `0001` ArcaAI); the
// pinned v1 `ConsultationContextSchemaVersion` snapshots mirror at
// `89000000-...`.
//
// STATIC ids rather than a derivation, because these two rows are AUTHORED for
// ArcaAI (`07g-arcaai-two-schemas.ts`) rather than cloned: `cloneId` /
// `noteContextSchemaIdFor` exist to make a COPY's id reproducible from its
// source, and there is no source here. The one derivation they do share is
// that the version id is the schema id with the `79` prefix swapped for `89`,
// exactly as `noteContextSchemaVersionIdFor` does for the note context -- one
// numbering scheme, not two.
//
// Slots `...-000000000010` (`consultation_gen_arcaai`) and
// `...-000000000011` (`consultation_rheum_arcaai`) belonged to the two
// DEPARTMENT-scoped rows TASK-951 RETIRED (OD-9). They are burned, never
// reused: a re-seed of an environment that still carries them has to be able
// to tell a retired row from a new one by id alone.
// =============================================================================

export const SEED_ARCAAI_CONTEXT_SCHEMA_IDS = {
  /** `arcaai_realtime_transcription` -- the standalone transcription agent's schema. */
  REALTIME_TRANSCRIPTION: '79000000-0000-0000-0001-000000000020',
  /** `arcaai_consultation_scribe` -- ArcaAI's TENANT default; the 11 consultation workflows trigger on it. */
  CONSULTATION_SCRIBE: '79000000-0000-0000-0001-000000000021',
} as const;

/** The pinned v1 snapshot of a schema above -- its id with the `79` prefix swapped for `89`. */
export const arcaaiContextSchemaVersionIdFor = (schemaId: string): string => `89${schemaId.slice(2)}`;

export const SEED_ARCAAI_CONTEXT_SCHEMA_VERSION_IDS = {
  REALTIME_TRANSCRIPTION: arcaaiContextSchemaVersionIdFor(SEED_ARCAAI_CONTEXT_SCHEMA_IDS.REALTIME_TRANSCRIPTION),
  CONSULTATION_SCRIBE: arcaaiContextSchemaVersionIdFor(SEED_ARCAAI_CONTEXT_SCHEMA_IDS.CONSULTATION_SCRIBE),
} as const;

// =============================================================================
// WORKFLOW DEFINITIONS ( model; seeds the platform default)
// =============================================================================

export const SEED_WORKFLOW_DEFINITION_IDS = {
  PLATFORM_DEFAULT_SUMMARIZATION: '99000000-0000-0000-0000-000000000001',
} as const;

// =============================================================================
// CONSENT GRANTS (consent-abac Phase 6)
//
// Seeded in 22-consent-grant.ts: EXTERNAL_TOOL_LOOKUP / STYLE_LEARNING /
// QUALITY_REVIEW grants for the demo patients in 09-consultation.ts.
// AI_DOCUMENTATION / HISTORY_RETRIEVAL are NOT seeded here — those two are
// already covered, for every pre-existing (tenant, patient) pair, by the
// legacy-grant backfill inside migration
// 20260816030000_task_712_consent_grant (Q2 option (a)). Seeding them again
// here would either collide with the partial-unique-active-grant index or
// require an idempotency check that duplicates the migration's own; the
// three purposes below are the ones the backfill deliberately did NOT cover
// (nothing gated on them at the time that migration shipped).
// =============================================================================

export const SEED_CONSENT_GRANT_IDS = {
  // Global tenant demo patients (PAT_001..PAT_007 in 09-consultation.ts).
  PAT_001_TOOL_LOOKUP: 'F0000000-0000-0000-0000-000000000001',
  PAT_001_STYLE_LEARNING: 'F0000000-0000-0000-0000-000000000002',
  PAT_001_QUALITY_REVIEW: 'F0000000-0000-0000-0000-000000000003',
  PAT_002_TOOL_LOOKUP: 'F0000000-0000-0000-0000-000000000004',
  PAT_002_STYLE_LEARNING: 'F0000000-0000-0000-0000-000000000005',
  PAT_002_QUALITY_REVIEW: 'F0000000-0000-0000-0000-000000000006',
  PAT_003_TOOL_LOOKUP: 'F0000000-0000-0000-0000-000000000007',
  PAT_003_STYLE_LEARNING: 'F0000000-0000-0000-0000-000000000008',
  PAT_003_QUALITY_REVIEW: 'F0000000-0000-0000-0000-000000000009',
  PAT_004_TOOL_LOOKUP: 'F0000000-0000-0000-0000-00000000000a',
  PAT_004_STYLE_LEARNING: 'F0000000-0000-0000-0000-00000000000b',
  PAT_004_QUALITY_REVIEW: 'F0000000-0000-0000-0000-00000000000c',
  PAT_005_TOOL_LOOKUP: 'F0000000-0000-0000-0000-00000000000d',
  PAT_005_STYLE_LEARNING: 'F0000000-0000-0000-0000-00000000000e',
  PAT_005_QUALITY_REVIEW: 'F0000000-0000-0000-0000-00000000000f',
  PAT_006_TOOL_LOOKUP: 'F0000000-0000-0000-0000-000000000010',
  PAT_006_STYLE_LEARNING: 'F0000000-0000-0000-0000-000000000011',
  PAT_006_QUALITY_REVIEW: 'F0000000-0000-0000-0000-000000000012',
  PAT_007_TOOL_LOOKUP: 'F0000000-0000-0000-0000-000000000013',
  PAT_007_STYLE_LEARNING: 'F0000000-0000-0000-0000-000000000014',
  PAT_007_QUALITY_REVIEW: 'F0000000-0000-0000-0000-000000000015',
  // ArcaAI customer tenant demo patient (PAT-20260221-101).
  ARCAAI_PAT_101_TOOL_LOOKUP: 'F0000000-0000-0000-0001-000000000001',
  ARCAAI_PAT_101_STYLE_LEARNING: 'F0000000-0000-0000-0001-000000000002',
  ARCAAI_PAT_101_QUALITY_REVIEW: 'F0000000-0000-0000-0001-000000000003',
} as const;

// =============================================================================
// PLATFORM HIDDEN AGENTS (TASK-974 D-1)
// =============================================================================

/**
 * The lineage keys of the SYSTEM-tenant agents that serve a PLATFORM CAPABILITY for every tenant
 * and are therefore never cloned into one.
 *
 * MIRRORED, not imported. The authority is `PLATFORM_HIDDEN_AGENTS`
 * (`packages/applications/src/services/agent/platform-hidden-agents.ts`), which also records each
 * slug's task and why it is platform-owned — but `packages/applications` sits ABOVE this package
 * in the dependency graph, so it cannot be read from here. The same shape
 * `AgentRepository.PLATFORM_HIDDEN_AGENT_SLUGS` uses one tier down, for the same reason.
 *
 * Parity is PROVEN, not trusted: `platform-hidden-agents.test.ts` in the applications package
 * asserts all three lists are the same set. Adding a slug in one place and not here would hand
 * every seeded tenant an editable copy of a platform agent — with the platform admin's model in
 * it — which is exactly the drift that made this constant necessary.
 *
 * Read by `26-tenant-reference-set.ts`. It does NOT stop the agent being SEEDED: `25-agents.ts`
 * writes the Global authored row and the SYSTEM promoted copy exactly as it does for the others.
 */
export const PLATFORM_HIDDEN_AGENT_SLUGS: readonly string[] = ['dna-writing-style-analyst'] as const;
