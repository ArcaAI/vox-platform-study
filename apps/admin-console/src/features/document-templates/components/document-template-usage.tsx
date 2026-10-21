'use client';

/**
 * TASK-1081 — "Used by" for one document template: the agents that name it by slug, the workflow
 * nodes bound to it, and whether generation falls back to it as the tenant default. Shown in the
 * delete confirm and the detail drawer; the lookup is advice and never gates the action beside it.
 */
import { agentUsageGroup, workflowUsageGroup, WhereUsedPanel, type WhereUsedGroup } from '@/shared/where-used';
import { useDocumentTemplateUsage } from '../api/hooks';

const DEFAULT_GROUP: WhereUsedGroup = {
  key: 'default',
  title: 'Default',
  items: [{ key: 'default', label: 'Default for this tenant', detail: 'used when an agent or workflow names no template' }],
};

export function DocumentTemplateUsage({ templateId, errorHint }: { templateId: string; errorHint?: string }) {
  const query = useDocumentTemplateUsage(templateId);
  const data = query.data;
  return (
    <WhereUsedPanel
      subject="this document template"
      isPending={query.isPending}
      error={query.error}
      onRetry={() => void query.refetch()}
      errorHint={errorHint}
      count={data?.count}
      groups={data ? [...(data.isTenantDefault ? [DEFAULT_GROUP] : []), agentUsageGroup(data.agents), workflowUsageGroup(data.workflows)] : []}
    />
  );
}
