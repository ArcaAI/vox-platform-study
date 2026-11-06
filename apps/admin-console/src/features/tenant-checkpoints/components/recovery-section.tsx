'use client';

import { useState } from 'react';
import { IconArchive, IconDownload, IconUpload } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatBytes, formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useAdoptArchive, useArchives, useRecoveryCheckpoint } from '../api/hooks';
import type { RecoverableArchive, TenantCheckpoint } from '../api/types';
import { RecoverTenantDialog } from './recover-tenant-dialog';
import { RecoveryUploadDialog } from './recovery-upload-dialog';

const EMPTY = '—';

/** An archive the admin adopted or uploaded this session, waiting for verification. */
interface PendingRecovery {
  checkpointId: string;
  tenantId: string;
  /** Unverified header value; only a hint. */
  tenantKey: string | null;
  tenantExists: boolean;
}

function PendingRow({ pending }: { pending: PendingRecovery }) {
  const checkpoint = useRecoveryCheckpoint(pending.tenantId, pending.checkpointId);
  const [recoverOpen, setRecoverOpen] = useState(false);
  const status = checkpoint.data?.status;
  // The tenant route may not serve a missing tenant; the recover route enforces READY itself.
  const unknown = checkpoint.isError;
  const ready = status === 'READY' || unknown;
  const failed = status === 'FAILED' || status === 'CANCELLED';

  return (
    <TableRow>
      <TableCell className="font-medium">{pending.tenantKey ?? EMPTY}</TableCell>
      <TableCell className="text-muted-foreground font-mono text-xs">{pending.tenantId}</TableCell>
      <TableCell>
        {failed ? (
          <Badge variant="destructive">Verification failed</Badge>
        ) : ready ? (
          <Badge>{unknown ? 'Status unknown' : 'Verified'}</Badge>
        ) : (
          <Badge variant="secondary">Verifying</Badge>
        )}
      </TableCell>
      <TableCell className="text-right">
        {pending.tenantExists ? (
          <span className="text-muted-foreground text-xs">This tenant exists. Restore it from that tenant&rsquo;s Checkpoints page.</span>
        ) : ready ? (
          <>
            <Button size="sm" onClick={() => setRecoverOpen(true)}>
              Recover tenant
            </Button>
            <RecoverTenantDialog open={recoverOpen} onOpenChange={setRecoverOpen} checkpointId={pending.checkpointId} tenantKeyHint={pending.tenantKey} />
          </>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

function ArchiveRow({ archive, onAdopted }: { archive: RecoverableArchive; onAdopted: (checkpoint: TenantCheckpoint, archive: RecoverableArchive) => void }) {
  const adopt = useAdoptArchive();

  function handleAdopt() {
    adopt.mutate(archive.objectKey, {
      onSuccess: (checkpoint) => {
        toast.success('Archive adopted; verifying');
        onAdopted(checkpoint, archive);
      },
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <TableRow>
      <TableCell>
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{archive.readable ? (archive.tenantKey ?? EMPTY) : 'Unreadable header'}</span>
          <span className="text-muted-foreground font-mono text-xs">{archive.tenantId}</span>
        </div>
      </TableCell>
      <TableCell>
        <Badge variant="outline" title="Read from the archive header, which proves nothing until the archive is adopted and verified">
          Unverified
        </Badge>
      </TableCell>
      <TableCell className="text-muted-foreground">{archive.createdAt ? formatDateTime(archive.createdAt) : EMPTY}</TableCell>
      <TableCell className="text-muted-foreground tabular-nums">{formatBytes(archive.sizeBytes)}</TableCell>
      <TableCell className="text-muted-foreground">{archive.includesMedia === undefined ? EMPTY : archive.includesMedia ? 'With media' : 'No media'}</TableCell>
      <TableCell>{archive.tenantExists ? <Badge variant="outline">Tenant exists</Badge> : <Badge variant="secondary">Tenant missing</Badge>}</TableCell>
      <TableCell className="text-right">
        <Button size="sm" variant="outline" onClick={handleAdopt} disabled={adopt.isPending} aria-label={`Adopt archive ${archive.checkpointId}`}>
          {adopt.isPending ? <Spinner /> : <IconDownload aria-hidden />}
          Adopt
        </Button>
      </TableCell>
    </TableRow>
  );
}

function ArchivesSkeleton() {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      {Array.from({ length: 3 }, (_, index) => (
        <Skeleton key={index} className="h-9 w-full" />
      ))}
    </div>
  );
}

/**
 * Section "Recovery": archives that sit in the checkpoint bucket with no record, adopt, and recover
 * a tenant that was deleted. Header details are unverified until the archive is adopted.
 */
export function RecoverySection() {
  const archives = useArchives();
  const [pending, setPending] = useState<PendingRecovery[]>([]);
  const [uploadOpen, setUploadOpen] = useState(false);

  function track(next: PendingRecovery) {
    setPending((current) => [next, ...current.filter((entry) => entry.checkpointId !== next.checkpointId)]);
  }

  return (
    <section aria-labelledby="recovery-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="recovery-heading" className="text-lg font-medium">
            Recovery
          </h2>
          <p className="text-muted-foreground text-sm">
            Archives in storage that no checkpoint record points to. Tenant details below come from the archive header and are unverified until adopted.
          </p>
        </div>
        <Button variant="outline" onClick={() => setUploadOpen(true)}>
          <IconUpload aria-hidden />
          Upload archive for a missing tenant
        </Button>
      </div>
      {pending.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Adopted and uploaded</h3>
          <Table aria-label="Adopted and uploaded archives">
            <TableHeader>
              <TableRow>
                <TableHead>Tenant key</TableHead>
                <TableHead>Tenant id</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pending.map((entry) => (
                <PendingRow key={entry.checkpointId} pending={entry} />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {archives.isLoading ? (
        <ArchivesSkeleton />
      ) : archives.isError ? (
        <ErrorState title="Couldn’t load archives" error={archives.error} onRetry={() => void archives.refetch()} />
      ) : (archives.data ?? []).length === 0 ? (
        <EmptyState icon={IconArchive} title="No unrecorded archives" description="Every archive in storage has a checkpoint record." />
      ) : (
        <Table aria-label="Archives without a record">
          <TableHeader>
            <TableRow>
              <TableHead>Tenant</TableHead>
              <TableHead>Details</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Media</TableHead>
              <TableHead>Tenant</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(archives.data ?? []).map((archive) => (
              <ArchiveRow
                key={archive.objectKey}
                archive={archive}
                onAdopted={(checkpoint, source) =>
                  track({ checkpointId: checkpoint.id, tenantId: source.tenantId, tenantKey: source.tenantKey ?? null, tenantExists: source.tenantExists })
                }
              />
            ))}
          </TableBody>
        </Table>
      )}
      <RecoveryUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onUploaded={(checkpoint, tenantId) => track({ checkpointId: checkpoint.id, tenantId, tenantKey: null, tenantExists: false })}
      />
    </section>
  );
}
