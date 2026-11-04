'use client';

import { useMemo } from 'react';
import { IconAlertTriangle, IconFileText } from '@tabler/icons-react';
import type { ActivityItemEntry, ActivityLifecycleEntry, ConsultationProcessing, ConsultationStatus } from '@arcaai/types';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import { formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useNoteProvenance, useTranscriptSegmentsBySeq, type ItemDetailTab } from '../../../api';
import { DetailList } from '../activity-detail';
import { authorLabel, humanizeSlug } from '../activity-format';
import { NoteCoverageGapsSection } from '../note-coverage-gaps-section';
import { SectionCard, SectionSkeleton, SourceTime, useItemText } from './context-shared';
import { claimOffsets, parseNoteClaims, provenanceClaimOffsets, type EvidenceClaim, type NoteClaim } from './note-claims';

const HUMAN_CHANGE_SOURCES = new Set(['manual', 'user_edit']);

export function isApprovedStatus(status: ConsultationStatus | undefined): boolean {
  return status === 'APPROVED' || status === 'CLOSED_COMPLETE';
}

function otherSourceLabel(source: string): string {
  return `${source.startsWith('A') ? 'Attachment' : 'Recap'} ${source}`;
}

function ClaimRow({
  claim,
  offsetBySeq,
  evidence,
  looking,
  lookupFailed,
  approved,
}: {
  claim: NoteClaim;
  offsetBySeq: ReadonlyMap<number, number>;
  evidence: readonly EvidenceClaim[];
  looking: boolean;
  lookupFailed: boolean;
  approved: boolean;
}) {
  const offsets = claimOffsets(claim, offsetBySeq, evidence);
  const hasSource = offsets.length > 0 || claim.otherSources.length > 0;
  return (
    <li data-slot="note-claim" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
      <span className="min-w-0 wrap-anywhere">{claim.text}</span>
      {claim.isClaim ? (
        <>
          {offsets.map((offsetMs) => (
            <SourceTime key={offsetMs} offsetMs={offsetMs} />
          ))}
          {claim.otherSources.map((source) => (
            <Badge key={source} variant="outline">
              {otherSourceLabel(source)}
            </Badge>
          ))}
          {hasSource ? null : looking ? (
            <Skeleton className="h-5 w-12 self-center rounded-full" />
          ) : lookupFailed ? (
            <span className="text-muted-foreground text-xs">Source not checked</span>
          ) : (
            <StatusBadge label="No source found" colorRole={approved ? 'warning' : 'destructive'} />
          )}
        </>
      ) : null}
    </li>
  );
}

function NoteClaims({ consultationId, note, content, approved }: { consultationId: string; note: ActivityItemEntry; content: string | null; approved: boolean }) {
  const sections = useMemo(() => parseNoteClaims(content), [content]);
  const seqs = useMemo(() => sections.flatMap((section) => section.claims.flatMap((claim) => claim.segmentSeqs)), [sections]);
  const provenance = useNoteProvenance(consultationId, note.id);
  const segments = useTranscriptSegmentsBySeq(consultationId, seqs);
  const offsetBySeq = useMemo(() => new Map((segments.data ?? []).map((segment) => [segment.idx, segment.offsetMs])), [segments.data]);
  const evidence = useMemo(() => provenanceClaimOffsets(provenance.data?.citationsMap, provenance.data?.citedSegments ?? []), [provenance.data]);
  const looking = provenance.isLoading || segments.isLoading;
  const lookupFailed = provenance.isError || segments.isError;

  if (sections.length === 0) return <p className="text-muted-foreground text-sm">This note has no text.</p>;
  return (
    <div className="flex flex-col divide-y">
      {sections.map((section, index) => (
        <div key={`${section.heading ?? 'lead'}-${index}`} className="flex flex-col gap-2 py-3">
          {section.heading ? <h3 className="text-sm font-medium">{section.heading}</h3> : null}
          <ul className="flex flex-col gap-1.5">
            {section.claims.map((claim) => (
              <ClaimRow key={claim.id} claim={claim} offsetBySeq={offsetBySeq} evidence={evidence} looking={looking} lookupFailed={lookupFailed} approved={approved} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** AC-17, AC-18 — the newest note: its approval state, who wrote it, and a source for every claim. */
export function FinalSummarySection({
  consultationId,
  note,
  approval,
  status,
  processing,
  onCompare,
  onOpenRuns,
  onOpenTimeline,
}: {
  consultationId: string;
  note: ActivityItemEntry | undefined;
  approval: ActivityLifecycleEntry | undefined;
  status: ConsultationStatus | undefined;
  processing: ConsultationProcessing | undefined;
  onCompare: (itemId: string, options: { detailTab: ItemDetailTab; tab: 'notes' }) => void;
  onOpenRuns: () => void;
  onOpenTimeline: () => void;
}) {
  const content = useItemText(consultationId, note);
  if (!note) {
    return processing === 'FAILED' ? (
      <EmptyState
        icon={IconAlertTriangle}
        title="The summary could not be written"
        description="The run that writes the note failed. The doctor can retry it from the consultation."
        action={
          <Button type="button" variant="outline" onClick={onOpenRuns}>
            Open AI runs
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={IconFileText}
        title="The summary isn’t ready"
        description="It is written after the doctor stops recording. Encounter recaps appear here first."
        action={
          <Button type="button" variant="outline" onClick={onOpenTimeline}>
            See the timeline
          </Button>
        }
      />
    );
  }
  if (content.isLoading) return <SectionSkeleton label="Loading the final summary" />;
  if (content.error) return <ErrorState title={'Couldn’t load the final summary'} error={content.error} onRetry={() => void content.refetch()} />;

  const approved = isApprovedStatus(status) || approval !== undefined;
  const editedByPerson = HUMAN_CHANGE_SOURCES.has(note.latestVersion.changeSource);
  return (
    <SectionCard
      title="Final summary"
      badge={<Badge variant="secondary">v{note.latestVersion.number}</Badge>}
      actions={
        <Button type="button" variant="outline" size="sm" onClick={() => onCompare(note.id, { detailTab: 'changes', tab: 'notes' })}>
          Compare versions
        </Button>
      }
    >
      <p role="note" className="bg-muted/40 rounded-md border px-3 py-2 text-sm">
        {approved ? (
          <>
            <span className="font-medium">
              {approval ? `Approved by ${approval.actorName ?? 'an unknown user'}, ${formatDateTime(approval.at)}.` : 'Approved.'}
            </span>{' '}
            This is the signed record and it can no longer be edited.
          </>
        ) : status === 'CLOSED_INCOMPLETE' ? (
          <span className="font-medium">Closed without approval.</span>
        ) : (
          <span className="font-medium">Not approved yet.</span>
        )}
      </p>
      <DetailList
        rows={[
          ['Written by', note.run ? `AI · ${note.run.agentSlug ? humanizeSlug(note.run.agentSlug) : note.run.model}` : authorLabel(note.latestVersion).name],
          ['Edited by', editedByPerson ? authorLabel(note.latestVersion).name : null],
          ['Workflow', note.run?.workflowSlug ? humanizeSlug(note.run.workflowSlug) : null],
          ['Covers', note.encounterSeq !== null ? `Encounter ${note.encounterSeq}` : null],
        ]}
      />
      <NoteClaims consultationId={consultationId} note={note} content={content.text} approved={approved} />
      <NoteCoverageGapsSection consultationId={consultationId} noteId={note.id} />
    </SectionCard>
  );
}
