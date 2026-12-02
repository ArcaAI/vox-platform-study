'use client';

import { IconAlertTriangle, IconPencil, IconPlus, IconServer2, IconTrash } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { StatusBadge, type StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { useState } from 'react';
import { useInferenceEngines, type InferenceEngine } from '@/shared/ai-platform/inference-engines';
import { PageHeader } from '@/shared/page/page-header';
import { EditEngineDialog } from './edit-engine-dialog';
import { RegisterEngineDialog } from './register-engine-dialog';
import { RetireEngineDialog } from './retire-engine-dialog';

const STATUS: Readonly<Record<string, { label: string; role: StatusColorRole }>> = {
  HEALTHY: { label: 'Healthy', role: 'success' },
  DEGRADED: { label: 'Degraded', role: 'warning' },
  REGISTERED: { label: 'Registered', role: 'neutral' },
};

const TASK_LABEL: Readonly<Record<string, string>> = { llm: 'LLM', stt: 'Speech-to-text', tts: 'Text-to-speech', embeddings: 'Embeddings' };

function EngineStatus({ status }: { status: string }) {
  const meta = STATUS[status] ?? { label: status, role: 'neutral' as const };
  return <StatusBadge label={meta.label} colorRole={meta.role} />;
}

function Chips({ values, labels }: { values: readonly string[]; labels?: Readonly<Record<string, string>> }) {
  if (values.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {values.map((value) => (
        <Badge key={value} variant="outline">
          {labels?.[value] ?? value}
        </Badge>
      ))}
    </span>
  );
}

function ListSkeleton() {
  return (
    <div role="status" aria-label="Loading inference engines" className="flex flex-col gap-2">
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}

function EnginesTable({ engines, onEdit, onRetire }: { engines: readonly InferenceEngine[]; onEdit: (engine: InferenceEngine) => void; onRetire: (engine: InferenceEngine) => void }) {
  return (
    <Table aria-label="Inference engines">
      <TableHeader>
        <TableRow>
          <TableHead>Slug</TableHead>
          <TableHead>Name</TableHead>
          <TableHead>Type</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Served tasks</TableHead>
          <TableHead>Accepted formats</TableHead>
          <TableHead className="w-24">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {engines.map((engine) => (
          <TableRow key={engine.id}>
            <TableCell className="font-mono text-sm">{engine.slug}</TableCell>
            <TableCell>{engine.name ?? <span className="text-muted-foreground">—</span>}</TableCell>
            <TableCell className="font-mono text-sm">{engine.engineType}</TableCell>
            <TableCell>
              <EngineStatus status={engine.status} />
            </TableCell>
            <TableCell>
              <Chips values={engine.servedTasks} labels={TASK_LABEL} />
            </TableCell>
            <TableCell>
              <Chips values={engine.acceptedFormats} />
            </TableCell>
            <TableCell>
              <span className="flex justify-end gap-1">
                <Button variant="ghost" size="icon" aria-label={`Edit ${engine.slug}`} onClick={() => onEdit(engine)}>
                  <IconPencil aria-hidden />
                </Button>
                <Button variant="ghost" size="icon" aria-label={`Retire ${engine.slug}`} onClick={() => onRetire(engine)}>
                  <IconTrash aria-hidden />
                </Button>
              </span>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * TASK-1188 Phase 2 (OD-7) — platform-admin list of the registered inference engines
 * (`GET admin/inference-engines`, super-admin only), with register / edit / retire (F3).
 */
export function InferenceEnginesScreen() {
  const engines = useInferenceEngines();
  const list = engines.data ?? [];
  const [registering, setRegistering] = useState(false);
  const [editing, setEditing] = useState<InferenceEngine | null>(null);
  const [retiring, setRetiring] = useState<InferenceEngine | null>(null);
  const registerButton = (
    <Button onClick={() => setRegistering(true)}>
      <IconPlus aria-hidden /> Register engine
    </Button>
  );
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Inference engines"
        meta={engines.data ? <span>{list.length === 1 ? '1 engine' : `${list.length} engines`}</span> : undefined}
        actions={registerButton}
      />
      {engines.isError ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconAlertTriangle aria-hidden />
            </EmptyMedia>
            <EmptyTitle>Inference engines didn’t load</EmptyTitle>
            <EmptyDescription>The request failed. Check your connection and try again.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={() => void engines.refetch()}>
              Try again
            </Button>
          </EmptyContent>
        </Empty>
      ) : engines.isPending ? (
        <ListSkeleton />
      ) : list.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconServer2 aria-hidden />
            </EmptyMedia>
            <EmptyTitle>No inference engines are registered</EmptyTitle>
            <EmptyDescription>Only registered engines are offered as self-hosted choices across the console.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <EnginesTable engines={list} onEdit={setEditing} onRetire={setRetiring} />
      )}
      <RegisterEngineDialog open={registering} onOpenChange={setRegistering} />
      <EditEngineDialog engine={editing} onClose={() => setEditing(null)} onReload={() => { setEditing(null); void engines.refetch(); }} />
      <RetireEngineDialog engine={retiring} onClose={() => setRetiring(null)} />
    </div>
  );
}
