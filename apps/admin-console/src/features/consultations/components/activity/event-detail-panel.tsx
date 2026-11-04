'use client';

import { IconX } from '@tabler/icons-react';
import type { ActivityAttachmentFailureEntry, ActivityFeedbackEntry, ActivityLifecycleEntry } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { formatDateTime } from '@/shared/format';
import { STATUS_META } from '../consultation-status-badge';
import { DetailList } from './activity-detail';
import { attachmentFailureReason, attachmentKindLabel, entryActor, feedbackReasonsText, humanizeEventType, processingLabel } from './activity-format';
import { entryTitle } from './activity-model';
import { PlayFromButton } from './player/play-from-button';

type EventEntry = ActivityLifecycleEntry | ActivityFeedbackEntry | ActivityAttachmentFailureEntry;

function occurredAt(entry: EventEntry): string | undefined {
  return entry.entryType === 'lifecycle' ? entry.at : entry.occurredAt;
}

/** The state a lifecycle or processing move left the consultation in. */
function movedTo(entry: ActivityLifecycleEntry): string | null {
  const states = [entry.status ? STATUS_META[entry.status].label : null, entry.processing ? processingLabel(entry.processing) : null].filter(Boolean);
  return states.length > 0 ? states.join(' · ') : null;
}

/** TASK-1143 AC-9, AC-10 — the detail of a Timeline row that is not an item, beside the list. */
export function EventDetailPanel({
  entry,
  onClose,
  onOpenAttachments,
  embedded = false,
}: {
  entry: EventEntry;
  onClose: () => void;
  onOpenAttachments: () => void;
  /** Inside the mobile sheet: the sheet owns the title, the close control and the scroll. */
  embedded?: boolean;
}) {
  const title = entryTitle(entry);
  const encounterSeq = entry.entryType === 'feedback' ? null : (entry.encounterSeq ?? null);
  return (
    <section
      role="region"
      aria-label="Event detail"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
      className={embedded ? 'flex min-w-0 flex-col gap-3' : 'bg-card flex min-h-0 min-w-0 flex-col overflow-y-auto rounded-md border'}
    >
      <div className={embedded ? 'sr-only' : 'flex items-center gap-2 border-b px-4 py-3'}>
        <h2 className="text-sm font-medium">{title}</h2>
        {embedded ? null : (
          <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" aria-label="Close event detail" onClick={onClose}>
            <IconX aria-hidden />
          </Button>
        )}
      </div>
      <div className={embedded ? 'flex flex-col gap-3' : 'flex flex-col gap-3 px-4 py-3'}>
        <DetailList
          rows={[
            ['When', formatDateTime(occurredAt(entry))],
            ['By', entryActor(entry)],
            ['Encounter', encounterSeq ?? 'None'],
            ['In recording', entry.recordingOffsetMs !== undefined ? <PlayFromButton offsetMs={entry.recordingOffsetMs} withWords /> : 'Not in the recording'],
            ['Moved to', entry.entryType === 'lifecycle' ? movedTo(entry) : null],
            ['Reason', entry.entryType === 'lifecycle' && entry.processingReason ? humanizeEventType(entry.processingReason.toLowerCase()) : null],
            ['Closed', entry.entryType === 'lifecycle' && entry.closedReason ? humanizeEventType(entry.closedReason.toLowerCase()) : null],
            ['File', entry.entryType === 'attachment_failure' ? attachmentKindLabel(entry.kind) : null],
            ['Rating', entry.entryType === 'feedback' ? (entry.rating ?? 'None') : null],
            ['Reasons', entry.entryType === 'feedback' && entry.reasonCodes.length > 0 ? feedbackReasonsText(entry.reasonCodes) : null],
          ]}
        />
        {entry.entryType === 'attachment_failure' ? <p className="text-sm">{attachmentFailureReason(entry.failureCode, entry.status)}</p> : null}
        {entry.entryType === 'feedback' && entry.comment ? <p className="text-sm wrap-anywhere whitespace-pre-line">{entry.comment}</p> : null}
        {entry.entryType === 'attachment_failure' ? (
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={onOpenAttachments}>
            Open in Context
          </Button>
        ) : null}
      </div>
    </section>
  );
}
