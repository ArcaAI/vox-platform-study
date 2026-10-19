'use client';

import { useMemo } from 'react';
import { IconCalendarEvent, IconTimeline } from '@tabler/icons-react';
import type { ActivityEntry, EncounterBlock } from '@arcaai/types';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { formatDuration, formatGap } from './activity-format';

interface EncounterFacts {
  segments: number;
  recapItemId: string | null;
}

/** Segment counts and the recap item per encounter, from the rows the timeline has loaded. */
function factsByEncounter(entries: readonly ActivityEntry[]): Map<number, EncounterFacts> {
  const facts = new Map<number, EncounterFacts>();
  const of = (seq: number) => {
    const existing = facts.get(seq) ?? { segments: 0, recapItemId: null };
    facts.set(seq, existing);
    return existing;
  };
  for (const entry of entries) {
    if (entry.entryType === 'segment_run') of(entry.encounterSeq).segments += entry.count;
    if (entry.entryType === 'item' && entry.encounterSeq !== null) {
      if (entry.kind === 'TRANSCRIPT_SEGMENT') of(entry.encounterSeq).segments += 1;
      if (entry.kind === 'ENCOUNTER_RECAP') of(entry.encounterSeq).recapItemId = entry.id;
    }
  }
  return facts;
}

function durationOf(block: EncounterBlock): string {
  if (!block.endedAt) return 'In progress';
  return formatDuration(new Date(block.endedAt).getTime() - new Date(block.startedAt).getTime());
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm tabular-nums">{children}</dd>
    </div>
  );
}

/**
 * TASK-1079 C1 — Encounters: one card per encounter (visit type, start / end, duration, time away
 * after it, transcript segments, recap). "Show in timeline" narrows the Timeline to that encounter;
 * "Open recap" opens the encounter's recap item.
 */
export function EncountersTab({
  encounters,
  loadedItems,
  partial,
  onShowInTimeline,
  onOpenItem,
}: {
  encounters: EncounterBlock[];
  /** The timeline rows loaded so far (segment counts and recaps are read from them). */
  loadedItems: readonly ActivityEntry[];
  /** More timeline pages exist, so the counts are a lower bound. */
  partial: boolean;
  onShowInTimeline: (seq: number) => void;
  onOpenItem: (itemId: string) => void;
}) {
  const facts = useMemo(() => factsByEncounter(loadedItems), [loadedItems]);
  if (encounters.length === 0) {
    return (
      <EmptyState icon={IconCalendarEvent} title="No encounters yet" description="Each visit in this consultation appears here once it starts." />
    );
  }
  return (
    <ol aria-label={`Encounters (${encounters.length})`} className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
      {encounters.map((block) => {
        const fact = facts.get(block.seq) ?? { segments: 0, recapItemId: null };
        const recapItemId = fact.recapItemId;
        return (
          <li key={block.seq}>
            <section aria-labelledby={`encounter-${block.seq}-title`} className="bg-card flex flex-col gap-3 rounded-md border px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 id={`encounter-${block.seq}-title`} className="text-sm font-semibold">
                  Encounter {block.seq}
                </h3>
                <Badge variant="outline">{block.visitType}</Badge>
                <div className="ml-auto flex flex-wrap gap-2">
                  {recapItemId ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => onOpenItem(recapItemId)}>
                      Open recap
                    </Button>
                  ) : null}
                  <Button type="button" variant="outline" size="sm" onClick={() => onShowInTimeline(block.seq)}>
                    <IconTimeline aria-hidden />
                    Show in timeline
                  </Button>
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-6">
                <Fact label="Started">{formatDateTime(block.startedAt)}</Fact>
                <Fact label="Ended">{block.endedAt ? formatDateTime(block.endedAt) : '—'}</Fact>
                <Fact label="Duration">{durationOf(block)}</Fact>
                <Fact label="Away after">{block.gapAfter ? formatGap(block.gapAfter.durationMs) : '—'}</Fact>
                <Fact label="Transcript segments">{`${fact.segments}${partial ? '+' : ''}`}</Fact>
                <Fact label="Recap">{recapItemId ? 'Written' : 'None yet'}</Fact>
              </dl>
            </section>
          </li>
        );
      })}
    </ol>
  );
}
