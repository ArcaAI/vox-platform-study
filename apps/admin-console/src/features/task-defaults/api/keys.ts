export const taskDefaultKeys = {
  root: ['task-defaults'] as const,
  rows: (tenantId: string) => [...taskDefaultKeys.root, 'rows', tenantId] as const,
  retry: (scope: string) => [...taskDefaultKeys.root, 'retry', scope] as const,
  agents: (task: string) => [...taskDefaultKeys.root, 'agents', task] as const,
  overriding: (taskKeys: string) => [...taskDefaultKeys.root, 'overriding', taskKeys] as const,
};
