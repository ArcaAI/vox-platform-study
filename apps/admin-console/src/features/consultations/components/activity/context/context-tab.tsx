'use client';

import { useEffect, useMemo } from 'react';
import type { ActivityEntry, ActivityItemEntry, ActivityKind, ActivityLifecycleEntry, ConsultationProcessing, ConsultationStatus, EncounterBlock } from '@arcaai/types';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { ErrorState } from '@/shared/state/error-state';
import { useConsultationActivity, useConsultationAttachments, type ActivityFilters, type ItemDetailTab } from '../../../api';
import { formatClockTime } from '../activity-format';
import { AttachmentsSection } from './attachments-section';
import { FinalSummarySection, isApprovedStatus } from './final-summary-section';
import { ItemsSection } from './item-sections';
import { RecapSection } from './recap-section';

export const DEFAULT_CONTEXT_SECTION = 'summary';

const RECAP_SECTION = /^recap:(\d+)$/;
const LIVE_NOTE_SUBTYPE = 'LIVE_SOAP_SNAPSHOT';

const CONTEXT_KINDS: ActivityKind[] = ['NOTE', 'PRE_SUMMARY', 'CASE_NOTE', 'ENCOUNTER_RECAP', 'STRUCTURED', 'ATTACHMENT', 'LIFECYCLE'];
const CONTEXT_FILTERS: ActivityFilters = { kinds: CONTEXT_KINDS, grouping: 'none', limit: 100 };

interface NavItem {
  id: string;
  label: string;
  note: string;
}

/** One row of chips when the pane is narrow; a labelled list of sections when it has the room. */
function NavGroup({ title, items, section, onSelect }: { title: string; items: NavItem[]; section: string; onSelect: (id: string) => void }) {
  return (
    <div className="contents @3xl:flex @3xl:shrink-0 @3xl:flex-col @3xl:gap-1">
      <p className="text-muted-foreground hidden px-2 text-xs font-medium @3xl:block">{title}</p>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-current={item.id === section ? 'true' : undefined}
          onClick={() => onSelect(item.id)}
          className="hover:bg-accent aria-[current=true]:bg-accent aria-[current=true]:border-primary focus-visible:ring-ring flex min-h-8 items-center gap-2 rounded-full border px-3 py-1 text-left text-sm whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none @3xl:w-full @3xl:justify-between @3xl:rounded-md @3xl:border-transparent @3xl:px-2"
        >
          <span>{item.label}</span>
          {item.note ? <span className="text-muted-foreground text-xs tabular-nums">{item.note}</span> : null}
        </button>
      ))}
    </div>
  );
}

function ContextSkeleton() {
  return (
    <div role="status" aria-label="Loading the context" className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap gap-1.5">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-8 w-24 rounded-full" />
        ))}
      </div>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
    </div>
  );
}

const isItem = (entry: ActivityEntry): entry is ActivityItemEntry => entry.entryType === 'item';
const newestFirst = (entries: ActivityItemEntry[]) => [...entries].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));

/**
 * AC-17 — what went in and what came out of a consultation, one section at a time. Sections hold
 * decrypted clinical text and each read is audited, so a section reads only when it opens.
 */
export function ContextTab({
  consultationId,
  encounters,
  status,
  processing,
  section,
  onSectionChange,
  onOpenItem,
  onOpenRuns,
  onOpenTimeline,
}: {
  consultationId: string;
  encounters: readonly EncounterBlock[];
  status: ConsultationStatus | undefined;
  processing: ConsultationProcessing | undefined;
  section: string;
  onSectionChange: (section: string) => void;
  onOpenItem: (itemId: string, options?: { detailTab?: ItemDetailTab }) => void;
  onOpenRuns: () => void;
  onOpenTimeline: () => void;
}) {
  const feed = useConsultationActivity(consultationId, CONTEXT_FILTERS);
  // Never fetches from here: only the Attachments section reads the list, and then its count shows.
  const attachments = useConsultationAttachments(consultationId, { enabled: section === 'attachments' });

  // This feed is a narrow, short list, and the note or its approval may sit on a later page.
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = feed;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const entries = useMemo(() => (feed.data?.pages ?? []).flatMap((page) => page.items), [feed.data]);
  const items = useMemo(() => entries.filter(isItem), [entries]);
  const ofKind = (kind: ActivityKind) => items.filter((entry) => entry.kind === kind);

  if (feed.isPending) return <ContextSkeleton />;
  if (feed.isError) return <ErrorState title={'Couldn’t load the context'} error={feed.error} onRetry={() => void feed.refetch()} />;

  const note = newestFirst(ofKind('NOTE'))[0];
  const approval = entries.filter((entry): entry is ActivityLifecycleEntry => entry.entryType === 'lifecycle' && entry.type === 'approved').at(-1);
  const recaps = ofKind('ENCOUNTER_RECAP').filter((entry): entry is ActivityItemEntry & { encounterSeq: number } => entry.encounterSeq !== null);
  // A live-note snapshot is filed as a pre-summary, but it is the note as it stood, not a pre-summary.
  const preSummaries = newestFirst(ofKind('PRE_SUMMARY').filter((entry) => entry.metadata?.subType !== LIVE_NOTE_SUBTYPE));
  const caseNotes = newestFirst(ofKind('CASE_NOTE'));
  const structured = newestFirst(ofKind('STRUCTURED'));

  const summaryNote = !note ? '' : isApprovedStatus(status) || approval ? 'Approved' : 'Not approved';
  const outcome: NavItem[] = [
    { id: 'summary', label: 'Final summary', note: summaryNote },
    ...recaps
      .sort((a, b) => a.encounterSeq - b.encounterSeq)
      .map((entry) => ({ id: `recap:${entry.encounterSeq}`, label: `Encounter ${entry.encounterSeq} recap`, note: formatClockTime(entry.occurredAt) })),
  ];
  const before: NavItem[] = [
    { id: 'pre', label: 'Pre-summary', note: preSummaries[0] ? formatClockTime(preSummaries[0].occurredAt) : '' },
    { id: 'case', label: 'Case note', note: caseNotes[0] ? `v${caseNotes[0].latestVersion.number}` : '' },
  ];
  const sentIn: NavItem[] = [
    { id: 'fields', label: 'Structured fields', note: structured.length > 0 ? String(structured.length) : '' },
    { id: 'attachments', label: 'Attachments', note: attachments.data ? String(attachments.data.length) : '' },
  ];

  const recapSeq = Number(RECAP_SECTION.exec(section)?.[1] ?? Number.NaN);
  let pane: React.ReactNode;
  if (!Number.isNaN(recapSeq)) {
    pane = (
      <RecapSection
        consultationId={consultationId}
        seq={recapSeq}
        encounter={encounters.find((block) => block.seq === recapSeq)}
        entry={recaps.find((entry) => entry.encounterSeq === recapSeq)}
      />
    );
  } else if (section === 'pre') {
    pane = <ItemsSection consultationId={consultationId} entries={preSummaries} emptyTitle="No pre-summary" emptyDescription="A pre-summary is written before the visit, when there is an earlier record to draw on." />;
  } else if (section === 'case') {
    pane = <ItemsSection consultationId={consultationId} entries={caseNotes} emptyTitle="No case note" emptyDescription="A case note carries the patient's background across linked consultations." />;
  } else if (section === 'fields') {
    pane = <ItemsSection consultationId={consultationId} entries={structured} structured emptyTitle="No structured fields" emptyDescription="Fields sent by the hospital system appear here." />;
  } else if (section === 'attachments') {
    pane = <AttachmentsSection consultationId={consultationId} items={items} onOpenItem={(itemId) => onOpenItem(itemId)} />;
  } else {
    pane = (
      <FinalSummarySection
        consultationId={consultationId}
        note={note}
        approval={approval}
        status={status}
        processing={processing}
        onCompare={onOpenItem}
        onOpenRuns={onOpenRuns}
        onOpenTimeline={onOpenTimeline}
      />
    );
  }

  return (
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 @3xl:grid-cols-[14rem_minmax(0,1fr)] @3xl:grid-rows-[minmax(0,1fr)]">
        <nav aria-label="Context sections" className="flex flex-wrap gap-1.5 @3xl:flex-col @3xl:flex-nowrap @3xl:gap-3 @3xl:overflow-y-auto">
          <NavGroup title="Outcome" items={outcome} section={section} onSelect={onSectionChange} />
          <NavGroup title="Before the visit" items={before} section={section} onSelect={onSectionChange} />
          <NavGroup title="Sent in" items={sentIn} section={section} onSelect={onSectionChange} />
        </nav>
        <div className="min-h-0 min-w-0 overflow-y-auto">{pane}</div>
      </div>
    </div>
  );
}
