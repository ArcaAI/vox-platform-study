import type { ListDnaMemoryParams, ListDnaReportsParams } from './types';

export const dnaKeys = {
  root: ['dna-writing-styles'] as const,
  list: (params?: ListDnaReportsParams) => [...dnaKeys.root, 'list', params ?? {}] as const,
  dashboard: () => [...dnaKeys.root, 'dashboard'] as const,
  doctor: (doctorId: string) => [...dnaKeys.root, 'doctor', doctorId] as const,
  versions: (reportId: string) => [...dnaKeys.root, 'versions', reportId] as const,
  job: (jobId: string) => [...dnaKeys.root, 'job', jobId] as const,
  memoryRoot: () => [...dnaKeys.root, 'memory'] as const,
  memorySummary: () => [...dnaKeys.memoryRoot(), 'summary'] as const,
  memory: (params: Partial<ListDnaMemoryParams>) => [...dnaKeys.memoryRoot(), 'list', params] as const,
  ingestJob: (jobId: string) => [...dnaKeys.root, 'ingest-job', jobId] as const,
  schedule: () => [...dnaKeys.root, 'schedule'] as const,
  houseStyleRoot: () => [...dnaKeys.root, 'house-styles'] as const,
  houseStyles: () => [...dnaKeys.houseStyleRoot(), 'list'] as const,
  houseStyleContent: (id: string) => [...dnaKeys.houseStyleRoot(), 'content', id] as const,
  departmentOptions: () => [...dnaKeys.root, 'department-options'] as const,
};
