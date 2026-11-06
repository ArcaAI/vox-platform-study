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
import { useAdoptArchive, useArchives } from '../api/hooks';
import type { RecoverableArchive } from '../api/types';
import { RecoverTenantDialog } from './recover-tenant-dialog';
import { RecoveryUploadDialog } from './recovery-upload-dialog';

const EMPTY = '—';

function ArchiveStatus({ archive }: { archive: RecoverableArchive }) {
  const status = archive.checkpointStatus;
  if (!status) {
    return (
      <Badge variant="outline" title="Read from the archive header, which proves nothing until the archive is adopted and verified">
        Unverified
      </Badge>
    );
  }
  if (status === 'READY') return <Badge>Verified</Badge>;
  if (status === 'FAILED' || status === 'CANCELLED') {
    return (
      <div className="flex flex-col items-start gap-1">
        <Badge variant="destructive">Refused</Badge>
        {archive.failureReason ? <span className="text-muted-foreground font-mono text-xs">{archive.failureReason}</span> : null}
      </div>
    );
  }
  return <Badge variant="secondary">Verifying</Badge>;
}

function ArchiveAction({ archive, onRecover }: { archive: RecoverableArchive; onRecover: (archive: RecoverableArchive) => void }) {
  const adopt = useAdoptArchive();
  const status = archive.checkpointStatus;

  if (status === 'READY') {
    return archive.tenantExists ? null : (
      <Button size="sm" onClick={() => onRecover(archive)}>
        Recover tenant
      </Button>
    );
  }
  const refused = status === 'FAILED' || status === 'CANCELLED';
  if (status && !refused) return null;

  function handleAdopt() {
    adopt.mutate(archive.objectKey, {
      onSuccess: () => toast.success('Archive adopted; verifying'),
      onError: (error) => toast.error(error.message),
    });
  }

  return (
    <Button size="sm" variant="outline" onClick={handleAdopt} disabled={adopt.isPending} aria-label={`${refused ? 'Try again for' : 'Adopt'} archive ${archive.checkpointId}`}>
      {adopt.isPending ? <Spinner /> : <IconDownload aria-hidden />}
      {refused ? 'Try again' : 'Adopt'}
    </Button>
  );
}

function ArchiveRow({ archive, onRecover }: { archive: RecoverableArchive; onRecover: (archive: RecoverableArchive) => void }) {
  return (
    <TableRow>
      <TableCell>
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{archive.readable ? (archive.tenantKey ?? EMPTY) : 'Unreadable header'}</span>
          <span className="text-muted-foreground font-mono text-xs">{archive.tenantId}</span>
        </div>
      </TableCell>
      <TableCell>
        <ArchiveStatus archive={archive} />
      </TableCell>
      <TableCell className="text-muted-foreground">{archive.createdAt ? formatDateTime(archive.createdAt) : EMPTY}</TableCell>
      <TableCell className="text-muted-foreground tabular-nums">{formatBytes(archive.sizeBytes)}</TableCell>
      <TableCell className="text-muted-foreground">{archive.includesMedia === undefined ? EMPTY : archive.includesMedia ? 'With media' : 'No media'}</TableCell>
      <TableCell>{archive.tenantExists ? <Badge variant="outline">Tenant exists</Badge> : <Badge variant="secondary">Tenant missing</Badge>}</TableCell>
      <TableCell className="text-right">
        <ArchiveAction archive={archive} onRecover={onRecover} />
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
 * Section "Recovery": archives that still need attention. All state comes from the server, so a
 * reload never loses the way to recovery. Header details are unverified until the archive is adopted.
 */
export function RecoverySection() {
  const archives = useArchives();
  const [uploadOpen, setUploadOpen] = useState(false);
  // Held here, not in a row: a recovered archive leaves the list, and the result must stay on screen.
  const [recovering, setRecovering] = useState<RecoverableArchive | null>(null);

  return (
    <section aria-labelledby="recovery-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="recovery-heading" className="text-lg font-medium">
            Recovery
          </h2>
          <p className="text-muted-foreground text-sm">
            Archives in storage that still need attention. Tenant details come from the archive header and are unverified until adopted.
          </p>
        </div>
        <Button variant="outline" onClick={() => setUploadOpen(true)}>
          <IconUpload aria-hidden />
          Upload archive for a missing tenant
        </Button>
      </div>
      {archives.isLoading ? (
        <ArchivesSkeleton />
      ) : archives.isError ? (
        <ErrorState title="Couldn’t load archives" error={archives.error} onRetry={() => void archives.refetch()} />
      ) : (archives.data ?? []).length === 0 ? (
        <EmptyState icon={IconArchive} title="Nothing to recover" description="Every archive in storage has a verified checkpoint record." />
      ) : (
        <Table aria-label="Archives that need attention">
          <TableHeader>
            <TableRow>
              <TableHead>Tenant</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Created</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Media</TableHead>
              <TableHead>Tenant record</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(archives.data ?? []).map((archive) => (
              <ArchiveRow key={archive.objectKey} archive={archive} onRecover={setRecovering} />
            ))}
          </TableBody>
        </Table>
      )}
      {recovering ? (
        <RecoverTenantDialog open onOpenChange={(open) => !open && setRecovering(null)} checkpointId={recovering.checkpointId} tenantKeyHint={recovering.tenantKey ?? null} />
      ) : null}
      <RecoveryUploadDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onUploaded={() => void archives.refetch()}
      />
    </section>
  );
}
