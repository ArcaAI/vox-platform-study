export const playgroundConsultationKeys = {
  root: ['playground-consultation'] as const,
  latestSummary: (consultationId: string) => [...playgroundConsultationKeys.root, 'latest-summary', consultationId] as const,
  latestPreSummary: (consultationId: string) => [...playgroundConsultationKeys.root, 'latest-pre-summary', consultationId] as const,
  namedEntities: (consultationId: string, scope: string = 'single') =>
    [...playgroundConsultationKeys.root, 'named-entities', consultationId, scope] as const,
  job: (jobId: string) => [...playgroundConsultationKeys.root, 'job', jobId] as const,
  transcriptions: (consultationId: string) => [...playgroundConsultationKeys.root, 'transcriptions', consultationId] as const,
  provenance: (consultationId: string, contextItemId: string) =>
    [...playgroundConsultationKeys.root, 'provenance', consultationId, contextItemId] as const,
  /** TASK-1102 — resolved template, selectable templates, writing-style provenance and the row of one consultation. */
  personalization: (consultationId: string) => [...playgroundConsultationKeys.root, 'personalization', consultationId] as const,
  consultationDetail: (consultationId: string) => [...playgroundConsultationKeys.root, 'consultation-detail', consultationId] as const,
  selectableWorkflows: (departmentId: string) => [...playgroundConsultationKeys.root, 'selectable-workflows', departmentId] as const,
  documentSectionsHydrate: (consultationId: string) => [...playgroundConsultationKeys.root, 'document-sections-hydrate', consultationId] as const,
  /** TASK-1111 — the coverage of one note version. */
  noteCoverage: (consultationId: string, noteId: string, version: number) =>
    [...playgroundConsultationKeys.root, 'note-coverage', consultationId, noteId, version] as const,
  /** TASK-1124 — the critical-term flags of one note version. */
  noteCriticalTermFlags: (consultationId: string, noteId: string, version: number) =>
    [...playgroundConsultationKeys.root, 'note-critical-term-flags', consultationId, noteId, version] as const,
};
