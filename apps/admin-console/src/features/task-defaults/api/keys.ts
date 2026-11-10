export const taskDefaultKeys = {
  root: ['task-defaults'] as const,
  rows: (tenantId: string) => [...taskDefaultKeys.root, 'rows', tenantId] as const,
  tier: (tenantId: string, taskKey: string, tier: string) => [...taskDefaultKeys.root, 'tier', tenantId, taskKey, tier] as const,
  platformDefaults: () => [...taskDefaultKeys.root, 'platform-defaults'] as const,
  overrides: () => [...taskDefaultKeys.root, 'tenant-overrides'] as const,
  platformDefaultsOff: () => [...taskDefaultKeys.root, 'platform-defaults-off'] as const,
  retry: (scope: string) => [...taskDefaultKeys.root, 'retry', scope] as const,
  platformDefaultsSwitch: (scope: string) => [...taskDefaultKeys.root, 'platform-defaults-switch', scope] as const,
  agents: (task: string) => [...taskDefaultKeys.root, 'agents', task] as const,
};
