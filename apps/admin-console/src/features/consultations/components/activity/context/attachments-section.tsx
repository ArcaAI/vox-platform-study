'use client';

import { useState } from 'react';
import { IconExternalLink, IconPaperclip, IconTimeline } from '@tabler/icons-react';
import type { ActivityItemEntry, AdminConsultationAttachment, AdminConsultationAttachmentDetail, AttachmentStatus } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { StatusBadge, type StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import { formatBytes, formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useConsultationAttachment, useConsultationAttachments } from '../../../api';
import { DetailList } from '../activity-detail';
import { attachmentFailureReason, attachmentKindLabel, fileTypeLabel } from '../activity-format';
import { PlayFromButton } from '../player/play-from-button';

const STATUS: Record<AttachmentStatus, { label: string; role: StatusColorRole }> = {
  INTENT: { label: 'Upload started', role: 'neutral' },
  UPLOADED: { label: 'Uploaded', role: 'neutral' },
  PROCESSING: { label: 'Processing', role: 'ai' },
  READY: { label: 'Ready', role: 'success' },
  FAILED: { label: 'Failed', role: 'destructive' },
  EXPIRED: { label: 'Expired', role: 'warning' },
};

const nameOf = (file: AdminConsultationAttachment) => file.fileName ?? `${attachmentKindLabel(file.kind)} file`;
export { STATUS as ATTACHMENT_STATUS, nameOf as attachmentName };
const encounterOf = (file: AdminConsultationAttachment) => (file.encounterSeq === null ? 'Before recording' : `Encounter ${file.encounterSeq}`);

function ListSkeleton() {
  return (
    <div role="status" aria-label="Loading attachments" className="flex flex-col gap-2">
      {Array.from({ length: 3 }, (_, index) => (
        <Skeleton key={index} className="h-14 w-full" />
      ))}
    </div>
  );
}

/** The file itself, from its presigned link. A type the browser cannot show is opened instead. */
function FilePreview({ file }: { file: AdminConsultationAttachmentDetail }) {
  if (!file.url) return <p className="text-muted-foreground text-sm">No link could be made for this file.</p>;
  if (file.mime.startsWith('image/')) {
    // eslint-disable-next-line @next/next/no-img-element -- a presigned object-store link: nothing for next/image to optimise or cache
    return <img src={file.url} alt={nameOf(file)} className="bg-muted/40 max-h-72 w-full rounded-md border object-contain" />;
  }
  if (file.mime.startsWith('audio/')) {
    return <audio controls preload="none" src={file.url} aria-label={nameOf(file)} className="w-full" />;
  }
  if (file.mime === 'application/pdf') {
    // Not sandboxed: browsers refuse their PDF viewer inside a sandbox. The file passed the gateway's
    // content check when it was uploaded, and it loads from the object store's origin, not this one.
    return <iframe src={file.url} title={nameOf(file)} className="bg-muted/40 h-72 w-full rounded-md border" />;
  }
  return <p className="text-muted-foreground text-sm">This file type has no preview. Open it to read it.</p>;
}

function OpenedFile({ consultationId, file }: { consultationId: string; file: AdminConsultationAttachment }) {
  const detail = useConsultationAttachment(consultationId, file.attachmentId);
  if (detail.isPending) {
    return (
      <div role="status" aria-label="Opening the file" className="flex flex-col gap-2">
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  if (detail.isError) return <ErrorState title={'Couldn’t open this file'} error={detail.error} onRetry={() => void detail.refetch()} />;
  return (
    <>
      <FilePreview file={detail.data} />
      {detail.data.url ? (
        <Button asChild variant="outline" size="sm" className="self-start">
          <a href={detail.data.url} target="_blank" rel="noopener noreferrer">
            <IconExternalLink aria-hidden />
            Open file
          </a>
        </Button>
      ) : null}
      <p className="text-muted-foreground text-xs">Opening a file is logged. Its link stops working after a while; select the file again for a new one.</p>
    </>
  );
}

function FileDetail({
  consultationId,
  file,
  item,
  onOpenItem,
}: {
  consultationId: string;
  file: AdminConsultationAttachment;
  /** The context item the file became, when the feed has it. */
  item: ActivityItemEntry | undefined;
  onOpenItem: (itemId: string) => void;
}) {
  const extracted = item?.latestVersion.content;
  return (
    <aside aria-label="Attachment detail" className="bg-card flex min-w-0 flex-col gap-3 rounded-md border p-4">
      <h3 className="text-sm font-medium wrap-anywhere">{nameOf(file)}</h3>
      {file.status === 'READY' ? (
        <OpenedFile consultationId={consultationId} file={file} />
      ) : file.status === 'FAILED' || file.status === 'EXPIRED' ? (
        <p className="text-sm">{attachmentFailureReason(file.failureCode, file.status)}</p>
      ) : (
        <p className="text-muted-foreground text-sm">This file is still being processed, so there is nothing to open yet.</p>
      )}
      <DetailList
        rows={[
          ['Added by', file.createdByName ?? (file.createdBy ? 'Unknown user' : 'System')],
          ['Added', formatDateTime(file.createdAt)],
          ['Encounter', encounterOf(file)],
          ['Type', fileTypeLabel(file.mime, file.kind)],
        ]}
      />
      {extracted ? (
        <div className="flex flex-col gap-1">
          <h4 className="text-sm font-medium">Extracted text</h4>
          <p className="text-sm wrap-anywhere whitespace-pre-wrap">{extracted}</p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {item?.recordingOffsetMs !== undefined ? <PlayFromButton offsetMs={item.recordingOffsetMs} /> : null}
        {file.contextItemId ? (
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenItem(file.contextItemId as string)}>
            <IconTimeline aria-hidden />
            Show in Timeline
          </Button>
        ) : null}
      </div>
    </aside>
  );
}

/**
 * AC-19 — every file handed to the consultation, whatever became of it. The list carries no links:
 * selecting a READY file is what opens it, which hands out a link and writes an audit row.
 */
export function AttachmentsSection({
  consultationId,
  items,
  onOpenItem,
}: {
  consultationId: string;
  items: readonly ActivityItemEntry[];
  onOpenItem: (itemId: string) => void;
}) {
  const files = useConsultationAttachments(consultationId);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (files.isPending) return <ListSkeleton />;
  if (files.isError) return <ErrorState title={'Couldn’t load the attachments'} error={files.error} onRetry={() => void files.refetch()} />;
  if (files.data.length === 0) {
    return <EmptyState icon={IconPaperclip} title="No attachments" description="Files the doctor or the hospital system adds to this consultation appear here." />;
  }
  const selected = files.data.find((file) => file.attachmentId === selectedId);
  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
      <section aria-label="Attachments" className="flex min-w-0 flex-col gap-2">
        <ul className="flex flex-col gap-2">
          {files.data.map((file) => {
            const status = STATUS[file.status];
            return (
              <li key={file.attachmentId}>
                <button
                  type="button"
                  aria-pressed={file.attachmentId === selectedId}
                  onClick={() => setSelectedId(file.attachmentId)}
                  className="hover:bg-accent aria-pressed:border-l-primary aria-pressed:bg-accent/50 focus-visible:ring-ring bg-card flex w-full items-center justify-between gap-3 rounded-md border border-l-2 px-3 py-2 text-left focus-visible:ring-2 focus-visible:outline-none"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium wrap-anywhere">{nameOf(file)}</span>
                    <span className="text-muted-foreground text-xs">
                      {`${attachmentKindLabel(file.kind)} · ${formatBytes(file.sizeBytes)} · ${encounterOf(file)}${file.purpose === 'feedback' ? ' · on feedback' : ''}`}
                    </span>
                  </span>
                  <StatusBadge label={status.label} colorRole={status.role} />
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      {selected ? (
        <FileDetail
          key={selected.attachmentId}
          consultationId={consultationId}
          file={selected}
          item={items.find((candidate) => candidate.id === selected.contextItemId)}
          onOpenItem={onOpenItem}
        />
      ) : (
        <p className="text-muted-foreground text-sm">Select a file to see it. Opening a file is logged.</p>
      )}
    </div>
  );
}
