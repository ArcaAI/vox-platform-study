'use client';

import { useCallback, useState } from 'react';
import { IconCircleCheck, IconTrash } from '@tabler/icons-react';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { GatewayError } from '@/shared/api';
import { usePermissions, useSession } from '@/shared/auth';
import { CopyButton } from '@/shared/copy-button';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { formatDateTime } from '@/shared/format';
import { ErrorState } from '@/shared/state/error-state';
import { ResourceStatusBadge } from '@/shared/status/resource-status-badge';
import { useTemplate, useWhereUsed } from '../api/hooks';
import { ApprovalPin, TemplateOriginBadge, TemplateStatusBadge } from './approval-pin';
import type { InlinePromptEdit, PromptTemplate, PromptTemplateCategory } from '../api/types';
import { ApprovePanel, canApproveRow } from './governance-tab';
import { PromptWhereUsed } from './prompt-where-used';
import { CreateTemplateForm, EditTemplateForm } from './template-form-dialog';
import { TestRunPanel } from './test-run-panel';
import { VersionsPanel } from './version-diff-panel';

type AgentTab = 'overview' | 'versions' | 'test' | 'used-by';

const AGENT_TABS = ['overview', 'versions', 'test', 'used-by'] as const;

const TAB_DEFS: { value: AgentTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'versions', label: 'Versions' },
  { value: 'test', label: 'Test run' },
  // TASK-1081 — what still depends on this prompt.
  { value: 'used-by', label: 'Used by' },
];

const CATEGORY_LABELS: Record<PromptTemplateCategory, string> = {
  SYSTEM: 'System',
  SUMMARY: 'Summary',
  DNA_ANALYSIS: 'DNA analysis',
  CUSTOM: 'Custom',
};

/** Active detail tab in the URL (`?atab=`), shared by header list and body panels. */
function useAgentTab() {
  return useQueryState('atab', parseAsStringLiteral(AGENT_TABS).withDefault('overview'));
}

/**
 * Header status. The local badge this replaces collapsed everything that was
 * not DRAFT into "Published", so an APPROVED template read as "Published" in
 * the drawer while the grid (which uses these same two components) called it
 * "Approved" — and the header said nothing at all about the version clinical
 * resolution is actually pinned to.
 */
function StatusBadge({ template }: { template: PromptTemplate }) {
  return (
    <>
      <TemplateStatusBadge status={template.status} />
      <ApprovalPin template={template} />
    </>
  );
}

function AgentTabsList({ usedByCount }: { usedByCount: number | undefined }) {
  return (
    <TabsList variant="line">
      {TAB_DEFS.map((tab) => (
        <TabsTrigger key={tab.value} value={tab.value}>
          {tab.value === 'used-by' && usedByCount !== undefined ? `${tab.label} (${usedByCount})` : tab.label}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

/** True when what clinical flows run (the approval pin) is behind the draft being edited. */
function servedBehind(template: PromptTemplate): boolean {
  const served = template.approvedVersionNumber;
  if (served === undefined) return false;
  return served === null || served < template.currentVersionNumber;
}

function AgentMeta({ template, departmentLabel }: { template: PromptTemplate; departmentLabel: string | null }) {
  return (
    <>
      <span className="font-mono">{template.id}</span>
      <CopyButton value={template.id} label="Copy template id" />
      <span aria-hidden>&middot;</span>
      <span>{CATEGORY_LABELS[template.category] ?? template.category}</span>
      <span aria-hidden>&middot;</span>
      <span>{departmentLabel ?? 'All departments'}</span>
      <span aria-hidden>&middot;</span>
      <span className="font-mono">v{template.currentVersionNumber} draft</span>
      {servedBehind(template) ? (
        <>
          <span aria-hidden>&middot;</span>
          <span>
            {template.approvedVersionNumber === null || template.approvedVersionNumber === undefined
              ? 'Not approved: clinical flows skip this prompt'
              : `Clinical flows keep serving v${template.approvedVersionNumber} until v${template.currentVersionNumber} is approved`}
          </span>
        </>
      ) : null}
      <span aria-hidden>&middot;</span>
      <span>Updated {formatDateTime(template.updatedAt)}</span>
    </>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

/**
 * Console-wide record detail for Agents & Prompt Templates — a right slide-over
 * (full-screen sheet on mobile). Overview (edit form, OCC) · Versions (activate /
 * diff) · Test run (OCC dry-run) tabs; create mode reuses the same surface with a
 * single create form. Retires the former create/edit modals (build spec
 */
export function AgentDetailDrawer({
  templateId,
  creating,
  departmentLabel,
  onOpenChange,
  onCreated,
  onRequestDelete,
}: {
  templateId: string | null;
  creating: boolean;
  departmentLabel: string | null;
  onOpenChange: (open: boolean) => void;
  onCreated: (template: PromptTemplate) => void;
  onRequestDelete: (template: PromptTemplate) => void;
}) {
  const open = creating || templateId !== null;
  const [tab, setTab] = useAgentTab();
  // TASK-1080 F06 — a tab, once visited, stays mounted (hidden) so unsaved Overview edits, version
  // pickers and Test-run inputs survive a tab switch. Tabs never opened stay unmounted, so the
  // Test-run panel's five reads still wait for the first visit. The drawer is re-keyed per template
  // by the grid, so this resets whenever another template (or create mode) opens.
  const [visited, setVisited] = useState<ReadonlySet<AgentTab>>(() => new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set(visited).add(tab));
  const detail = useTemplate(templateId ?? '');
  const template = templateId ? (detail.data?.data ?? null) : null;
  const etag = detail.data?.etag ?? null;
  // TASK-1081 — the count rides in the tab label; the tab body reads the same cached query.
  const whereUsed = useWhereUsed(creating ? '' : (templateId ?? ''));
  const session = useSession();
  const permissions = usePermissions();
  const [approving, setApproving] = useState(false);
  // TASK-1085 — the Overview's unsaved edit (content/variables), offered to the Test run tab, and the
  // "Test this edit" hand-off counter that tells the tab to select it.
  const [unsavedEdit, setUnsavedEdit] = useState<InlinePromptEdit | null>(null);
  const [testEditRequest, setTestEditRequest] = useState(0);
  const testThisEdit = useCallback(() => {
    setTestEditRequest((count) => count + 1);
    void setTab('test');
  }, [setTab]);
  // TASK-1080 F23 — the header offers Approve exactly when approving would change what clinical flows
  // run, and only to a caller the per-row split gate would let through (hiding beats a dead button).
  const canApprove = template ? servedBehind(template) && canApproveRow(template, session.data?.isElevated ?? false, permissions.data) : false;
  // Create mode: a single form, no tabs, no detail read.
  if (creating) {
    return (
      <DetailDrawer open={open} onOpenChange={onOpenChange} size="lg" title="New Prompt">
        <CreateTemplateForm onCreated={onCreated} onCancel={() => onOpenChange(false)} />
      </DetailDrawer>
    );
  }

  return (
    <Tabs value={tab} onValueChange={(next) => void setTab(next as AgentTab)}>
      <DetailDrawer
        open={open}
        onOpenChange={onOpenChange}
        size="lg"
        title={template ? template.name : 'Prompt'}
        badges={
          template ? (
            <>
              <StatusBadge template={template} />
              <TemplateOriginBadge template={template} />
              <ResourceStatusBadge status={template.resourceStatus} />
              {canApprove ? (
                <Button size="sm" onClick={() => setApproving(true)}>
                  <IconCircleCheck aria-hidden />
                  Approve v{template.currentVersionNumber}
                </Button>
              ) : null}
            </>
          ) : null
        }
        meta={template ? <AgentMeta template={template} departmentLabel={departmentLabel} /> : null}
        tabs={template ? <AgentTabsList usedByCount={whereUsed.data?.count} /> : null}
        footer={
          template ? (
            <Button variant="destructive" size="sm" onClick={() => onRequestDelete(template)}>
              <IconTrash aria-hidden />
              Delete
            </Button>
          ) : null
        }
      >
        {!open ? null : detail.isPending ? (
          <DetailSkeleton />
        ) : detail.error || !template ? (
          <ErrorState
            error={detail.error ?? new GatewayError(404, 'This template does not exist or is outside your access scope.')}
            onRetry={() => void detail.refetch()}
          />
        ) : (
          <>
            <TabsContent value="overview" forceMount className="mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
              <EditTemplateForm
                key={template.id}
                template={template}
                etag={etag}
                onSaved={() => void detail.refetch()}
                onReload={() => void detail.refetch()}
                onUnsavedEditChange={setUnsavedEdit}
                onTestEdit={testThisEdit}
              />
            </TabsContent>
            {visited.has('versions') ? (
              <TabsContent value="versions" forceMount className="mt-0 data-[state=inactive]:hidden">
                <VersionsPanel template={template} />
              </TabsContent>
            ) : null}
            {visited.has('test') ? (
              <TabsContent value="test" forceMount className="mt-0 data-[state=inactive]:hidden">
                <TestRunPanel template={template} unsavedEdit={unsavedEdit} testEditRequest={testEditRequest} />
              </TabsContent>
            ) : null}
            <TabsContent value="used-by" className="mt-0">
              <PromptWhereUsed templateId={template.id} />
            </TabsContent>
          </>
        )}
      </DetailDrawer>
      {template ? (
        <Dialog open={approving} onOpenChange={setApproving}>
          <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[50vw]">
            <DialogHeader>
              <DialogTitle>Approve &ldquo;{template.name}&rdquo;</DialogTitle>
              <DialogDescription>
                Review what changed, add a reason, then approve v{template.currentVersionNumber} for clinical use.
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ApprovePanel template={template} etag={etag} onReload={() => void detail.refetch()} onApproved={() => setApproving(false)} />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </Tabs>
  );
}
