'use client';

/**
 * TASK-1081 — "Used by" for one prompt template: the agents (directly or as a composite fragment),
 * workflows and departments that still point at it. Shown in the delete confirm and the detail
 * drawer; the lookup is advice and never gates the action beside it.
 */
import { agentUsageGroup, departmentUsageGroup, workflowUsageGroup, WhereUsedPanel } from '@/shared/where-used';
import { useWhereUsed } from '../api/hooks';

export function PromptWhereUsed({ templateId, errorHint }: { templateId: string; errorHint?: string }) {
  const query = useWhereUsed(templateId);
  const data = query.data;
  return (
    <WhereUsedPanel
      subject="this prompt"
      isPending={query.isPending}
      error={query.error}
      onRetry={() => void query.refetch()}
      errorHint={errorHint}
      count={data?.count}
      groups={data ? [agentUsageGroup(data.agents), workflowUsageGroup(data.workflows), departmentUsageGroup(data.departments)] : []}
    />
  );
}
