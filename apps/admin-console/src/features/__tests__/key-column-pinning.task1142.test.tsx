/**
 * TASK-1142 AC-6: every list grid pins its key column (the row identity) so
 * it stays in view while the other columns scroll sideways. Both grid
 * entrances are captured at the component boundary: `AdminDataGrid` through
 * `keyColumnId`, `VirtualizedDataGrid` through `defaultPinning` + the
 * `columnPinning` feature flag.
 */

import { cleanup, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';

interface ColumnLike {
  id?: string;
  accessorKey?: string;
}
interface AdminProps {
  keyColumnId?: string;
  columns: ColumnLike[];
  selection?: unknown;
  'aria-label'?: string;
}
interface VdgProps {
  'aria-label'?: string;
  columns: ColumnLike[];
  features?: { columnPinning?: boolean; rowSelection?: boolean };
  defaultPinning?: { start?: string[] };
}

const captured = vi.hoisted(() => ({ admin: [] as unknown[], vdg: [] as unknown[] }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/shared/data/admin-data-grid', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  AdminDataGrid: (props: unknown) => {
    captured.admin.push(props);
    return null;
  },
}));

vi.mock('@arcaai/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    VirtualizedDataGrid: (props: unknown) => {
      captured.vdg.push(props);
      return null;
    },
  };
});

const columnId = (c: ColumnLike) => c.id ?? c.accessorKey;

interface Row {
  name: string;
  load: () => Promise<ComponentType>;
  /** AdminDataGrid screens use keyColumnId; VirtualizedDataGrid screens use defaultPinning. */
  kind: 'admin' | 'vdg';
  keyId: string;
  /** aria-label of the grid when a screen renders several. */
  label?: string;
}

const ROWS: Row[] = [
  {
    name: 'audit logs',
    kind: 'admin',
    keyId: 'createdAt',
    load: async () => (await import('../audit-logs/components/audit-logs-screen')).AuditLogsScreen,
  },
  { name: 'settings', kind: 'admin', keyId: 'key', load: async () => (await import('../settings/components/settings-screen')).SettingsScreen },
  { name: 'policies', kind: 'admin', keyId: 'name', load: async () => (await import('../rbac/components/policies-screen')).PoliciesScreen },
  {
    name: 'manage models',
    kind: 'admin',
    keyId: 'name',
    load: async () => (await import('../ai-models/components/manage-models-screen')).ManageModelsScreen,
  },
  {
    name: 'settings registry',
    kind: 'admin',
    keyId: 'key',
    load: async () => (await import('../settings-registry/components/settings-registry-screen')).SettingsRegistryScreen,
  },
  { name: 'agents', kind: 'admin', keyId: 'name', load: async () => (await import('../agents/components/agents-screen')).AgentsScreen },
  { name: 'api keys', kind: 'admin', keyId: 'keyName', load: async () => (await import('../api-keys/components/api-keys-screen')).ApiKeysScreen },
  {
    name: 'consent',
    kind: 'admin',
    keyId: 'externalPatientId',
    load: async () => (await import('../consent/components/consent-screen')).ConsentScreen,
  },
  {
    name: 'checkpoints',
    kind: 'admin',
    keyId: 'label',
    load: async () => (await import('../tenant-checkpoints/components/checkpoints-screen')).CheckpointsScreen,
  },
  {
    name: 'queue detail',
    kind: 'admin',
    keyId: 'id',
    load: async () => {
      const { QueueDetailScreen } = await import('../queues/components/queue-detail-screen');
      return function Detail() {
        return <QueueDetailScreen name="q1" />;
      };
    },
  },
  {
    name: 'workflow management',
    kind: 'admin',
    keyId: 'name',
    load: async () => (await import('../workflow-studio/components/management/workflow-management-screen')).WorkflowManagementScreen,
  },
  { name: 'users', kind: 'admin', keyId: 'username', load: async () => (await import('../users/components/users-list-screen')).UsersListScreen },
  {
    name: 'allowed origins',
    kind: 'vdg',
    keyId: 'origin',
    load: async () => (await import('../allowed-origins/components/allowed-origins-screen')).AllowedOriginsScreen,
  },
  {
    name: 'identity providers',
    kind: 'vdg',
    keyId: 'displayName',
    load: async () => (await import('../identity-providers/components/identity-providers-screen')).IdentityProvidersScreen,
  },
  {
    name: 'service accounts',
    kind: 'vdg',
    keyId: 'displayName',
    load: async () => (await import('../service-accounts/components/service-accounts-screen')).ServiceAccountsScreen,
  },
  { name: 'queues', kind: 'vdg', keyId: 'name', load: async () => (await import('../queues/components/queues-screen')).QueuesScreen },
  { name: 'schedulers', kind: 'vdg', keyId: 'name', load: async () => (await import('../queues/components/schedulers-screen')).SchedulersScreen },
  {
    name: 'knowledge documents',
    kind: 'vdg',
    keyId: 'title',
    load: async () => (await import('../knowledge/components/knowledge-documents-list')).KnowledgeDocumentsList,
  },
  {
    name: 'entitlements',
    kind: 'vdg',
    keyId: 'plan',
    load: async () => (await import('../entitlements/components/entitlements-screen')).EntitlementsScreen,
  },
  {
    name: 'tenant storage',
    kind: 'vdg',
    keyId: 'name',
    load: async () => (await import('../storage/components/tenant-storage-screen')).TenantStorageScreen,
  },
  {
    name: 'rate limits tiers',
    kind: 'vdg',
    keyId: 'tier',
    label: 'Tier defaults',
    load: async () => (await import('../rate-limits/components/rate-limits-screen')).RateLimitsScreen,
  },
  {
    name: 'rate limits routes',
    kind: 'vdg',
    keyId: 'routeId',
    label: 'Route overrides',
    load: async () => (await import('../rate-limits/components/rate-limits-screen')).RateLimitsScreen,
  },
  {
    name: 'transcription jobs',
    kind: 'vdg',
    keyId: 'id',
    load: async () => (await import('../transcription-jobs/components/transcription-jobs-screen')).TranscriptionJobsScreen,
  },
];

const SESSION = {
  user: { id: 'u-1', username: 'admin', email: 'a@x.test', roles: ['TENANT_ADMIN'], tenantId: 't-1' },
  isElevated: false,
  workingTenantId: null,
  workingTenantName: null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'admin', email: 'a@x.test', roles: ['TENANT_ADMIN'], tenantId: 't-1', departmentId: null },
  effectiveIsElevated: false,
  effectiveTenantId: 't-1',
};

const RATE_LIMIT_POLICY = {
  enabled: true,
  enabledSource: 'db',
  tiers: [{ tier: 'default', limit: 600, ttl: 60, limitSource: 'db', ttlSource: 'code' }],
  routes: [
    {
      routeId: 'AuthController#login',
      controller: 'AuthController',
      handler: 'login',
      description: 'POST /auth/login',
      tier: 'default',
      limit: 10,
      ttl: 60,
      enabled: true,
      limitSource: 'db',
      ttlSource: 'code',
    },
  ],
};

beforeEach(() => {
  captured.admin.length = 0;
  captured.vdg.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/auth/session')) return Response.json(SESSION);
      if (url.includes('/admin/rate-limit')) return Response.json(RATE_LIMIT_POLICY);
      return Response.json({ data: [], count: 0, items: [], total: 0 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('key column pinning (TASK-1142 AC-6)', () => {
  it.each(ROWS)('$name pins its key column', async (row) => {
    const Screen = await row.load();
    renderWithProviders(<Screen />);
    if (row.kind === 'admin') {
      await waitFor(() => expect(captured.admin.length).toBeGreaterThan(0), { timeout: 20_000 });
      const props = captured.admin.at(-1) as AdminProps;
      expect(props.keyColumnId).toBe(row.keyId);
      expect(props.columns.map(columnId)).toContain(row.keyId);
    } else {
      await waitFor(() => expect((captured.vdg as VdgProps[]).some((p) => !row.label || p['aria-label'] === row.label)).toBe(true), { timeout: 20_000 });
      const props = (captured.vdg as VdgProps[]).filter((p) => !row.label || p['aria-label'] === row.label).at(-1)!;
      expect(props.features?.columnPinning).toBe(true);
      expect(props.defaultPinning?.start?.[0]).toBe(row.keyId);
      expect(props.columns.map(columnId)).toContain(row.keyId);
    }
  }, 30_000);
});
