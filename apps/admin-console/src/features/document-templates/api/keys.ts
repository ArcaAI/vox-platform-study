/** Query-key factory — every key roots at ['document-templates'] for coarse invalidation. */
export const documentTemplateKeys = {
  root: ['document-templates'] as const,
  list: () => [...documentTemplateKeys.root, 'list'] as const,
  detail: (id: string) => [...documentTemplateKeys.root, 'detail', id] as const,
  effective: () => [...documentTemplateKeys.root, 'effective'] as const,
  versions: (id: string) => [...documentTemplateKeys.root, 'versions', id] as const,
  preview: (id: string, versionNumber: number | null) => [...documentTemplateKeys.root, 'preview', id, versionNumber] as const,
  usage: (id: string) => [...documentTemplateKeys.root, 'usage', id] as const,
  assignments: () => [...documentTemplateKeys.root, 'assignments'] as const,
  assignmentList: () => [...documentTemplateKeys.assignments(), 'list'] as const,
  assignmentResolve: (doctorId: string, departmentId: string, visitTypeKey: string) =>
    [...documentTemplateKeys.assignments(), 'resolve', doctorId, departmentId, visitTypeKey] as const,
  assignmentDepartments: () => [...documentTemplateKeys.assignments(), 'departments'] as const,
  assignmentUsers: () => [...documentTemplateKeys.assignments(), 'users'] as const,
};
