'use client';

import { useMemo } from 'react';
import { IconNotes } from '@tabler/icons-react';
import type { ActivityItemEntry, EncounterBlock } from '@arcaai/types';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { NOTE_KINDS, useConsultationActivity } from '../../api';
import { AuthorName } from './activity-detail';
import { changeSourceLabel, kindLabel } from './activity-format';
import { TimelineSkeleton } from './activity-states';
import { previewText } from './preview-text';
import { parseRecap, recapPlainText } from './recap-model';

function notePreview(entry: ActivityItemEntry): string {
  const content = entry.latestVersion.content;
  if (!('content' in entry.latestVersion)) return 'Preview not loaded — open to read';
  const recap = entry.kind === 'ENCOUNTER_RECAP' ? parseRecap(content) : null;
  return previewText(entry.kind, recap ? recapPlainText(recap) : content) ?? 'No text content';
}

function NoteCard({ entry, selected, onSelect }: { entry: ActivityItemEntry; selected: boolean; onSelect: (entry: ActivityItemEntry) => void }) {
  const versions = entry.versionCount;
  return (
    <button
      type="button"
      data-item-id={entry.id}
      aria-pressed={selected}
      onClick={() => onSelect(entry)}
      className="hover:bg-accent aria-pressed:border-l-primary aria-pressed:bg-accent/50 focus-visible:ring-ring bg-card flex w-full flex-col gap-1.5 rounded-md border border-l-2 px-4 py-3 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none motion-reduce:transition-none"
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{kindLabel(entry.kind)}</span>
        <Badge variant={entry.edited ? 'outline' : 'secondary'}>
          v{entry.latestVersion.number}
          {entry.edited ? ' · edited' : ''}
        </Badge>
        <span className="text-muted-foreground text-xs">
          {versions} {versions === 1 ? 'version' : 'versions'}
        </span>
        <time className="text-muted-foreground ml-auto text-xs" dateTime={entry.latestVersion.createdAt}>
          {formatDateTime(entry.latestVersion.createdAt)}
        </time>
      </span>
      <span data-slot="activity-preview" className="line-clamp-2 text-sm wrap-anywhere whitespace-pre-line">
        {notePreview(entry)}
      </span>
      <span className="text-muted-foreground text-xs">
        {changeSourceLabel(entry.latestVersion.changeSource)} {'·'} <AuthorName record={entry.latestVersion} />
      </span>
    </button>
  );
}

/**
 * TASK-1079 C1 — Notes & versions: one card per note-like item (note, pre-summary, case note,
 * encounter recap), grouped by encounter, with its current version and version count. Selecting a
 * card opens the item detail (versions + diff) beside the list.
 */
export function NotesVersionsTab({
  consultationId,
  encounters,
  selectedItemId,
  onSelect,
}: {
  consultationId: string;
  encounters: EncounterBlock[];
  selectedItemId: string | null;
  onSelect: (entry: ActivityItemEntry) => void;
}) {
  const feed = useConsultationActivity(consultationId, { kinds: [...NOTE_KINDS], grouping: 'none' });
  const notes = useMemo(
    () => (feed.data?.pages ?? []).flatMap((page) => page.items).filter((entry): entry is ActivityItemEntry => entry.entryType === 'item'),
    [feed.data],
  );
  const groups = useMemo(() => {
    const bySeq = new Map<number | null, ActivityItemEntry[]>();
    for (const note of notes) bySeq.set(note.encounterSeq, [...(bySeq.get(note.encounterSeq) ?? []), note]);
    return [...bySeq.entries()].sort(([a], [b]) => (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER));
  }, [notes]);
  const visitType = (seq: number | null) => encounters.find((block) => block.seq === seq)?.visitType;

  if (feed.isPending) return <TimelineSkeleton rows={4} label="Loading notes" />;
  if (feed.isError) return <ErrorState title={'Couldn’t load the notes'} error={feed.error} onRetry={() => void feed.refetch()} />;
  if (notes.length === 0) {
    return (
      <EmptyState
        icon={IconNotes}
        title="No notes yet"
        description="Notes, pre-summaries, case notes and encounter recaps appear here once they are written."
      />
    );
  }
  return (
    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1">
      {groups.map(([seq, entries]) => {
        const label = seq === null ? 'No encounter' : `Encounter ${seq}${visitType(seq) ? ` · ${visitType(seq)}` : ''}`;
        return (
          <section key={seq ?? 'none'} aria-label={label} className="flex flex-col gap-2">
            <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">{label}</h3>
            <ul className="flex flex-col gap-2">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <NoteCard entry={entry} selected={selectedItemId === entry.id} onSelect={onSelect} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {feed.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-center"
          disabled={feed.isFetchingNextPage}
          onClick={() => void feed.fetchNextPage()}
        >
          Load more
        </Button>
      ) : null}
    </div>
  );
}
