'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { IconArrowLeft, IconFileSearch, IconAlertTriangle } from '@tabler/icons-react';
import type { ConsultationTranscriptSegment } from '@arcaai/types';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { formatRecordingOffset } from '@/shared/format';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { PageHeader } from '@/shared/page/page-header';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorBanner, ErrorState } from '@/shared/state/error-state';
import { useConsultationReview, useConsultationReviewTranscript } from '../api';
import { quoteSpans, type ClaimSource, type ReviewClaim } from '../lib/review-claims';
import { buildTranscriptHighlights } from '../lib/transcript-highlights';

const SOURCE_BADGE: Record<Exclude<ClaimSource, 'other'>, { label: string; variant: 'secondary' | 'outline' | 'destructive' }> = {
  cited: { label: 'Evidence linked', variant: 'secondary' },
  partial: { label: 'Partly linked', variant: 'outline' },
  none: { label: 'No source', variant: 'destructive' },
};

const otherSourceLabel = (source: string) => `${source.startsWith('A') ? 'Attachment' : 'Recap'} ${source}`;

function HighlightedText({ text, quotes }: { text: string; quotes: readonly string[] }) {
  return (
    <>
      {buildTranscriptHighlights(text, quoteSpans(text, quotes)).map((run, index) =>
        run.highlighted ? (
          <mark key={index} data-highlight="true" className="bg-warning/20 dark:bg-warning/25 text-foreground rounded-sm px-0.5">
            {run.text}
          </mark>
        ) : (
          <span key={index}>{run.text}</span>
        ),
      )}
    </>
  );
}

function SourceLine({ speaker, offsetMs, children, cited = false }: { speaker: string | null; offsetMs: number | null; children: ReactNode; cited?: boolean }) {
  const place = [speaker, offsetMs === null ? null : formatRecordingOffset(offsetMs)].filter(Boolean).join(', ');
  return (
    <div data-cited={cited ? 'true' : undefined} className={cited ? 'border-warning bg-warning/10 flex flex-col gap-1 rounded-sm border-l-2 px-2 py-1' : 'flex flex-col gap-1'}>
      {place ? <span className="text-muted-foreground text-xs font-medium">{place}</span> : null}
      <p className="text-sm leading-relaxed wrap-anywhere">{children}</p>
    </div>
  );
}

const SegmentText = ({ segment, quotes = [] }: { segment: ConsultationTranscriptSegment; quotes?: readonly string[] }) =>
  segment.text === null ? <span className="text-muted-foreground">This line could not be read.</span> : <HighlightedText text={segment.text} quotes={quotes} />;

function SelectedClaimEvidence({ claim }: { claim: ReviewClaim }) {
  const quotes = claim.quotes.map((quote) => quote.text);
  if (claim.source === 'cited') {
    return (
      <>
        {claim.segments.map((segment) => (
          <SourceLine key={segment.id} speaker={segment.speaker} offsetMs={segment.offsetMs} cited>
            <SegmentText segment={segment} quotes={quotes} />
          </SourceLine>
        ))}
      </>
    );
  }
  if (claim.source === 'partial') {
    return (
      <>
        <p role="note" className="text-muted-foreground text-xs">
          This line has no citation of its own. These words from it were found in the transcript, which does not show the whole line was said.
        </p>
        {claim.quotes.map((quote, index) => (
          <SourceLine key={`${quote.text}-${index}`} speaker={quote.speaker} offsetMs={quote.offsetMs}>
            <HighlightedText text={quote.text} quotes={[quote.text]} />
          </SourceLine>
        ))}
      </>
    );
  }
  if (claim.source === 'other') {
    return (
      <p role="note" className="text-muted-foreground text-xs">
        This line cites {claim.otherSources.map(otherSourceLabel).join(', ')}, not the transcript.
      </p>
    );
  }
  // The load-bearing warning: absent provenance must never read as "no evidence needed".
  return (
    <p role="alert" className="text-destructive flex items-start gap-2 text-xs">
      <IconAlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      No transcript source resolved for this line — it could not be traced back to what was said.
    </p>
  );
}

function TranscriptPages({ consultationId }: { consultationId: string }) {
  const transcript = useConsultationReviewTranscript(consultationId, { enabled: true });
  const segments = (transcript.data?.pages ?? []).flatMap((page) => page.items);

  if (transcript.isPending) {
    return (
      <div className="flex flex-col gap-2" aria-hidden>
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
      </div>
    );
  }
  if (transcript.isError && segments.length === 0) return <ErrorState title={'Couldn’t load the transcript'} error={transcript.error} onRetry={() => void transcript.refetch()} />;
  return (
    <>
      {transcript.isFetchNextPageError ? <ErrorBanner error={transcript.error} onRetry={() => void transcript.fetchNextPage()} /> : null}
      {segments.length === 0 ? <p className="text-muted-foreground text-sm">No transcript was recorded for this consultation.</p> : null}
      {segments.map((segment) => (
        <SourceLine key={segment.id} speaker={segment.speaker} offsetMs={segment.offsetMs}>
          <SegmentText segment={segment} />
        </SourceLine>
      ))}
      {transcript.hasNextPage ? (
        <Button type="button" variant="outline" size="sm" className="self-start" disabled={transcript.isFetchingNextPage} onClick={() => void transcript.fetchNextPage()}>
          {transcript.isFetchingNextPage ? <Spinner /> : null}
          Load more
        </Button>
      ) : null}
    </>
  );
}

/**
 * Consultation review — click-to-source evidence.
 *
 * The clinically load-bearing behaviour is the NEGATIVE case: a line with no
 * resolved source must say so loudly. Silently showing the transcript would read
 * as "no evidence needed" rather than "evidence missing".
 */
export function ConsultationReviewScreen({ consultationId }: { consultationId: string }) {
  const reviewQuery = useConsultationReview(consultationId);
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);

  const review = reviewQuery.data;
  const claims = review?.claims ?? [];
  const selectedClaim = claims.find((claim) => claim.id === selectedClaimId) ?? null;
  const notFound = reviewQuery.error instanceof GatewayError && reviewQuery.error.isNotFound;

  const header = (
    <PageHeader
      title="Consultation review"
      meta="Check the note against its source transcript. Select a claim to see what it cites."
      actions={
        <Button asChild variant="outline" size="sm">
          {consultationId && !notFound ? (
            <Link href={`/consultations/${encodeURIComponent(consultationId)}`}>
              <IconArrowLeft aria-hidden />
              Back to consultation
            </Link>
          ) : (
            <Link href="/consultations">
              <IconArrowLeft aria-hidden />
              Back to consultations
            </Link>
          )}
        </Button>
      }
    />
  );

  if (!consultationId) {
    return (
      <ScreenTemplate header={header}>
        <EmptyState icon={IconFileSearch} title="No consultation selected" description="Open a consultation and choose Review evidence." />
      </ScreenTemplate>
    );
  }

  // The untraced count IS the clinical finding this screen exists to expose,
  // so it is pinned in the footer rather than left to be inferred by scrolling
  // the claim list. One `footer` for every branch keeps the frame stable.
  const untraced = claims.filter((claim) => claim.source === 'none').length;
  const partial = claims.filter((claim) => claim.source === 'partial').length;
  const footer = (
    <StatusFooter
      start={
        reviewQuery.isPending
          ? 'Loading the note and its sources…'
          : reviewQuery.error || !review
            ? 'Review unavailable — the note’s sources could not be read'
            : claims.length === 0
              ? 'No claims to check in this consultation'
              : untraced > 0
                ? `${untraced} of ${claims.length} claims could not be traced to the transcript`
                : partial > 0
                  ? `${partial} of ${claims.length} claims are only partly linked to the transcript`
                  : 'Every claim names its source'
      }
      end={review ? <span className="font-mono">{claims.length} claims</span> : null}
    />
  );

  if (reviewQuery.isPending) {
    return (
      <ScreenTemplate header={header} footer={footer}>
        <div className="@container">
          <div className="grid gap-4 @3xl:grid-cols-2" aria-hidden>
            {[0, 1].map((i) => (
              <Card key={i}>
                <CardHeader className="pb-2">
                  <Skeleton className="h-4 w-32" />
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-5/6" />
                  <Skeleton className="h-4 w-3/4" />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </ScreenTemplate>
    );
  }

  if (reviewQuery.error || !review) {
    return (
      <ScreenTemplate header={header} footer={footer}>
        <ErrorState error={reviewQuery.error} onRetry={notFound ? undefined : () => void reviewQuery.refetch()} />
      </ScreenTemplate>
    );
  }

  if (claims.length === 0) {
    return (
      <ScreenTemplate header={header} footer={footer}>
        {review.noteId === null ? (
          <EmptyState icon={IconFileSearch} title="No note yet" description="There is nothing to check until a note has been written for this consultation." />
        ) : (
          <EmptyState icon={IconFileSearch} title="No claims recorded" description="This note has no lines to check against the transcript." />
        )}
      </ScreenTemplate>
    );
  }

  return (
    <ScreenTemplate header={header} footer={footer}>
      <div className="@container">
        <div className="grid gap-4 @3xl:grid-cols-2">
          {/* Claims */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Claims ({claims.length})</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-1">
              {claims.map((claim) => {
                const isSelected = claim.id === selectedClaimId;
                const badge = claim.source === 'other' ? null : SOURCE_BADGE[claim.source];
                return (
                  <Button
                    key={claim.id}
                    variant={isSelected ? 'secondary' : 'ghost'}
                    aria-pressed={isSelected}
                    className="h-auto w-full justify-start whitespace-normal py-2 text-left"
                    onClick={() => setSelectedClaimId(isSelected ? null : claim.id)}
                  >
                    <span className="flex flex-col gap-1">
                      <span className="text-sm">{claim.text}</span>
                      <span className="flex flex-wrap items-center gap-1">
                        {/* Never colour alone — the label states the state. */}
                        {badge ? (
                          <Badge variant={badge.variant} className="text-xs">
                            {badge.label}
                          </Badge>
                        ) : null}
                        {claim.otherSources.map((source) => (
                          <Badge key={source} variant="outline" className="text-xs">
                            {otherSourceLabel(source)}
                          </Badge>
                        ))}
                        {claim.confidence !== null ? <span className="text-muted-foreground font-mono text-xs">confidence {claim.confidence.toFixed(2)}</span> : null}
                      </span>
                    </span>
                  </Button>
                );
              })}
            </CardContent>
          </Card>

          {/* The selected claim's evidence, or the transcript to read */}
          <Card data-testid="transcript-pane">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Transcript evidence</CardTitle>
              <p className="text-muted-foreground text-xs">
                {selectedClaim
                  ? selectedClaim.source === 'cited'
                    ? 'Highlighted lines are the transcript this claim cites.'
                    : 'What this claim can be traced to.'
                  : 'Select a claim to see the transcript it cites.'}
              </p>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">{selectedClaim ? <SelectedClaimEvidence claim={selectedClaim} /> : <TranscriptPages consultationId={consultationId} />}</CardContent>
          </Card>
        </div>
      </div>
    </ScreenTemplate>
  );
}
