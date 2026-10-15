export const serviceAccountKeys = {
  root: ['service-accounts'] as const,
  list: () => [...serviceAccountKeys.root, 'list'] as const,
  detail: (id: string) => [...serviceAccountKeys.root, 'detail', id] as const,
  scopes: () => [...serviceAccountKeys.root, 'scopes'] as const,
};
