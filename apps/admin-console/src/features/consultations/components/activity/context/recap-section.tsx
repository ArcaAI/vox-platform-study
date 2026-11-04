'use client';

import { useMemo } from 'react';
import { IconFileText } from '@tabler/icons-react';
import { RECAP_SECTION_KEYS, type ActivityItemEntry, type EncounterBlock, type EncounterRecap, type RecapCitation, type RecapSectionKey } from '@arcaai/types';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { GatewayError } from '@/shared/api';
import { formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useEncounterRecap, useTranscriptSegmentsBySeq } from '../../../api';
import { DetailList } from '../activity-detail';
import { formatClockTime, formatGap, humanizeSlug } from '../activity-format';
import { useConsultationPlayer } from '../player/player-context';
import { encounterStarts } from '../player/recording-timeline';
import { RECAP_DEFAULT_LABELS } from '../recap-model';
import { SectionCard, SectionSkeleton, SourceTime } from './context-shared';

const SEGMENT_LABEL = /^S(\d+)/;

const segmentSeqOf = (citation: RecapCitation): number | null => {
  const match = citation.kind === 'segment' ? SEGMENT_LABEL.exec(citation.label) : null;
  return match ? Number(match[1]) : null;
};

const sectionLabel = (section: { key: string; label?: string }) => section.label || RECAP_DEFAULT_LABELS[section.key as RecapSectionKey] || section.key;

function sectionOrder(key: string): number {
  const index = RECAP_SECTION_KEYS.indexOf(key as RecapSectionKey);
  return index === -1 ? RECAP_SECTION_KEYS.length : index;
}

function RecapBody({ recap, offsetBySeq }: { recap: EncounterRecap; offsetBySeq: ReadonlyMap<number, number> }) {
  const sections = [...(recap.sections ?? [])].sort((a, b) => sectionOrder(a.key) - sectionOrder(b.key));
  if (sections.length === 0) return <p className="text-sm wrap-anywhere whitespace-pre-wrap">{recap.text}</p>;
  return (
    <div className="flex flex-col gap-3">
      {sections.map((section) => (
        <div key={section.key} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{sectionLabel(section)}</h3>
          {section.lines && section.lines.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {section.lines.map((line, index) => (
                <li key={index} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
                  <span className="min-w-0 wrap-anywhere">{line.text}</span>
                  {line.citations.map((citation) => {
                    const seq = segmentSeqOf(citation);
                    const offsetMs = seq === null ? undefined : offsetBySeq.get(seq);
                    return offsetMs !== undefined ? (
                      <SourceTime key={`${citation.itemId}:${citation.label}`} offsetMs={offsetMs} />
                    ) : (
                      <Badge key={`${citation.itemId}:${citation.label}`} variant="outline">
                        {citation.label}
                      </Badge>
                    );
                  })}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm wrap-anywhere whitespace-pre-wrap">{section.text}</p>
          )}
        </div>
      ))}
    </div>
  );
}

/** AC-17 — one encounter's recap: when it ran, what was recorded, and where each fact was said. */
export function RecapSection({
  consultationId,
  seq,
  encounter,
  entry,
}: {
  consultationId: string;
  seq: number;
  encounter: EncounterBlock | undefined;
  entry: ActivityItemEntry | undefined;
}) {
  const player = useConsultationPlayer();
  const recap = useEncounterRecap(consultationId, seq);
  const seqs = useMemo(
    () =>
      (recap.data?.sections ?? []).flatMap((section) =>
        (section.lines ?? []).flatMap((line) =>
          line.citations.flatMap((citation) => {
            const cited = segmentSeqOf(citation);
            return cited === null ? [] : [cited];
          }),
        ),
      ),
    [recap.data],
  );
  const segments = useTranscriptSegmentsBySeq(consultationId, seqs);
  const offsetBySeq = useMemo(() => new Map((segments.data ?? []).map((segment) => [segment.idx, segment.offsetMs])), [segments.data]);

  if (recap.isPending) return <SectionSkeleton label="Loading the recap" />;
  if (recap.isError) {
    return recap.error instanceof GatewayError && recap.error.status === 404 ? (
      <EmptyState icon={IconFileText} title="No recap for this encounter" description="A recap is written when an encounter's recording stops." />
    ) : (
      <ErrorState title={'Couldn’t load the recap'} error={recap.error} onRetry={() => void recap.refetch()} />
    );
  }

  const startMs = encounterStarts(player?.parts ?? []).find((start) => start.seq === seq)?.startMs;
  return (
    <SectionCard
      title={`Encounter ${seq} recap`}
      badge={<Badge variant="secondary">v{recap.data.versionNumber}</Badge>}
      actions={
        <Button type="button" variant="outline" size="sm" disabled={startMs === undefined} onClick={() => (startMs !== undefined ? player?.seek(startMs) : undefined)}>
          Go to encounter in recording
        </Button>
      }
    >
      <DetailList
        rows={[
          ['Time', encounter ? `${formatClockTime(encounter.startedAt)}${encounter.endedAt ? `–${formatClockTime(encounter.endedAt)}` : ''}` : null],
          ['Length', encounter?.endedAt ? formatGap(Date.parse(encounter.endedAt) - Date.parse(encounter.startedAt)) : null],
          ['Written by', entry?.run ? `AI · ${entry.run.agentSlug ? humanizeSlug(entry.run.agentSlug) : entry.run.model}` : null],
          ['Written at', formatDateTime(recap.data.generatedAt)],
        ]}
      />
      <RecapBody recap={recap.data} offsetBySeq={offsetBySeq} />
    </SectionCard>
  );
}
