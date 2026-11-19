// Feature availability — the ONE place a platform admin decides which features
// exist, per tenant.
//
// ── WHY THIS CATEGORY EXISTS (TASK-932 R-8, D-3) ─────────────────────────────
// "Feature Flags" used to name three unrelated things at once: env-tier gates
// nobody could write (`feature-flags.descriptors.ts`), consultation-pipeline
// kill-switches and tuning knobs (`consultation-gates.descriptors.ts`), and a
// legacy `GlobalSetting` namespace of advisory rows with no reader at all.
// Three surfaces, one word, and no admin could tell which of them a toggle
// belonged to. The category is dissolved; what remains is this one, whose
// membership test is sharp:
//
//   a `Feature Availability` key answers "does this capability exist for this
//   tenant?" — nothing else. It is `global-kv` (so it changes without a
//   redeploy), boolean, and resolved by the standard tenant → SYSTEM cascade.
//
// A capacity knob, a threshold, a cron, an emergency stop, a credential — none
// of those belong here, however boolean they look. `harness.loop.emergencyStop`
// is the worked counter-example: its polarity is inverted (true = STOP), so a
// checkbox column headed "available" would read backwards for it. It lives in
// `Platform Operations`.
//
// ── globalOnly, and why `maxScope: 'tenant'` is not a contradiction ──────────
// Every key here is `globalOnly: true`: the PLATFORM decides what a tenant may
// see and use, and a tenant that could grant itself a feature is not being
// gated. `maxScope: 'tenant'` is the orthogonal question — WHERE a row may
// live — and it is what lets a platform admin roll a feature out one tenant at
// a time. Same pairing, same reasoning, as
// `consultation.realtime.graphExecutor.enabled` (owner decision 2026-09-05).
//
// A key whose CONSUMER has no tenant in hand stays `maxScope: 'system'` rather
// than advertising a per-tenant row that could never be enforced —
// `registration.selfSignupEnabled` is the one such key here (its routes are
// `@Public()`, so there is no tenant to resolve against). The matrix screen
// renders those rows with the tenant columns disabled instead of pretending.
//
// ── KILL-SWITCH POLARITY ────────────────────────────────────────────────────
// `SettingsRegistry.killSwitches()` THROWS at assembly for any kill-switch that
// defaults ON, so `killSwitch: true` appears here only on the default-OFF keys.
// `workflowExposure.enabled` ships ON (TASK-890 J7-5) and therefore carries no
// marker — the same rule, not an exception to it.
//
// ── THE FOUR CONSOLE GATES ARE VISIBILITY, NOT AUTHORISATION (D-2) ──────────
// `console.*` keys decide whether a screen is offered in the admin console (nav
// entry + a 404 on the route). They are NOT an authorisation boundary: the
// gateway routes behind those screens stay ability-gated exactly as before, and
// turning a console gate off never widens or narrows what an API or SDK caller
// may do. Say so in the label, so nobody mistakes one for a permission.

import { SettingDescriptor, SettingScope } from '../registry.types';

/** The server-side taxonomy bucket the matrix screen and its endpoints select on. */
export const FEATURE_AVAILABILITY_CATEGORY = 'Feature Availability';

// Key constants for the consumers that RESOLVE these gates. Exported so a
// reader names the key once and the registry owns the spelling -- the
// `consultation-gates.constants.ts` shape, for the same reason: a dotted string
// typed twice is a gate that silently stops gating when one copy is edited.
export const REGISTRATION_SELF_SIGNUP_ENABLED_KEY = 'registration.selfSignupEnabled';
export const WORKFLOW_EXPOSURE_ENABLED_KEY = 'workflowExposure.enabled';
export const LIVE_DOC_GROUNDEDNESS_ENABLED_KEY = 'liveDoc.groundedness.enabled';
// TASK-870 item 12 — the two directory-sync capabilities, one per directory API.
// Gated SEPARATELY because a tenant provisions them separately (a Google service
// account with delegated directory scopes is a different act from an Azure AD app
// registration), so "enabled" is never one answer for both.
export const TENANT_IDP_GOOGLE_DIRECTORY_ENABLED_KEY = 'tenantIdp.googleDirectory.enabled';
export const TENANT_IDP_MS_GRAPH_ENABLED_KEY = 'tenantIdp.msGraph.enabled';
// TASK-1023 OD-2 — whether a tenant admin may manage the model registry. Read by
// `ModelRegistryAccessService` and reported by `GET admin/ai-models/access`; it
// grants NO write today (OD-1) — it is the seam a later ticket flips.
export const MODEL_REGISTRY_TENANT_MANAGEMENT_ENABLED_KEY = 'modelRegistry.tenantManagement.enabled';
// TASK-1150 A-1 — whether a tenant may hold its own OpenAI-compatible endpoints.
export const TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY = 'tenantSelfHostedInference.enabled';

/**
 * TASK-932 S2-4 — the two legacy `feature-flags` `GlobalSetting` keys that were
 * genuinely ENFORCED, adopted into the registry so they cascade and so a
 * platform admin can see and set them in one place.
 *
 * THEY KEEP THEIR HYPHENATED LEGACY SPELLING, deliberately.
 * `enable-local-raw-capture` is an SDK WIRE-CONTRACT key — `@arcaai/vox` reads
 * it as `TENANT_CONFIG_KEYS.ENABLE_LOCAL_RAW_CAPTURE` off the synthetic row
 * `GET /tenant/me/config` appends — so renaming it would break a published SDK
 * for a cosmetic gain. And both keys already name SEEDED ROWS: a rename orphans
 * those rows (they would govern nothing while the new key resolved to its code
 * default), which is precisely the silent flip a settings registry exists to
 * prevent. The dotted↔env 1:1 (`toEnvVarName`) does not apply to either — both
 * are DB-addressed `global-kv` keys with no env var, like `rate-limit.enabled`.
 */
export const CONSULTATION_SHARING_ENABLED_KEY = 'enable-consultation-sharing';
export const LOCAL_RAW_CAPTURE_ENABLED_KEY = 'enable-local-raw-capture';

/**
 * The four CONSOLE visibility gates, named so Lane N's `useFeatureGates()` and
 * the nav config select on constants rather than on literals.
 */
export const CONSOLE_FEATURE_KEYS = {
  toolsMcp: 'console.tools.mcp.enabled',
  mlflow: 'console.mlflow.enabled',
  agenticPolicy: 'console.agenticPolicy.enabled',
  workflowHarness: 'console.workflowHarness.enabled',
} as const;

interface FeatureSpec {
  key: string;
  label: string;
  description: string;
  /** The code default — the last fallback in the cascade. */
  default: boolean;
  /**
   * Deepest scope a row may live at. `tenant` (the norm here) is what makes the
   * per-tenant matrix column writable; `system` marks a key whose consumer has
   * no tenant in hand, so a tenant row could never be enforced.
   */
  maxScope?: SettingScope;
  /**
   * Legacy env name(s) this gate still honours as an override — forwarded to
   * `SettingDescriptor.envOverride` so the name reaches `turbo.json#globalEnv`
   * without being rendered into an operator-facing env file (TASK-940).
   */
  envOverride?: readonly string[];
}

const FEATURES: FeatureSpec[] = [
  // ── Console visibility gates (TASK-932 R-4, R-10, R-14) ───────────────────
  {
    key: CONSOLE_FEATURE_KEYS.toolsMcp,
    label: 'Tools & MCP (console)',
    description:
      'Offers the Tools & MCP screen in the admin console (nav entry + route). VISIBILITY ONLY — `admin/mcp-servers` stays ability-gated for API and SDK callers, and the harness runtime MCP path is governed by `HarnessPolicy.mcpToolsEnabled` (OD-11), not by this key. Defaults OFF: a platform admin turns it on per tenant, or platform-wide.',
    default: false,
  },
  {
    key: CONSOLE_FEATURE_KEYS.mlflow,
    label: 'MLflow (console)',
    description:
      'Offers the MLflow screen under AI services (nav entry + route). VISIBILITY ONLY — the MLflow deployment and its own auth are unaffected. Defaults OFF.',
    default: false,
  },
  {
    key: CONSOLE_FEATURE_KEYS.agenticPolicy,
    label: 'Agentic policy (console)',
    description:
      'Offers the policy-editing tabs of the Agentic policy screen, the authoritative editor for `harness/policy/global` + `harness/live/config`. The screen itself (nav entry + route) and its Instructions tab are always shown (TASK-1168 OD-14); only the policy tabs sit behind this key. VISIBILITY ONLY — the harness policy routes stay ability-gated. Defaults OFF.',
    default: false,
  },
  {
    key: CONSOLE_FEATURE_KEYS.workflowHarness,
    label: 'Workflow & Harness (console)',
    description:
      'Offers the whole Workflow & Harness domain in the admin console — harness policy, harness observability and harness workflows (nav domain + routes). Workflow runs are NOT behind it: the run history stays visible whatever this says (TASK-1080 F-05). VISIBILITY ONLY — every route behind it stays ability-gated, and workflow EXECUTION is unaffected. Defaults OFF.',
    default: false,
  },

  // ── Migrated off `tier: 'env'` (TASK-932 D-4) ─────────────────────────────
  {
    key: REGISTRATION_SELF_SIGNUP_ENABLED_KEY,
    label: 'Self-service registration',
    description:
      "Gates the public self-signup routes: `RegisterController` answers 404 (not 403) when off, so the endpoint's existence is not disclosed. MIGRATED from `REGISTRATION_SELF_SIGNUP_ENABLED` to `global-kv`, so it flips without a redeploy. `maxScope: 'system'` and not `tenant`: both routes are `@Public()` and carry no tenant context, so a per-tenant row could never be enforced — declaring one would advertise a control that does nothing.",
    default: false,
    maxScope: 'system',
  },
  {
    key: WORKFLOW_EXPOSURE_ENABLED_KEY,
    label: 'Workflow exposure plane (public invoke)',
    description:
      'Gates the whole `/api/v1/workflows/:slug/…` public-invoke surface — a 404 (existence not disclosed) while off, the same posture as `registration.selfSignupEnabled`. MIGRATED from `WORKFLOW_EXPOSURE_ENABLED` to `global-kv`, and it gains a per-tenant row: `WorkflowExposureService` already resolves a tenant on every call, so a platform admin can withdraw the plane from ONE tenant without taking it from everyone. SHIPS ON: the original precondition ("API-key scope enforcement must be verified end-to-end before this ships enabled") was discharged by TASK-757 (`@ForbidApiKey()` enforced ahead of the scope check, plus the boot audit that refuses startup when an admin route declares an API-key scope) and TASK-776 (the route-authz matrix over every route, plus the credential-class depth suites). Left off, a fresh install 404s the entire workflow plane, which is what the pre-production posture — ship complete and ENABLED — exists to avoid. A platform admin turns it off deliberately.',
    default: true,
  },
  // ── Adopted from the legacy `feature-flags` namespace (TASK-932 S2-4) ─────
  {
    key: CONSULTATION_SHARING_ENABLED_KEY,
    label: 'Cross-doctor consultation sharing',
    description:
      "Grants a clinician READ access to another clinician's consultation for a patient they already treat in the same tenant — continuity of care. " +
      'Enforced by `ConsultationController.verifyConsultationAccess` as its LAYER 2, reached only after ownership and the CASL ability have both ' +
      'declined, and never across tenants. This is a genuine authorisation input, NOT a console-visibility gate: turning it off withdraws reads that ' +
      'would otherwise be granted. SHIPS ON, which is what every tenant already has — the seed wrote an explicit `true` row per tenant and OD-1 ' +
      'removes those clones so tenants inherit this default instead. A platform admin withdraws it platform-wide, or from one tenant, from the ' +
      'Feature availability matrix.',
    default: true,
  },
  {
    key: LOCAL_RAW_CAPTURE_ENABLED_KEY,
    label: 'Local raw-audio dual capture (platform capability)',
    description:
      'The PLATFORM half of the browser raw-stream dual-capture capability. What reaches the SDK is this AND the per-tenant ' +
      '`TenantFrontendConfig.captureRawAudio` column, computed server-side and served as the synthetic `enable-local-raw-capture` row on ' +
      "`GET /tenant/me/config` — so `maxScope: 'system'`: the tenant half already has a home, and a tenant row here would be a second competing " +
      'control over one boolean. Ships OFF (raw audio is PHI leaving the processed path); the seeded SYSTEM row carries the deployed posture with ' +
      "`defaultValue: 'false'`, so a reset reverts to the fail-safe — the `pipeline.templateResync.enabled` pattern. Replaces the row-level " +
      '`locked` flag, which said the same thing in a mechanism only this one row used (OD-2).',
    default: false,
    maxScope: 'system',
  },
  {
    key: LIVE_DOC_GROUNDEDNESS_ENABLED_KEY,
    label: 'Live-doc groundedness gate',
    description:
      'Runs the output-side groundedness check on the live-documentation path: the generated note is verified against the source transcript BETWEEN building it and publishing it, so ungrounded segments carry their mark before the clinician reads them. MIGRATED from `LIVE_DOC_GROUNDEDNESS_ENABLED`, which was read ONCE in the `LiveDocumentationService` constructor and therefore needed a restart; it is now resolved per flush against the session tenant, so a rollout is per tenant and immediate. Enabling it requires the guardrail service and its self-hosted NLI model staged — degrade is fail-CLOSED (an unavailable gate marks segments `unverified`, never `grounded`).',
    default: false,
    // Still honoured as an override, seeded in the consumer's constructor so the
    // value before the first per-flush resolve matches what that resolve returns.
    // Declared so `turbo.json#globalEnv` hashes a name the gateway really reads
    // (TASK-940) — never rendered into an operator-facing `.env.sample`.
    envOverride: ['LIVE_DOC_GROUNDEDNESS_ENABLED'],
  },
  // ── TASK-870 item 12 — directory sync, per tenant ────────────────────────────
  //
  // Both MIGRATED from platform-wide env vars (`TENANT_IDP_*_ENABLED`) that were
  // frozen in each provider's CONSTRUCTOR. The freeze needed a redeploy, but the
  // SCOPE was the real defect: directory sync runs against credentials the TENANT
  // provisions itself, so a tenant that had done that work still could not sync
  // until the platform flipped a global switch — and flipping it enabled the
  // capability for EVERY tenant at once. `09-infrastructure-devops.md`
  // §"Tenant-first resolution" is the rule that forbids it.
  //
  // Owner decision (2026-09-10): only a PLATFORM ADMIN manages which features are
  // enabled for each tenant. That is exactly this family's `globalOnly: true`
  // (who may write) × `maxScope: 'tenant'` (where the row lives), so these take
  // the mapper's defaults and carry no bespoke guard.
  {
    key: TENANT_IDP_GOOGLE_DIRECTORY_ENABLED_KEY,
    label: 'Google Workspace directory sync',
    description:
      'Allows this tenant to pre-provision users by pulling its Google Workspace directory. The tenant supplies its own domain-wide-delegated service account and delegates the two read-only directory scopes to it in the Workspace admin console; this gate decides whether the platform will act on that. MIGRATED from `TENANT_IDP_GOOGLE_DIRECTORY_ENABLED`, a platform-wide env var frozen in the provider constructor — so enabling one tenant enabled all of them, and only a redeploy could change it. Checked at enqueue (a refusal is a 400, not a job that fails later) AND in the worker, so turning it off stops work already queued. Ships OFF: a directory pull reads every user in the tenant’s directory, which a platform admin should enable deliberately.',
    default: false,
    envOverride: ['TENANT_IDP_GOOGLE_DIRECTORY_ENABLED'],
  },
  {
    key: TENANT_IDP_MS_GRAPH_ENABLED_KEY,
    label: 'Microsoft Graph directory sync',
    description:
      'Allows this tenant to pre-provision users by pulling its Microsoft Entra ID directory over Graph. The tenant supplies its own Azure AD app registration — distinct from the OIDC login-time client — with admin-consented application permissions (`User.Read.All`, `GroupMember.Read.All`); this gate decides whether the platform will act on that. MIGRATED from `TENANT_IDP_MS_GRAPH_ENABLED`, a platform-wide env var frozen in the provider constructor. Checked at enqueue AND in the worker. Ships OFF, for the same reason as its Google sibling — and gated independently from it, because the two credentials are provisioned independently.',
    default: false,
    envOverride: ['TENANT_IDP_MS_GRAPH_ENABLED'],
  },
  // ── TASK-1023 OD-1 / OD-2 — tenant model-registry management ────────────────
  {
    key: MODEL_REGISTRY_TENANT_MANAGEMENT_ENABLED_KEY,
    label: 'Tenant model-registry management',
    description:
      'Records whether this tenant’s admins may manage the model registry (register, edit, unregister, download jobs). It grants NOTHING yet: registry management is platform-admin only for every tenant, and tenant admins see the registered models read-only whatever this says. The value is reported by `GET admin/ai-models/access` so the console and a later release can act on it. Ships OFF; a platform-wide default with a per-tenant override.',
    default: false,
  },
  // ── TASK-1150 A-1 — tenant self-hosted inference ───────────────────────────
  {
    key: TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY,
    label: 'Tenant self-hosted inference',
    description:
      'Allows this tenant’s admins to add their own OpenAI-compatible endpoints for text, speech-to-text and text-to-speech, and to declare models on them. Those endpoints receive raw PHI with no pseudonymization, so a platform admin can withdraw the capability from one tenant, or platform-wide, without a release. Checked when a connection is saved, tested or given models, and on every request: turning it off also stops the connections already saved, so requests skip them and move to the next model in the chain. They can always be deleted. Ships ON.',
    default: true,
  },
];

export const FEATURE_AVAILABILITY_SETTINGS: SettingDescriptor[] = FEATURES.map<SettingDescriptor>((feature) => ({
  key: feature.key,
  // `global-kv`, present tense: the READER moved in the same change for all
  // three migrated keys, so there is no `targetTier` left to record. The
  // honesty rule of `platform-knobs.descriptors.ts` applies — a catalog that
  // claims a tier its reader does not use is worse than no catalog.
  tier: 'global-kv',
  dataType: 'boolean',
  sensitivity: 'internal',
  maxScope: feature.maxScope ?? 'tenant',
  editableBy: 'GlobalSetting',
  // The PLATFORM decides availability; `maxScope: 'tenant'` decides WHERE the
  // row lives. See the header — the two fields answer different questions.
  globalOnly: true,
  // A feature gate whose value cannot be resolved must behave as its default,
  // never raise: an unreachable control plane may not take a console screen or
  // a public plane down with it. Every default below is the safe end.
  failMode: 'open-to-default',
  ...(feature.default === false ? { killSwitch: true } : {}),
  category: FEATURE_AVAILABILITY_CATEGORY,
  label: feature.label,
  description: feature.description,
  default: feature.default,
  ...(feature.envOverride ? { envOverride: feature.envOverride } : {}),
}));

/** Every feature-availability key, in declaration order. The matrix rows. */
export const FEATURE_AVAILABILITY_KEYS: readonly string[] = FEATURE_AVAILABILITY_SETTINGS.map((d) => d.key);
