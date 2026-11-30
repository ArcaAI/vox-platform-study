'use client';

import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { useSyncReferenceSet } from '../api/hooks';
import type { ReferenceSetModelFlag, ReferenceSetSummary } from '../api/types';

const KIND_LABEL: Record<string, string> = {
  contextSchemas: 'Context schemas',
  promptTemplates: 'Prompt templates',
  agents: 'Agents',
  agentAssignments: 'Agent assignments',
  documentTemplates: 'Document templates',
  workflowDefinitions: 'Workflows',
  workflowAssignments: 'Workflow assignments',
  documentTemplateAssignments: 'Document template assignments',
};

/** The gate's reason codes, in the words a tenant admin reads them. */
const REASON_LABEL: Record<string, string> = {
  NOT_PUBLISHED: 'Not published to this tenant',
  NOT_IN_PLAN: 'Not in this tenant’s plan',
  MODEL_OPTED_OUT: 'Switched off by this tenant',
  PROVIDER_OPTED_OUT: 'Its provider is switched off by this tenant',
  CONNECTION_SUSPENDED: 'Its provider connection is suspended',
  ENGINE_NOT_REGISTERED: 'Its engine is not registered',
  ENGINE_UNHEALTHY: 'Its engine is down',
  SPEND_CAP_REACHED: 'Monthly spend cap reached',
};

export function referenceSetReasonLabel(reason: string): string {
  if (REASON_LABEL[reason]) return REASON_LABEL[reason];
  const words = reason.toLowerCase().replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function FlagsTable({ flags }: { flags: ReferenceSetModelFlag[] }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">
        {flags.length === 1 ? '1 copied agent is' : `${flags.length} copied agents are`} bound to a model this tenant may not use
      </p>
      <p className="text-muted-foreground text-xs">
        They were copied all the same. Their requests skip that model and use the next one in the inference order. The tenant admins were notified.
      </p>
      <div className="overflow-x-auto">
        <Table aria-label="Agents bound to a model this tenant may not use">
          <TableHeader>
            <TableRow>
              <TableHead>Agent</TableHead>
              <TableHead>Model</TableHead>
              <TableHead>Used as</TableHead>
              <TableHead>Why it can’t be used</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {flags.map((flag) => (
              <TableRow key={`${flag.agentSlug}:${flag.modelSlug}:${flag.binding}`}>
                <TableCell className="font-mono text-xs">{flag.agentSlug}</TableCell>
                <TableCell className="font-mono text-xs">{flag.modelSlug}</TableCell>
                <TableCell>{flag.binding === 'primary' ? 'Selected model' : 'Fallback'}</TableCell>
                <TableCell>{referenceSetReasonLabel(flag.reason)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function SyncResult({ summary }: { summary: ReferenceSetSummary }) {
  const flags = summary.modelFlags ?? [];
  const kinds = Object.entries(summary.kinds);
  return (
    <section aria-label="Sync result" aria-live="polite" className="flex flex-col gap-4">
      {flags.length > 0 ? <FlagsTable flags={flags} /> : <p className="text-sm">Every copied agent can use its models in this tenant.</p>}
      <div className="overflow-x-auto">
        <Table aria-label="What the sync copied">
          <TableHeader>
            <TableRow>
              <TableHead>Content</TableHead>
              <TableHead className="text-right">Added</TableHead>
              <TableHead className="text-right">Already there</TableHead>
              <TableHead className="text-right">Failed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {kinds.map(([kind, outcome]) => (
              <TableRow key={kind}>
                <TableCell>{KIND_LABEL[kind] ?? kind}</TableCell>
                <TableCell className="text-right tabular-nums">{outcome.added}</TableCell>
                <TableCell className="text-right tabular-nums">{outcome.skipped}</TableCell>
                <TableCell className={outcome.failed > 0 ? 'text-destructive text-right tabular-nums' : 'text-right tabular-nums'}>{outcome.failed}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {summary.warnings.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">Warnings</p>
          <ul aria-label="Sync warnings" className="flex list-disc flex-col gap-0.5 pl-5 text-xs">
            {summary.warnings.map((warning) => (
              <li key={warning} className="break-all">
                {warning}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/**
 * TASK-890 §3.4 — copy what the tenant lacks from the platform reference set (missing-only: nothing it already has
 * is touched). TASK-1188 J4 — the result names every copied agent bound to a model the tenant may not use, with the
 * reason. Platform admin only; the screen offers it to nobody else.
 */
export function ReferenceSetSyncDialog({
  tenantId,
  tenantName,
  open,
  onOpenChange,
}: {
  tenantId: string;
  tenantName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const sync = useSyncReferenceSet();

  function run() {
    sync.mutate(tenantId, {
      onSuccess: (summary) => {
        const flagged = summary.modelFlags?.length ?? 0;
        toast.success(flagged > 0 ? `Sync done. ${flagged === 1 ? '1 agent needs' : `${flagged} agents need`} a model this tenant can use.` : 'Sync done.');
      },
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (sync.isPending) return;
        if (!next) sync.reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-h-[85vh] flex-col overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Sync platform content into {tenantName}</DialogTitle>
          <DialogDescription>
            Copies the platform’s agents, prompts, workflows and templates that this tenant does not have yet. Nothing the tenant already has is changed.
          </DialogDescription>
        </DialogHeader>
        {sync.isError ? (
          <p role="alert" className="text-destructive text-sm">
            The sync did not run: {sync.error.message}
          </p>
        ) : null}
        {sync.data ? <SyncResult summary={sync.data} /> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={sync.isPending}>
            {sync.data ? 'Close' : 'Cancel'}
          </Button>
          {sync.data ? null : (
            <Button type="button" onClick={run} disabled={sync.isPending}>
              {sync.isPending ? <Spinner /> : null}
              Sync now
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
