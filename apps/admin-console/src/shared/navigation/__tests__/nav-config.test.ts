import { describe, expect, it } from 'vitest';
import type { PermissionRule } from '@/shared/auth/ability';
import { FEATURE_GATE_KEYS, type FeatureGateKey, type FeatureGateMap } from '@/shared/feature-gates/keys';
import {
  activeNavDomainId,
  domainLandingRoute,
  matchNavEntry,
  NAV_DOMAINS,
  NAV_ENTRIES,
  NAV_GROUPS,
  NAV_SECTIONS,
  USER_MENU_ENTRIES,
  visibleNavDomains,
  visibleNavEntries,
  visibleUserMenuEntries,
  type NavDomainId,
  type NavTier,
} from '../nav-config';

const SUPER_ADMIN_RULES: PermissionRule[] = [{ action: 'manage', subject: 'all' }];

// Approximation of the seeded TENANT_ADMIN policy set (tenant-full-access,
// rbac-tenant-manage, prompt-template-manage, audit-log-read).
//
// TASK-954 — deliberately carries the grants that happen to SATISFY a tier
// 10-19 ability gate (`update:Tenant` → /tenants, `manage:Storage` →
// /tenants/storage, `read:AuditLog` → /audit-logs, `read:TenantTelemetry` →
// the Overview screens while they were 10-19). The narrower fixture this
// replaced hid the defect: it pinned "Tenants" and "Audit logs" as EXPECTED
// tenant-admin inventory, and a tenant admin's real rail listed platform
// screens that every one 404'd.
const TENANT_ADMIN_RULES: PermissionRule[] = [
  { action: 'read', subject: 'AuditLog' },
  { action: 'manage', subject: 'Department' },
  { action: 'manage', subject: 'User' },
  { action: 'manage', subject: 'PromptTemplate' },
  { action: 'manage', subject: 'TenantAllowedOrigin' },
  { action: 'manage', subject: 'GlobalSetting' },
  { action: 'manage', subject: 'Storage' },
  { action: 'read', subject: 'TenantTelemetry' },
  { action: 'read,update', subject: 'Tenant' },
  { action: 'read', subject: 'Role' },
  // TASK-1023 — every admin reads the AI-model registry (read-only for a tenant admin).
  { action: 'read', subject: 'AiModel' },
  // TASK-1050 — the seed grants tenant admins their own guardrail on/off rules (`/guardrails`).
  { action: 'read', subject: 'TenantGuardrailPolicy' },
  { action: 'manage', subject: 'TenantGuardrailPolicy' },
  // TASK-1166 — tenant-full-access grants `read:AgentTrajectory` for the own tenant, the gate of
  // `admin/inference-requests` behind Inference activity.
  { action: 'read', subject: 'AgentTrajectory' },
];

/** Every platform-wide feature gate resolved `true` — the "nothing is hidden by the matrix" baseline most ability-only tests want. */
const ALL_GATES_OPEN: FeatureGateMap = Object.fromEntries(FEATURE_GATE_KEYS.map((key) => [key, true]));

describe('NAV_ENTRIES (TASK-932 §3.1 — Platform Ops regrouped, feature gates added)', () => {
  // TASK-932: net zero. `/ai-configuration` ("Speech & Voice") left the rail
  // entirely — its remaining binding retires with the ASR Agent and the route
  // becomes a one-release redirect (see retired-route-redirects.test.tsx) —
  // and `/features` (the feature-availability matrix) joined Platform Ops, so
  // the total and the tier-30-49 count both hold at their pre-ticket values
  // minus one, plus the new tier-10-19 entry: 58 total, 25/9/19/5 by tier
  // (was 24/9/20/5; `/ai-configuration` was tier 30-49, `/features` is
  // tier 10-19). TASK-954 re-tiered the three Overview screens (Dashboard,
  // Monitoring, Releases) from 10-19 to 20-29: 22/12/19/5. TASK-1023 moved
  // AI models from 10-19 to 20-29 (shared, read-only for a tenant admin): 22/13/19/5
  // (the prose above predates the later additions; the asserts below are current).
  // The tier-30-49 Quick start was added after that: 61 total, 22/13/21/5. TASK-1050 added
  // /guardrails (30-49, W3a) and /guardrails/control (10-19, W3c): 63 total, 23/13/22/5.
  // TASK-1070 added /service-accounts (10-19): 65 total, 25/13/22/5.
  // TASK-1166 removed /ai-services and the four per-engine pages (10-19) and added the AI Platform
  // Overview, Task defaults and Inference activity (20-29): 64 total, 21/16/22/5.
  // TASK-1168 (OD-6) added /platform-credentials (10-19): 65 total, 22/16/22/5.
  // TASK-1188 lane 2c added /inference-engines (10-19): 66 total, 23/16/22/5.
  it('covers the full rail map across the four tiers', () => {
    expect(NAV_ENTRIES).toHaveLength(66);
    expect(NAV_ENTRIES.filter((entry) => entry.tier === '10-19')).toHaveLength(23);
    expect(NAV_ENTRIES.filter((entry) => entry.tier === '20-29')).toHaveLength(16);
    expect(NAV_ENTRIES.filter((entry) => entry.tier === '30-49')).toHaveLength(22);
    expect(NAV_ENTRIES.filter((entry) => entry.tier === '50-59')).toHaveLength(5);
    // The two routes moved to the user menu, plus the new /developer/invoke
    // entry (TASK-971 lane E), are accounted for, not lost.
    expect(NAV_ENTRIES.length + USER_MENU_ENTRIES.length).toBe(69);
  });

  it('gates the credential policy on manage:all — every backing key is a globalOnly descriptor', () => {
    const policy = NAV_ENTRIES.find((entry) => entry.route === '/security-policy');

    expect(policy).toBeDefined();
    // Tier 10-19: cross-tenant, never requires a selected working tenant. The
    // gateway 403s a tenant admin regardless of what the nav shows, but showing
    // an entry that always 403s is its own defect.
    expect(policy?.tier).toBe('10-19');
    expect(policy?.required).toEqual([['manage', 'all']]);
    expect(policy?.implemented).toBe(true);
  });

  it('no longer surfaces the developer portal or the account page from the rail', () => {
    const developerRules: PermissionRule[] = [{ action: 'read', subject: 'ApiDocumentation' }];
    expect(visibleNavEntries(developerRules, ['DOCTOR']).map((entry) => entry.route)).not.toContain('/developer');
    expect(visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN']).map((entry) => entry.route)).not.toContain('/account');
  });

  it('keeps the retired per-capability credential screens (/stt-config, /tts-config, /ai-configuration) out of the rail', () => {
    // TASK-932: "Speech & Voice" left the rail entirely — the route now
    // redirects to /agents?task=SPEECH_TO_TEXT (retired-route-redirects.test.tsx).
    for (const route of ['/stt-config', '/tts-config', '/ai-configuration']) {
      expect(NAV_ENTRIES.some((entry) => entry.route === route)).toBe(false);
    }
  });

  it('lists the ONE AI provider screen (TASK-862) and none of the surfaces it absorbed', () => {
    // `/ai-task-defaults` and `/ai-model-defaults` kept a one-release redirect; a redirect is not a
    // navigable destination and has no place in the rail. (`/ai-platform` is the Overview again,
    // TASK-1166 — see the AI Platform describe below.)
    for (const route of ['/ai-task-defaults', '/ai-model-defaults']) {
      expect(NAV_ENTRIES.some((entry) => entry.route === route)).toBe(false);
    }

    const providers = NAV_ENTRIES.find((entry) => entry.route === '/ai-providers');
    expect(providers?.label).toBe('Providers');
    // Tier 20-29: cross-tenant for a super admin (SYSTEM tier), tenant-scoped
    // for a tenant admin — the two tiers of one cascade, one screen.
    expect(providers?.tier).toBe('20-29');
    expect(providers?.domain).toBe('ai-platform');
    // Mirrors `ProviderConnectionController`'s `CanRead`/`CanManage('GlobalSetting')`.
    expect(providers?.required).toEqual([
      ['read', 'GlobalSetting'],
      ['manage', 'GlobalSetting'],
    ]);
    expect(providers?.implemented).toBe(true);
  });

  it('carries no /ai-runtime-profiles entry — the route was removed with AiRuntimeProfile (TASK-862)', () => {
    expect(NAV_ENTRIES.some((entry) => entry.route === '/ai-runtime-profiles')).toBe(false);
  });

  it('no longer lists provider reconciliation — the feature was removed outright (TASK-862)', () => {
    // The route keeps a one-release redirect to `/ai-operations/consumption`,
    // and a redirect has no place in a navigation list.
    expect(NAV_ENTRIES.some((entry) => entry.route === '/ai-operations/reconciliation')).toBe(false);
  });

  it('shares AI models with every admin (tier 20-29, read:AiModel) and folds frontend config into the tenant detail', () => {
    const aiModels = NAV_ENTRIES.find((entry) => entry.route === '/ai-models');
    expect(aiModels?.tier).toBe('20-29');
    expect(aiModels?.required).toEqual([['read', 'AiModel']]);
    expect(NAV_ENTRIES.some((entry) => entry.route === '/tenants/frontend-config')).toBe(false);
  });

  it('exposes /ai-models as an implemented, navigable hub', () => {
    const aiModels = NAV_ENTRIES.find((entry) => entry.route === '/ai-models');
    expect(aiModels?.implemented).toBe(true);
  });

  it('has unique routes, a section per tier, and a unique order within every domain+tier group', () => {
    const routes = NAV_ENTRIES.map((entry) => entry.route);
    expect(new Set(routes).size).toBe(routes.length);
    expect(NAV_SECTIONS.map((section) => section.tier)).toEqual(['10-19', '20-29', '30-49', '50-59']);

    // `order` is "position within domain+tier" (rule: nav-config.ts §NavEntry) —
    // declaration order in NAV_ENTRIES must match it exactly, so a reorder
    // always touches both the field and the array position.
    const byGroup = new Map<string, number[]>();
    for (const entry of NAV_ENTRIES) {
      const key = `${entry.domain}::${entry.tier}`;
      byGroup.set(key, [...(byGroup.get(key) ?? []), entry.order]);
    }
    for (const [group, orders] of byGroup) {
      expect(orders, `${group} orders`).toEqual(orders.map((_, index) => index + 1));
    }
  });

  it('marks every tier-10-19 entry implemented (unhid /ai-models)', () => {
    const byTier = (tier: string) => NAV_ENTRIES.filter((entry) => entry.tier === tier);
    expect(
      byTier('10-19')
        .filter((entry) => !entry.implemented)
        .map((entry) => entry.route),
    ).toEqual([]);
    expect(byTier('20-29').every((entry) => entry.implemented)).toBe(true);
    expect(byTier('30-49').every((entry) => entry.implemented)).toBe(true);
    expect(byTier('50-59').every((entry) => entry.implemented)).toBe(true);
  });

  it('routes every playground entry under /playground; all five demo planes keep an empty ability gate (open to every signed-in caller, BUG-022)', () => {
    const playground = NAV_ENTRIES.filter((entry) => entry.tier === '50-59');
    expect(playground.map((entry) => entry.route)).toEqual([
      '/playground/consultation',
      '/playground/live-transcription',
      '/playground/voice-profiles',
      '/playground/dna-writing-style',
      '/playground/llm',
    ]);
    expect(playground.every((entry) => entry.required.length === 0)).toBe(true);
  });

  describe('console IA cleanup', () => {
    it('retires /prompt-studio (governance moved into the prompt-template Governance tab)', () => {
      expect(NAV_ENTRIES.some((entry) => entry.route === '/prompt-studio')).toBe(false);
      const promptTemplates = NAV_ENTRIES.find((entry) => entry.route === '/prompt-templates');
      expect(promptTemplates?.tier).toBe('30-49');
      expect(promptTemplates?.required).toEqual([['manage', 'PromptTemplate']]);
      expect(promptTemplates?.implemented).toBe(true);
    });

    it('renames /pstudio to /db-studio with unambiguous copy (M-08)', () => {
      expect(NAV_ENTRIES.some((entry) => entry.route === '/pstudio')).toBe(false);
      const dbStudio = NAV_ENTRIES.find((entry) => entry.route === '/db-studio');
      expect(dbStudio?.label).toBe('Database Studio');
      expect(dbStudio?.tier).toBe('10-19');
      expect(dbStudio?.implemented).toBe(true);
    });

    it('keeps /ai-services and the per-engine pages out of the rail — providers are one list (TASK-1166 D-1)', () => {
      for (const route of ['/ai-services', '/ai-services/lm-studio', '/ai-services/vllm', '/ai-services/ollama', '/ai-services/llama-cpp']) {
        expect(NAV_ENTRIES.some((entry) => entry.route === route), `${route} is still in the rail`).toBe(false);
      }
      // MLflow stays where it is (Platform Ops).
      expect(NAV_ENTRIES.find((entry) => entry.route === '/ai-services/mlflow')?.domain).toBe('platform-ops');
    });

    it('keeps every route unique after the rename', () => {
      const routes = NAV_ENTRIES.map((entry) => entry.route);
      expect(new Set(routes).size).toBe(routes.length);
    });

    it('retiers /allowed-origins to tenant scope now that TENANT_ADMIN can manage their own rows', () => {
      const allowedOrigins = NAV_ENTRIES.find((entry) => entry.route === '/allowed-origins');
      expect(allowedOrigins?.tier).toBe('30-49');
      expect(allowedOrigins?.required).toEqual([
        ['read', 'TenantAllowedOrigin'],
        ['manage', 'TenantAllowedOrigin'],
      ]);
      expect(allowedOrigins?.implemented).toBe(true);
    });
  });

  it('ships a unique icon per entry (the icon-collapsed rail renders icons only)', () => {
    for (const entry of NAV_ENTRIES) {
      expect(entry.icon, `${entry.route} is missing an icon`).toBeDefined();
    }
    expect(new Set(NAV_ENTRIES.map((entry) => entry.icon)).size).toBe(NAV_ENTRIES.length);
  });
});

describe('matchNavEntry', () => {
  it('returns an exact match', () => {
    expect(matchNavEntry('/dashboard')?.route).toBe('/dashboard');
  });

  it('returns the parent for a detail route', () => {
    expect(matchNavEntry('/tenants/t-123')?.route).toBe('/tenants');
  });

  it('prefers the longest prefix (/tenants/storage over /tenants)', () => {
    expect(matchNavEntry('/tenants/storage')?.route).toBe('/tenants/storage');
  });

  it('returns undefined for an unknown route', () => {
    expect(matchNavEntry('/does-not-exist')).toBeUndefined();
  });

  it('accepts a custom entries subset', () => {
    const subset = NAV_ENTRIES.filter((e) => e.route === '/tenants/storage');
    expect(matchNavEntry('/tenants/storage', subset)?.route).toBe('/tenants/storage');
    expect(matchNavEntry('/dashboard', subset)).toBeUndefined();
  });
});

describe('visibleNavEntries', () => {
  it('shows a super admin every implemented entry with every gate open (manage:all grants all tiers)', () => {
    const visible = visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], ALL_GATES_OPEN);
    const implemented = NAV_ENTRIES.filter((entry) => entry.implemented);
    expect(visible.map((entry) => entry.route)).toEqual(implemented.map((entry) => entry.route));
  });

  it('shows /ai-models to a super admin now that the hub is implemented', () => {
    expect(visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN']).map((entry) => entry.route)).toContain('/ai-models');
  });

  it('hides super-admin-only entries from tenant admins but keeps shared screens and the playground', () => {
    const visible = visibleNavEntries(TENANT_ADMIN_RULES, ['TENANT_ADMIN'], ALL_GATES_OPEN).map((entry) => entry.route);
    // TASK-954 — the Overview screens are shared: a tenant admin reaches its own
    // dashboard, and the monitoring/releases reads the gateway already served it.
    expect(visible).toContain('/dashboard');
    expect(visible).toContain('/monitoring');
    expect(visible).toContain('/releases');
    // TASK-1023 — the registry is shared (read-only for a tenant admin).
    expect(visible).toContain('/ai-models');
    // TASK-954 — tier 10-19 is hidden from a non-elevated role even when the
    // ability gate is satisfied: the `(global)` route group would 404 the click.
    for (const route of ['/tenants', '/tenants/storage', '/audit-logs', '/entitlements', '/billing']) {
      expect(visible, `${route} is a platform screen and must not reach a tenant admin`).not.toContain(route);
    }
    expect(visible).toContain('/users');
    expect(visible).toContain('/tenant-profile');
    // /account left the rail for the user menu.
    expect(visible).not.toContain('/account');
    expect(visibleUserMenuEntries(TENANT_ADMIN_RULES).map((entry) => entry.route)).toContain('/account');
    expect(visible).toContain('/playground/consultation');
    expect(visible).toContain('/playground/llm');
    // A tenant admin now reaches the retiered allowed-origins screen.
    expect(visible).toContain('/allowed-origins');
  });

  it('never shows a tier-10-19 entry to a non-elevated role, whatever its abilities (TASK-954)', () => {
    // Even `manage:all` on a non-elevated role cannot open a `(global)` screen —
    // the route group judges the ROLE, so the rail must too.
    const visible = visibleNavEntries(SUPER_ADMIN_RULES, ['TENANT_ADMIN'], ALL_GATES_OPEN);
    expect(visible.some((entry) => entry.tier === '10-19')).toBe(false);
    expect(visible.map((entry) => entry.route)).toContain('/dashboard');
    // The same rules on the elevated role reach every tier.
    expect(visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], ALL_GATES_OPEN).some((entry) => entry.tier === '10-19')).toBe(true);
  });

  it('shows an authenticated user with zero grants only the playground in the rail', () => {
    // Every other rail route is ability-gated: /account was the one ungated entry
    // and moved to the user menu, where it still renders. BUG-022 — the playground
    // (empty ability gate, routes open to every signed-in user) is the exception.
    expect(visibleNavEntries([]).map((entry) => entry.route)).toEqual(['/playground/consultation', '/playground/live-transcription', '/playground/voice-profiles', '/playground/dna-writing-style', '/playground/llm']);
    expect(visibleUserMenuEntries([]).map((entry) => entry.route)).toEqual(['/account']);
  });

  it('shows the playground tier to any signed-in role — the nav matches what the route group allows (BUG-022)', () => {
    // An impersonated clinician kept the Playground screen but lost its nav, because tier 50-59
    // was role-gated here while `(console)/playground` admits every signed-in caller (TASK-890 J5).
    expect(visibleNavEntries([], ['DOCTOR']).map((entry) => entry.route)).toEqual(['/playground/consultation', '/playground/live-transcription', '/playground/voice-profiles', '/playground/dna-writing-style', '/playground/llm']);
    expect(visibleNavEntries(null, ['DOCTOR'])).toEqual([]);
  });

  it('shows nothing while permissions are unknown', () => {
    expect(visibleNavEntries(null, ['SUPER_ADMIN'])).toEqual([]);
    expect(visibleNavEntries(undefined)).toEqual([]);
  });

  it('filters unimplemented entries even when the ability grants them', () => {
    const visible = visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], ALL_GATES_OPEN);
    expect(visible.every((entry) => entry.implemented)).toBe(true);
  });

  describe('platform-wide feature gates (TASK-932 §3.2)', () => {
    const GATED_ROUTES: ReadonlyArray<readonly [route: string, key: FeatureGateKey]> = [
      ['/ai-services/mlflow', 'console.mlflow.enabled'],
      ['/tools-mcp', 'console.tools.mcp.enabled'],
      ['/harness/policy', 'console.workflowHarness.enabled'],
      ['/harness/observability', 'console.workflowHarness.enabled'],
      ['/harness/workflows', 'console.workflowHarness.enabled'],
    ];

    it.each(GATED_ROUTES)('carries the %s -> %s gate contract', (route, key) => {
      expect(NAV_ENTRIES.find((entry) => entry.route === route)?.gate).toBe(key);
    });

    it('hides every gated entry when no gate map is supplied at all — undefined fails closed, not "assume on"', () => {
      const visible = visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN']).map((entry) => entry.route);
      for (const [route] of GATED_ROUTES) {
        expect(visible, `${route} must be hidden with no gate map`).not.toContain(route);
      }
    });

    it('hides a gated entry when its key resolves false, even though the ability grants it', () => {
      const gates: FeatureGateMap = { 'console.mlflow.enabled': false };
      expect(visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], gates).map((entry) => entry.route)).not.toContain('/ai-services/mlflow');
    });

    it('shows a gated entry once its key resolves true', () => {
      const gates: FeatureGateMap = { 'console.mlflow.enabled': true };
      expect(visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], gates).map((entry) => entry.route)).toContain('/ai-services/mlflow');
    });

    it('keeps /workflow-runs visible with no gate map — the runs screens are not behind the harness gate (F-05)', () => {
      expect(NAV_ENTRIES.find((entry) => entry.route === '/workflow-runs')?.gate).toBeUndefined();
      const visible = visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN']).map((entry) => entry.route);
      expect(visible).toContain('/workflow-runs');
    });

    it('never affects an ungated entry — the gate map is additive, not a global switch', () => {
      const gates: FeatureGateMap = {};
      const visible = visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], gates).map((entry) => entry.route);
      expect(visible).toContain('/rate-limits');
      expect(visible).toContain('/features');
    });

    it('leaves each gate independent — closing one does not close the others', () => {
      const gates: FeatureGateMap = {
        'console.mlflow.enabled': false,
        'console.agenticPolicy.enabled': true,
        'console.tools.mcp.enabled': true,
        'console.workflowHarness.enabled': true,
      };
      const visible = visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], gates).map((entry) => entry.route);
      expect(visible).not.toContain('/ai-services/mlflow');
      expect(visible).toContain('/agentic-policy');
      expect(visible).toContain('/tools-mcp');
      expect(visible).toContain('/workflow-runs');
    });
  });
});

// ---------------------------------------------------------------------------
// The exhaustive route/domain/tier/order/ability/gate pin (TASK-932 §3.1/§3.2).
//
// Declaration order in `NAV_ENTRIES` IS the render order within a domain+tier
// (nav-config.ts filters preserve array order), so this table doubles as the
// order pin the ticket asks for: a future reorder, re-domain, re-tier or gate
// change must edit BOTH `nav-config.ts` and this table in the same diff.
// ---------------------------------------------------------------------------

type PinnedEntry = readonly [
  route: string,
  domain: NavDomainId,
  tier: NavTier,
  order: number,
  required: ReadonlyArray<readonly [string, string]>,
  gate?: FeatureGateKey,
];

const EXPECTED_NAV_ENTRIES: readonly PinnedEntry[] = [
  // Overview
  // TASK-954 — Overview is tier 20-29: the dashboard route renders the platform
  // dashboard for an elevated session and the tenant dashboard otherwise.
  [
    '/dashboard',
    'overview',
    '20-29',
    1,
    [
      ['manage', 'PlatformMetrics'],
      ['read', 'TenantTelemetry'],
    ],
  ],
  [
    '/monitoring',
    'overview',
    '20-29',
    2,
    [
      ['manage', 'all'],
      ['read', 'TenantTelemetry'],
    ],
  ],
  [
    '/releases',
    'overview',
    '20-29',
    3,
    [
      ['manage', 'all'],
      ['read', 'TenantTelemetry'],
    ],
  ],
  // Tenancy
  [
    '/tenants',
    'tenancy',
    '10-19',
    1,
    [
      ['manage', 'Tenant'],
      ['update', 'Tenant'],
    ],
  ],
  ['/entitlements', 'tenancy', '10-19', 2, [['manage', 'all']]],
  [
    '/tenants/storage',
    'tenancy',
    '10-19',
    3,
    [
      ['manage', 'Tenant'],
      ['read', 'Storage'],
    ],
  ],
  ['/billing', 'tenancy', '10-19', 4, [['manage', 'all']]],
  [
    '/tenant-profile',
    'tenancy',
    '20-29',
    1,
    [
      ['read', 'Tenant'],
      ['update', 'Tenant'],
    ],
  ],
  ['/departments', 'tenancy', '30-49', 1, [['manage', 'Department']]],
  [
    '/checkpoints',
    'tenancy',
    '30-49',
    2,
    [
      ['read', 'TenantCheckpoint'],
      ['manage', 'TenantCheckpoint'],
    ],
  ],
  // Platform Ops — TASK-932 R-2 (moved ahead of AI Platform), R-4 (gained the
  // three gated entries it absorbed from AI Platform / Knowledge & Agents
  // plus the new /features matrix).
  ['/features', 'platform-ops', '10-19', 1, [['manage', 'all']]],
  ['/action-confirmations', 'platform-ops', '10-19', 2, [['manage', 'all']]],
  ['/rate-limits', 'platform-ops', '10-19', 3, [['manage', 'all']]],
  ['/ai-operations/runs', 'platform-ops', '10-19', 4, [['manage', 'all']]],
  ['/ai-operations/metrics', 'platform-ops', '10-19', 5, [['manage', 'all']]],
  ['/ai-operations/consumption', 'platform-ops', '10-19', 6, [['manage', 'all']]],
  ['/queues', 'platform-ops', '10-19', 7, [['manage', 'all']]],
  ['/schedulers', 'platform-ops', '10-19', 8, [['manage', 'all']]],
  ['/audit-logs', 'platform-ops', '10-19', 9, [['read', 'AuditLog']]],
  ['/db-studio', 'platform-ops', '10-19', 10, [['manage', 'all']]],
  ['/agentic-policy', 'platform-ops', '10-19', 11, [['manage', 'all']]],
  ['/ai-services/mlflow', 'platform-ops', '10-19', 12, [['manage', 'all']], 'console.mlflow.enabled'],
  ['/tenant-checkpoints', 'platform-ops', '10-19', 13, [['manage', 'all']]],
  // TASK-1168 OD-6: Model weights and Deployment repository left Providers for their own page.
  ['/platform-credentials', 'platform-ops', '10-19', 14, [['manage', 'all']]],
  [
    '/settings-registry',
    'platform-ops',
    '20-29',
    1,
    [
      ['read', 'GlobalSetting'],
      ['manage', 'GlobalSetting'],
    ],
  ],
  ['/settings', 'platform-ops', '20-29', 2, [['manage', 'GlobalSetting']]],
  ['/tools-mcp', 'platform-ops', '20-29', 3, [['manage', 'McpServer']], 'console.tools.mcp.enabled'],
  [
    '/storage',
    'platform-ops',
    '30-49',
    1,
    [
      ['read', 'Storage'],
      ['manage', 'Storage'],
    ],
  ],
  // AI Platform — TASK-1166: one Providers list, no per-engine pages; the board's order
  // (Overview · Configure · Operate · Safety). Model residency and Guardrail control stay 10-19.
  ['/ai-platform', 'ai-platform', '20-29', 1, [['manage', 'all']]],
  [
    '/ai-providers',
    'ai-platform',
    '20-29',
    2,
    [
      ['read', 'GlobalSetting'],
      ['manage', 'GlobalSetting'],
    ],
  ],
  ['/ai-models', 'ai-platform', '20-29', 3, [['read', 'AiModel']]],
  [
    '/task-defaults',
    'ai-platform',
    '20-29',
    4,
    [
      ['read', 'GlobalSetting'],
      ['manage', 'GlobalSetting'],
    ],
  ],
  ['/ai-activity', 'ai-platform', '20-29', 5, [['read', 'AgentTrajectory']]],
  ['/model-residency', 'ai-platform', '10-19', 1, [['manage', 'all']]],
  // TASK-1050 W3c — the platform admin's guardrail editor (rules, prompts, parameters, monitoring).
  ['/guardrails/control', 'ai-platform', '10-19', 2, [['manage', 'all']]],
  // TASK-1188 lane 2c (OD-7) — the registered inference engines, platform admin only.
  ['/inference-engines', 'ai-platform', '10-19', 3, [['manage', 'all']]],
  // Knowledge & Agents — /tools-mcp left for Platform Ops (TASK-932 R-4).
  // The quick start leads the domain: schema → agent → workflow → assignment in one pass.
  [
    '/quick-start',
    'knowledge-agents',
    '30-49',
    1,
    [
      ['manage', 'Agent'],
      ['manage', 'WorkflowDefinition'],
    ],
  ],
  ['/agents', 'knowledge-agents', '30-49', 2, [['manage', 'Agent']]],
  ['/prompt-templates', 'knowledge-agents', '30-49', 3, [['manage', 'PromptTemplate']]],
  ['/context-schemas', 'knowledge-agents', '30-49', 4, [['manage', 'ConsultationContextSchema']]],
  ['/document-templates', 'knowledge-agents', '30-49', 5, [['manage', 'DocumentTemplate']]],
  ['/knowledge', 'knowledge-agents', '30-49', 6, [['manage', 'KnowledgeDocument']]],
  ['/dna-writing-styles', 'knowledge-agents', '30-49', 7, [['manage', 'DnaWritingStyleReport']]],
  ['/workflow-studio', 'knowledge-agents', '30-49', 8, [['manage', 'WorkflowDefinition']]],
  ['/workflow-studio/assignments', 'knowledge-agents', '30-49', 9, [['manage', 'WorkflowDefinition']]],
  // Clinical
  ['/consent', 'clinical', '30-49', 1, [['manage', 'ConsentGrant']]],
  [
    '/audio/transcription-jobs',
    'clinical',
    '30-49',
    2,
    [
      ['read', 'TranscriptionJob'],
      ['manage', 'Tenant'],
    ],
  ],
  ['/consultations', 'clinical', '30-49', 3, [['manage', 'Consultation']]],
  // Workflow & Harness — the WHOLE domain is gated (TASK-932 R-4).
  [
    '/harness/policy',
    'workflow-harness',
    '30-49',
    1,
    [
      ['read', 'HarnessPolicy'],
      ['manage', 'HarnessPolicy'],
    ],
    'console.workflowHarness.enabled',
  ],
  [
    '/harness/observability',
    'workflow-harness',
    '30-49',
    2,
    [
      ['read', 'HarnessAudit'],
      ['read', 'HarnessEval'],
      ['read', 'HarnessWorkflow'],
    ],
    'console.workflowHarness.enabled',
  ],
  [
    '/harness/workflows',
    'workflow-harness',
    '30-49',
    3,
    [
      ['read', 'HarnessWorkflow'],
      ['manage', 'HarnessWorkflow'],
    ],
    'console.workflowHarness.enabled',
  ],
  ['/workflow-runs', 'workflow-harness', '30-49', 4, [['read', 'WorkflowRun']]],
  // Identity & Access
  ['/security-policy', 'identity-access', '10-19', 1, [['manage', 'all']]],
  ['/service-accounts', 'identity-access', '10-19', 2, [['manage', 'all']]],
  ['/users', 'identity-access', '20-29', 1, [['manage', 'User']]],
  [
    '/rbac/roles',
    'identity-access',
    '20-29',
    2,
    [
      ['read', 'Role'],
      ['manage', 'Role'],
    ],
  ],
  [
    '/rbac/policies',
    'identity-access',
    '20-29',
    3,
    [
      ['read', 'Policy'],
      ['manage', 'Policy'],
    ],
  ],
  [
    '/api-keys',
    'identity-access',
    '20-29',
    4,
    [
      ['read', 'ApiKey'],
      ['manage', 'ApiKey'],
    ],
  ],
  [
    '/identity-providers',
    'identity-access',
    '30-49',
    1,
    [
      ['read', 'TenantIdentityProvider'],
      ['manage', 'TenantIdentityProvider'],
    ],
  ],
  [
    '/allowed-origins',
    'identity-access',
    '30-49',
    2,
    [
      ['read', 'TenantAllowedOrigin'],
      ['manage', 'TenantAllowedOrigin'],
    ],
  ],
  ['/guardrails', 'identity-access', '30-49', 3, [['read', 'TenantGuardrailPolicy']]],
  // Playground — unchanged.
  ['/playground/consultation', 'playground', '50-59', 1, []],
  ['/playground/live-transcription', 'playground', '50-59', 2, []],
  ['/playground/voice-profiles', 'playground', '50-59', 3, []],
  ['/playground/dna-writing-style', 'playground', '50-59', 4, []],
  ['/playground/llm', 'playground', '50-59', 5, []],
];

describe('EXPECTED_NAV_ENTRIES — the full route/domain/tier/order/ability/gate pin', () => {
  it('matches NAV_ENTRIES exactly, in declaration order', () => {
    expect(
      NAV_ENTRIES.map((entry) => [
        entry.route,
        entry.domain,
        entry.tier,
        entry.order,
        entry.required.map(([action, subject]) => [action, subject]),
        entry.gate,
      ]),
    ).toEqual(
      EXPECTED_NAV_ENTRIES.map(([route, domain, tier, order, required, gate]) => [
        route,
        domain,
        tier,
        order,
        required.map(([action, subject]) => [action, subject]),
        gate,
      ]),
    );
  });

  it('pins every entry, matching NAV_ENTRIES', () => {
    expect(EXPECTED_NAV_ENTRIES).toHaveLength(NAV_ENTRIES.length);
  });
});

describe('NAV_DOMAINS (TASK-932 R-2 — Platform Ops moved ahead of AI Platform)', () => {
  it('declares the 9 rail domains in the §3.1 order', () => {
    expect(NAV_DOMAINS.map((domain) => domain.id)).toEqual([
      'overview',
      'tenancy',
      'platform-ops',
      'ai-platform',
      'knowledge-agents',
      'clinical',
      'workflow-harness',
      'identity-access',
      'playground',
    ]);
    expect(new Set(NAV_DOMAINS.map((domain) => domain.order)).size).toBe(NAV_DOMAINS.length);
    expect([...NAV_DOMAINS].sort((a, b) => a.order - b.order).map((domain) => domain.id)).toEqual(NAV_DOMAINS.map((domain) => domain.id));
  });

  it('gives every domain a label and a unique icon', () => {
    for (const domain of NAV_DOMAINS) {
      expect(domain.label, `${domain.id} is missing a label`).toBeTruthy();
      expect(domain.icon, `${domain.id} is missing an icon`).toBeDefined();
    }
    expect(new Set(NAV_DOMAINS.map((domain) => domain.icon)).size).toBe(NAV_DOMAINS.length);
  });

  it('assigns every nav entry to a declared domain', () => {
    const ids = new Set<string>(NAV_DOMAINS.map((domain) => domain.id));
    for (const entry of NAV_ENTRIES) {
      expect(entry.domain, `${entry.route} has no domain`).toBeDefined();
      expect(ids.has(entry.domain), `${entry.route} has an undeclared domain "${entry.domain}"`).toBe(true);
    }
  });

  it('gives every declared domain at least one entry', () => {
    for (const domain of NAV_DOMAINS) {
      expect(NAV_ENTRIES.filter((entry) => entry.domain === domain.id).length, `domain "${domain.id}" has no entries`).toBeGreaterThanOrEqual(1);
    }
  });

  it('partitions the rail routes exactly as EXPECTED_NAV_ENTRIES does', () => {
    const expectedByDomain = new Map<NavDomainId, string[]>();
    for (const [route, domain] of EXPECTED_NAV_ENTRIES) {
      expectedByDomain.set(domain, [...(expectedByDomain.get(domain) ?? []), route]);
    }
    for (const [domain, routes] of expectedByDomain) {
      expect(
        NAV_ENTRIES.filter((entry) => entry.domain === domain)
          .map((entry) => entry.route)
          .sort(),
        `domain "${domain}" membership drifted`,
      ).toEqual([...routes].sort());
    }
  });

  it('keeps domain orthogonal to tier — /storage is tenant-tier but Platform Ops (OD-2)', () => {
    const storage = NAV_ENTRIES.find((entry) => entry.route === '/storage');
    expect(storage?.tier).toBe('30-49');
    expect(storage?.domain).toBe('platform-ops');
    // Two domains deliberately span more than one tier; that is the point.
    const tiersOf = (id: NavDomainId) => new Set(NAV_ENTRIES.filter((entry) => entry.domain === id).map((entry) => entry.tier));
    expect(tiersOf('ai-platform').size).toBeGreaterThan(1);
    expect(tiersOf('platform-ops').size).toBeGreaterThan(1);
  });

  it('separates the storage BROWSER (Platform Ops) from tenant storage CONFIG (Tenancy)', () => {
    expect(NAV_ENTRIES.find((entry) => entry.route === '/storage')?.domain).toBe('platform-ops');
    expect(NAV_ENTRIES.find((entry) => entry.route === '/tenants/storage')?.domain).toBe('tenancy');
  });
});

describe('USER_MENU_ENTRIES — the three routes that leave the rail', () => {
  it('removes /developer, /developer/invoke and /account from the rail', () => {
    expect(NAV_ENTRIES.some((entry) => entry.route === '/developer')).toBe(false);
    expect(NAV_ENTRIES.some((entry) => entry.route === '/developer/invoke')).toBe(false);
    expect(NAV_ENTRIES.some((entry) => entry.route === '/account')).toBe(false);
  });

  it('keeps all three reachable from the topbar user menu with an unchanged gate (AC-2)', () => {
    expect(USER_MENU_ENTRIES.map((entry) => entry.route)).toEqual(['/developer', '/developer/invoke', '/account']);

    const developer = USER_MENU_ENTRIES.find((entry) => entry.route === '/developer');
    expect(developer?.tier).toBe('20-29');
    expect(developer?.required).toEqual([['read', 'ApiDocumentation']]);
    expect(developer?.implemented).toBe(true);

    const account = USER_MENU_ENTRIES.find((entry) => entry.route === '/account');
    expect(account?.tier).toBe('20-29');
    expect(account?.required).toEqual([]);
    expect(account?.implemented).toBe(true);
  });

  it('gives /developer/invoke the same tier and gate as /developer (TASK-971 lane E)', () => {
    const invoke = USER_MENU_ENTRIES.find((entry) => entry.route === '/developer/invoke');
    expect(invoke?.label).toBe('Call an agent or workflow');
    expect(invoke?.tier).toBe('20-29');
    expect(invoke?.required).toEqual([['read', 'ApiDocumentation']]);
    expect(invoke?.implemented).toBe(true);
  });

  it('still resolves all three for the breadcrumb (matchNavEntry spans rail + user menu)', () => {
    expect(matchNavEntry('/developer')?.label).toBe('Developer');
    expect(matchNavEntry('/developer/invoke')?.label).toBe('Call an agent or workflow');
    expect(matchNavEntry('/account')?.label).toBe('Account');
  });

  it('gates the developer portal on the dedicated ApiDocumentation subject, not on manage:all', () => {
    expect(visibleUserMenuEntries([{ action: 'read', subject: 'ApiDocumentation' }]).map((entry) => entry.route)).toEqual([
      '/developer',
      '/developer/invoke',
      '/account',
    ]);
    expect(visibleUserMenuEntries([{ action: 'manage', subject: 'Consultation' }]).map((entry) => entry.route)).toEqual(['/account']);
    // Permissions still loading: nothing is asserted, exactly as the sidebar does.
    expect(visibleUserMenuEntries(null)).toEqual([]);
  });
});

describe('visibleNavDomains (AC-3)', () => {
  it('shows a super admin every domain when every gate is open', () => {
    expect(visibleNavDomains(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], ALL_GATES_OPEN).map((domain) => domain.id)).toEqual(
      NAV_DOMAINS.map((domain) => domain.id),
    );
  });

  it('closing the harness gate hides the harness entries but keeps Workflow Runs (F-05)', () => {
    const gates: FeatureGateMap = { 'console.workflowHarness.enabled': false };
    expect(visibleNavDomains(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], gates).map((domain) => domain.id)).toContain('workflow-harness');
    const routes = visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], gates).filter((entry) => entry.domain === 'workflow-harness').map((entry) => entry.route);
    expect(routes).toEqual(['/workflow-runs']);
    // Platform Ops keeps showing — most of its entries are ungated.
    expect(visibleNavDomains(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], gates).map((domain) => domain.id)).toContain('platform-ops');
  });

  it('derives visibility from the same entry gate the sidebar uses, never a hardcoded list', () => {
    const visible = visibleNavDomains(TENANT_ADMIN_RULES, ['TENANT_ADMIN'], ALL_GATES_OPEN);
    const expected = NAV_DOMAINS.filter((domain) =>
      visibleNavEntries(TENANT_ADMIN_RULES, ['TENANT_ADMIN'], ALL_GATES_OPEN).some((entry) => entry.domain === domain.id),
    );
    expect(visible).toEqual(expected);
    // TASK-954 — Overview is a shared domain now (tenant dashboard, monitoring,
    // releases); the platform-only domains stay platform-only through their entries.
    expect(visible.map((domain) => domain.id)).toContain('overview');
  });

  it('hides a domain whose only routes the caller cannot see', () => {
    const clinicalOnly: PermissionRule[] = [{ action: 'manage', subject: 'Consultation' }];
    // BUG-022 — the playground domain is reachable by every signed-in caller.
    expect(visibleNavDomains(clinicalOnly, ['DOCTOR']).map((domain) => domain.id)).toEqual(['clinical', 'playground']);
  });

  it('shows the playground domain to clinicians as well as admins (BUG-022)', () => {
    const workflowRules: PermissionRule[] = [{ action: 'manage', subject: 'WorkflowDefinition' }];
    expect(visibleNavDomains(workflowRules, ['DOCTOR']).map((domain) => domain.id)).toContain('playground');
    expect(visibleNavDomains(workflowRules, ['TENANT_ADMIN']).map((domain) => domain.id)).toContain('playground');
  });

  it('shows nothing while permissions are unknown', () => {
    expect(visibleNavDomains(null, ['SUPER_ADMIN'])).toEqual([]);
    expect(visibleNavDomains(undefined)).toEqual([]);
  });
});

describe('activeNavDomainId (AC-6 — selection is derived from the URL)', () => {
  const all = [...NAV_ENTRIES];

  it('resolves an exact route to its domain', () => {
    expect(activeNavDomainId('/queues', all)).toBe('platform-ops');
  });

  it('resolves a detail route through its parent entry', () => {
    expect(activeNavDomainId('/tenants/t-123', all)).toBe('tenancy');
  });

  it('prefers the longest prefix, so /tenants/storage keeps its own entry', () => {
    expect(activeNavDomainId('/tenants/storage', all)).toBe('tenancy');
    expect(activeNavDomainId('/workflow-studio/assignments', all)).toBe('knowledge-agents');
  });

  it('follows the domain axis, not the tier axis (OD-2)', () => {
    // Tier 30-49 but domain platform-ops — the divergence OD-2 exists for.
    expect(activeNavDomainId('/storage', all)).toBe('platform-ops');
    // …and the converse: a tier-10-19 route that is NOT AI platform work.
    expect(activeNavDomainId('/rate-limits', all)).toBe('platform-ops');
  });

  it('returns undefined for a route the rail does not own', () => {
    // Both moved to the user menu in Phase A; neither belongs to a domain.
    // /ai-configuration is gone from the rail entirely (TASK-932) — the route
    // now redirects, so it resolves no domain either.
    expect(activeNavDomainId('/account', all)).toBeUndefined();
    expect(activeNavDomainId('/developer', all)).toBeUndefined();
    expect(activeNavDomainId('/ai-configuration', all)).toBeUndefined();
    expect(activeNavDomainId('/nope', all)).toBeUndefined();
  });

  it('is computed against the VISIBLE subset, so a hidden route never selects its domain', () => {
    const clinicalOnly: PermissionRule[] = [{ action: 'manage', subject: 'Consultation' }];
    const visible = visibleNavEntries(clinicalOnly, ['DOCTOR']);
    expect(activeNavDomainId('/consultations', visible)).toBe('clinical');
    expect(activeNavDomainId('/queues', visible)).toBeUndefined();
  });
});

describe('domainLandingRoute (Open Question — a rail click always navigates)', () => {
  it("lands on the domain's first visible entry", () => {
    expect(domainLandingRoute('overview', [...NAV_ENTRIES])).toBe('/dashboard');
    // TASK-932: /features is now the first Platform Ops entry (order 1).
    expect(domainLandingRoute('platform-ops', [...NAV_ENTRIES])).toBe('/features');
  });

  it('needs no special case when a domain has exactly one visible route', () => {
    const clinicalOnly: PermissionRule[] = [{ action: 'manage', subject: 'Consultation' }];
    const visible = visibleNavEntries(clinicalOnly, ['DOCTOR']);
    expect(visible.filter((entry) => entry.domain === 'clinical')).toHaveLength(1);
    // The general rule already lands on that one route — no dead click, and no
    // branch in the rail that only a narrow permission set would ever exercise.
    expect(domainLandingRoute('clinical', visible)).toBe('/consultations');
  });

  it('skips entries the caller cannot see rather than linking to a 403', () => {
    // Every tier-10-19 Platform Ops entry is declared first; a non-elevated
    // caller holding only read:GlobalSetting must land on the settings registry
    // (the first tier-20-29 entry) instead. (TASK-954: a non-elevated role can
    // never see a 10-19 entry, so read:AuditLog alone lands nowhere now.)
    const settingsOnly: PermissionRule[] = [{ action: 'read', subject: 'GlobalSetting' }];
    expect(domainLandingRoute('platform-ops', visibleNavEntries(settingsOnly, ['DOCTOR']))).toBe('/settings-registry');
    expect(domainLandingRoute('platform-ops', visibleNavEntries([{ action: 'read', subject: 'AuditLog' }], ['DOCTOR']))).toBeUndefined();
  });

  it('returns undefined for a domain with nothing visible', () => {
    expect(domainLandingRoute('platform-ops', visibleNavEntries([{ action: 'read', subject: 'AuditLog' }], ['DOCTOR']))).toBeUndefined();
    // BUG-022 — the playground is visible to a clinician, so it lands on its first screen.
    expect(domainLandingRoute('playground', visibleNavEntries([{ action: 'read', subject: 'AuditLog' }], ['DOCTOR']))).toBe('/playground/consultation');
  });
});

describe('AI Platform rail (TASK-1166 — AC-F5)', () => {
  const aiPlatform = (rules: readonly PermissionRule[], roles: readonly string[]) =>
    visibleNavEntries(rules, roles, ALL_GATES_OPEN).filter((entry) => entry.domain === 'ai-platform');

  it('lists exactly the eight items, in the board order, for a platform admin', () => {
    expect(aiPlatform(SUPER_ADMIN_RULES, ['SUPER_ADMIN']).map((entry) => [entry.route, entry.label])).toEqual([
      ['/ai-platform', 'Overview'],
      ['/ai-providers', 'Providers'],
      ['/ai-models', 'Model registry'],
      ['/task-defaults', 'Task defaults'],
      ['/ai-activity', 'Inference activity'],
      ['/model-residency', 'Model residency'],
      ['/guardrails/control', 'Guardrail control'],
      ['/inference-engines', 'Inference engines'],
    ]);
  });

  it('declares the section groups in board order: an unlabelled Overview, then Configure, Operate, Safety', () => {
    expect(NAV_GROUPS.map((group) => [group.id, group.label])).toEqual([
      ['overview', null],
      ['configure', 'Configure'],
      ['operate', 'Operate'],
      ['safety', 'Safety'],
    ]);
    const groupOf = (route: string) => NAV_ENTRIES.find((entry) => entry.route === route)?.group;
    expect(groupOf('/ai-platform')).toBe('overview');
    expect(['/ai-providers', '/ai-models', '/task-defaults'].map(groupOf)).toEqual(['configure', 'configure', 'configure']);
    expect(['/ai-activity', '/model-residency'].map(groupOf)).toEqual(['operate', 'operate']);
    expect(groupOf('/guardrails/control')).toBe('safety');
    // Only AI Platform is grouped; every other domain keeps its tier sub-headers.
    expect(NAV_ENTRIES.filter((entry) => entry.group).every((entry) => entry.domain === 'ai-platform')).toBe(true);
  });

  it('keeps the tiers honest: residency and guardrail control are platform screens, the rest shared', () => {
    const tierOf = (route: string) => NAV_ENTRIES.find((entry) => entry.route === route)?.tier;
    expect(tierOf('/model-residency')).toBe('10-19');
    expect(tierOf('/guardrails/control')).toBe('10-19');
    for (const route of ['/ai-platform', '/ai-providers', '/ai-models', '/task-defaults', '/ai-activity']) {
      expect(tierOf(route), route).toBe('20-29');
    }
  });

  it('hides the Overview from a tenant admin, though its route sits in (shared)', () => {
    expect(NAV_ENTRIES.find((entry) => entry.route === '/ai-platform')?.platformOnly).toBe(true);
    // Even `manage:all` on a non-elevated role does not show it.
    expect(visibleNavEntries(SUPER_ADMIN_RULES, ['TENANT_ADMIN'], ALL_GATES_OPEN).map((entry) => entry.route)).not.toContain('/ai-platform');
    expect(aiPlatform(TENANT_ADMIN_RULES, ['TENANT_ADMIN']).map((entry) => entry.route)).toEqual([
      '/ai-providers',
      '/ai-models',
      '/task-defaults',
      '/ai-activity',
    ]);
  });

  it('calls the registry "Models" for a tenant admin and "Model registry" for a platform admin', () => {
    const label = (roles: readonly string[]) =>
      visibleNavEntries(TENANT_ADMIN_RULES, roles, ALL_GATES_OPEN).find((entry) => entry.route === '/ai-models')?.label;
    expect(label(['TENANT_ADMIN'])).toBe('Models');
    expect(label(['SUPER_ADMIN'])).toBe('Model registry');
    // The declaration keeps the platform label; the breadcrumb resolves against it.
    expect(NAV_ENTRIES.find((entry) => entry.route === '/ai-models')?.label).toBe('Model registry');
  });

  it('lands a rail click on the Overview for a platform admin and on Providers for a tenant admin', () => {
    expect(domainLandingRoute('ai-platform', visibleNavEntries(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], ALL_GATES_OPEN))).toBe('/ai-platform');
    expect(domainLandingRoute('ai-platform', visibleNavEntries(TENANT_ADMIN_RULES, ['TENANT_ADMIN'], ALL_GATES_OPEN))).toBe('/ai-providers');
  });

  it('resolves a provider detail route to the Providers item', () => {
    expect(matchNavEntry('/ai-providers/lm-studio')?.route).toBe('/ai-providers');
  });
});

// ---------------------------------------------------------------------------
// The rendered inventory (TASK-932 §3.1) — per domain, per tier, as a super
// admin and a tenant admin actually SEE it (through `visibleNavEntries`, not
// the raw declaration), with every gate open so ability is the only variable.
// A future reorder is now a deliberate edit to a literal table, not a diff
// that only touches nav-config.ts.
// ---------------------------------------------------------------------------

/** Builds the same {domain: {tier: [label, ...]}} shape the rail actually renders. */
function renderedInventory(
  rules: readonly PermissionRule[] | null,
  roles: readonly string[],
  gates: FeatureGateMap,
): Record<string, Record<string, string[]>> {
  const visible = visibleNavEntries(rules, roles, gates);
  const table: Record<string, Record<string, string[]>> = {};
  for (const domain of NAV_DOMAINS) {
    const domainEntries = visible.filter((entry) => entry.domain === domain.id);
    if (domainEntries.length === 0) continue;
    const bySection: Record<string, string[]> = {};
    // A domain whose entries carry a `group` renders by group (AI Platform, TASK-1166); every
    // other domain renders by tier — the same switch `AppSidebar` makes.
    if (domainEntries.some((entry) => entry.group)) {
      for (const group of NAV_GROUPS) {
        const labels = domainEntries.filter((entry) => entry.group === group.id).map((entry) => entry.label);
        if (labels.length > 0) bySection[group.id] = labels;
      }
    } else {
      for (const section of NAV_SECTIONS) {
        const labels = domainEntries.filter((entry) => entry.tier === section.tier).map((entry) => entry.label);
        if (labels.length > 0) bySection[section.tier] = labels;
      }
    }
    table[domain.id] = bySection;
  }
  return table;
}

describe('nav inventory (TASK-932 §3.1) — rendered per domain, per tier', () => {
  it('renders the exact §3.1 inventory for a super admin with every gate open', () => {
    expect(renderedInventory(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], ALL_GATES_OPEN)).toEqual({
      overview: { '20-29': ['Dashboard', 'Monitoring', 'Releases'] },
      tenancy: {
        '10-19': ['Tenants', 'Entitlements & plans', 'Tenant storage', 'Billing & invoices'],
        '20-29': ['Tenant profile'],
        '30-49': ['Departments', 'Checkpoints'],
      },
      'platform-ops': {
        '10-19': [
          'Feature availability',
          'Action confirmations',
          'Rate limits',
          'AI operations — runs',
          'AI operations — metrics',
          'Consumption & cost',
          'Queues & jobs',
          'Schedulers',
          'Audit logs',
          'Database Studio',
          'Agentic policy',
          'MLflow',
          'Checkpoints across tenants',
          'Platform credentials',
        ],
        '20-29': ['Settings registry', 'Settings rows & secrets', 'Tools & MCP'],
        '30-49': ['Storage browser'],
      },
      'ai-platform': {
        overview: ['Overview'],
        configure: ['Providers', 'Model registry', 'Task defaults', 'Inference engines'],
        operate: ['Inference activity', 'Model residency'],
        safety: ['Guardrail control'],
      },
      'knowledge-agents': {
        '30-49': [
          'Quick start',
          'Agents',
          'Prompts',
          'Context Schemas',
          'Document Templates',
          'Knowledge Base',
          'DNA writing style memory',
          'Workflow Studio',
          'Workflow Assignments',
        ],
      },
      clinical: { '30-49': ['Patient consent', 'Transcription jobs', 'Consultations'] },
      'workflow-harness': { '30-49': ['Harness policy', 'Harness observability', 'Harness workflows', 'Workflow Runs'] },
      'identity-access': {
        '10-19': ['Security policy', 'Service accounts'],
        '20-29': ['Users', 'Roles', 'Policies', 'API keys'],
        '30-49': ['Identity providers', 'Allowed origins', 'Guardrail rules'],
      },
      playground: {
        '50-59': ['Consultation Scribe', 'Live Transcription', 'My Voice Enrollment & Profiles', 'My DNA Writing Style', 'LLM Playground'],
      },
    });
  });

  it('renders the platform-tier gates as CLOSED by default (D-1) — a super admin sees none of the gated entries with no gate map', () => {
    const inventory = renderedInventory(SUPER_ADMIN_RULES, ['SUPER_ADMIN'], {});
    // TASK-1168 OD-14: Agentic policy is no longer gated (its Instructions tab is always shown;
    // the policy-editing tabs are gated inside the screen), so it renders with no gate map.
    expect(inventory['platform-ops']?.['10-19']).toContain('Agentic policy');
    expect(inventory['platform-ops']?.['10-19']).not.toContain('MLflow');
    expect(inventory['platform-ops']?.['20-29']).not.toContain('Tools & MCP');
    expect(inventory['workflow-harness']).toEqual({ '30-49': ['Workflow Runs'] });
  });

  it('renders the tenant-admin-visible subset — no tier-10-19 entry at all, whatever the ability says (TASK-954)', () => {
    // Reflects the CASL fixture above (canAny over TENANT_ADMIN_RULES). The
    // fixture DOES satisfy the ability gates of /tenants (update:Tenant),
    // /tenants/storage (manage:Storage) and /audit-logs (read:AuditLog) — and
    // none of them renders, because tier 10-19 is judged on the ROLE. `/rbac/roles`
    // is read-satisfied by read:Role even though the tenant admin holds no
    // `manage` on it — client-side ability ignores row conditions (server
    // enforces them; see ability.ts).
    expect(renderedInventory(TENANT_ADMIN_RULES, ['TENANT_ADMIN'], ALL_GATES_OPEN)).toEqual({
      overview: { '20-29': ['Dashboard', 'Monitoring', 'Releases'] },
      tenancy: { '20-29': ['Tenant profile'], '30-49': ['Departments'] },
      'platform-ops': { '20-29': ['Settings registry', 'Settings rows & secrets'], '30-49': ['Storage browser'] },
      // No Overview (platform only), and the registry reads "Models" for a tenant admin.
      'ai-platform': { configure: ['Providers', 'Models', 'Task defaults'], operate: ['Inference activity'] },
      'knowledge-agents': { '30-49': ['Prompts'] },
      'identity-access': { '20-29': ['Users', 'Roles'], '30-49': ['Allowed origins', 'Guardrail rules'] },
      playground: {
        '50-59': ['Consultation Scribe', 'Live Transcription', 'My Voice Enrollment & Profiles', 'My DNA Writing Style', 'LLM Playground'],
      },
    });
  });

  it('never widens the tenant-admin inventory when every gate is CLOSED — a tenant admin held none of the gated entries anyway', () => {
    expect(renderedInventory(TENANT_ADMIN_RULES, ['TENANT_ADMIN'], {})).toEqual(
      renderedInventory(TENANT_ADMIN_RULES, ['TENANT_ADMIN'], ALL_GATES_OPEN),
    );
  });
});
