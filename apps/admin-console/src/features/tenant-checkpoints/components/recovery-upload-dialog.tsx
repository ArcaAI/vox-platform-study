'use client';

import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Progress } from '@arcaai/ui/components/shadcn/progress';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { DIALOG_SIZE_CLASS } from '@/shared/dialog/dialog-size';
import { formatBytes } from '@/shared/format';
import { useAbortRecoveryUpload, useCompleteRecoveryUpload, useInitRecoveryUpload } from '../api/hooks';
import { putPartViaFetch, uploadInParts } from '../api/upload';
import type { TenantCheckpoint } from '../api/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Upload a .hcp archive for a tenant that no longer exists. Same part driver as the tenant upload;
 * verification refuses an archive that belongs to another tenant, so a wrong id fails safely.
 */
export function RecoveryUploadDialog({
  open,
  onOpenChange,
  onUploaded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUploaded: (checkpoint: TenantCheckpoint, tenantId: string) => void;
}) {
  const uid = useId();
  const init = useInitRecoveryUpload();
  const complete = useCompleteRecoveryUpload();
  const abort = useAbortRecoveryUpload();
  const [tenantId, setTenantId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const uploadId = useRef<string | null>(null);

  const trimmedId = tenantId.trim();
  const idInvalid = trimmedId.length > 0 && !UUID.test(trimmedId);

  function reset() {
    setTenantId('');
    setFile(null);
    setProgress(null);
    setError(null);
    setUploading(false);
    controller.current = null;
    uploadId.current = null;
  }

  async function handleUpload() {
    if (!file || !UUID.test(trimmedId)) return;
    setError(null);
    setUploading(true);
    const signal = (controller.current = new AbortController()).signal;
    try {
      const started = await init.mutateAsync({ tenantId: trimmedId, filename: file.name, sizeBytes: file.size });
      uploadId.current = started.uploadId;
      setProgress({ done: 0, total: started.parts.length });
      const parts = await uploadInParts(file, started, putPartViaFetch, { signal, onProgress: (done, total) => setProgress({ done, total }) });
      const checkpoint = await complete.mutateAsync({ tenantId: trimmedId, uploadId: started.uploadId, parts });
      toast.success('Archive uploaded; verifying');
      onUploaded(checkpoint, trimmedId);
      reset();
      onOpenChange(false);
    } catch (caught) {
      if (!(caught instanceof Error && caught.name === 'AbortError')) {
        setError(caught instanceof Error ? caught.message : 'Upload failed');
        // An initiated-but-unfinished upload would otherwise hold storage until the sweeper runs.
        if (uploadId.current) abort.mutate({ tenantId: trimmedId, uploadId: uploadId.current });
      }
      setUploading(false);
    }
  }

  function handleAbort() {
    controller.current?.abort();
    if (uploadId.current) abort.mutate({ tenantId: trimmedId, uploadId: uploadId.current }, { onSuccess: () => toast.success('Upload aborted') });
    reset();
  }

  function handleOpenChange(next: boolean) {
    if (!next && uploading) return;
    if (!next) reset();
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className={DIALOG_SIZE_CLASS.sm}>
        <DialogHeader>
          <DialogTitle>Upload archive for a missing tenant</DialogTitle>
          <DialogDescription>
            Upload a .hcp archive of a tenant that no longer exists. It is verified first, and an archive that belongs to a different tenant is refused.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${uid}-tenant`}>Tenant id *</Label>
            <Input
              id={`${uid}-tenant`}
              value={tenantId}
              onChange={(event) => setTenantId(event.target.value)}
              disabled={uploading}
              autoComplete="off"
              className="font-mono"
              aria-invalid={idInvalid}
              aria-describedby={idInvalid ? `${uid}-tenant-error` : undefined}
            />
            {idInvalid ? (
              <p id={`${uid}-tenant-error`} className="text-destructive text-xs">
                Enter the tenant id as a UUID, for example 50000000-0000-0000-0000-000000000000.
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${uid}-file`}>Archive file (.hcp) *</Label>
            <Input id={`${uid}-file`} type="file" accept=".hcp" disabled={uploading} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            {file ? (
              <p className="text-muted-foreground text-xs">
                <span className="font-mono">{file.name}</span> &middot; {formatBytes(file.size)}
              </p>
            ) : null}
          </div>
          {progress ? (
            <div className="flex flex-col gap-1">
              <Progress value={progress.total > 0 ? (progress.done / progress.total) * 100 : 0} aria-label="Upload progress" />
              <p aria-live="polite" className="text-muted-foreground text-xs">
                Part {progress.done} of {progress.total} uploaded
              </p>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          {uploading ? (
            <Button variant="outline" onClick={handleAbort}>
              Abort upload
            </Button>
          ) : (
            <Button variant="outline" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
          )}
          <Button disabled={!file || !UUID.test(trimmedId) || uploading} onClick={() => void handleUpload()}>
            {uploading ? <Spinner /> : null}
            Upload
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
