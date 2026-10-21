import type { UsageAgentRef, UsageDepartmentRef, UsageWorkflowRef } from './types';

export interface WhereUsedItem {
  key: string;
  label: string;
  /** Secondary text: the versions, or the department slots. */
  detail?: string;
  /** Where an admin can act on it; omitted when there is nowhere to send them. */
  href?: string;
}

export interface WhereUsedGroup {
  key: string;
  title: string;
  items: WhereUsedItem[];
}

/** Version rows grouped by slug, first-seen order (the API sends slug asc, version desc). */
function bySlug<T extends { slug: string }>(rows: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const bucket = groups.get(row.slug);
    if (bucket) bucket.push(row);
    else groups.set(row.slug, [row]);
  }
  return groups;
}

/** Agents fold to one row per slug; the link opens the lineage (`/agents?slug=`). */
export function agentUsageGroup(agents: readonly UsageAgentRef[]): WhereUsedGroup {
  const items = [...bySlug(agents)].map(([slug, versions]) => ({
    key: slug,
    label: slug,
    detail: versions.map((version) => `v${version.versionNumber} ${version.status.toLowerCase()}`).join(', '),
    href: `/agents?slug=${encodeURIComponent(slug)}`,
  }));
  return { key: 'agents', title: 'Agents', items };
}

/** Workflows fold to one row per slug; the link opens the NEWEST version in Workflow Studio. */
export function workflowUsageGroup(workflows: readonly UsageWorkflowRef[]): WhereUsedGroup {
  const items = [...bySlug(workflows)].map(([slug, versions]) => ({
    key: slug,
    label: slug,
    detail: versions.map((version) => `v${version.versionNumber}`).join(', '),
    href: `/workflow-studio/${encodeURIComponent(versions[0].id)}`,
  }));
  return { key: 'workflows', title: 'Workflows', items };
}

const SLOT_LABELS: Record<string, string> = {
  preSummary: 'pre-summary prompt',
  newPatient: 'new-patient prompt',
  revisit: 'revisit prompt',
  dnaWritingStyle: 'DNA writing style',
  default: 'department default',
};

export function departmentUsageGroup(departments: readonly UsageDepartmentRef[]): WhereUsedGroup {
  const items = departments.map((department) => ({
    key: department.id,
    label: department.name,
    detail: department.slots.map((slot) => SLOT_LABELS[slot] ?? slot).join(', '),
    href: `/departments?dept=${encodeURIComponent(department.id)}`,
  }));
  return { key: 'departments', title: 'Departments', items };
}
