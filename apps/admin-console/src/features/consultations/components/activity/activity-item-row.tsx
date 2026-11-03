import type { ActivityEntry, ActivityItemEntry, RunSummary } from '@arcaai/types';
import Link from 'next/link';
import { formatNumber } from '@/shared/format';
import { useFeatureGates } from '@/shared/feature-gates/use-feature-gates';
import { GuardrailItemBadge } from '@/shared/guardrail/guardrail-item-badge';
import { attachmentFailureReason, entryActor, feedbackReasonsText, formatDuration, formatRecordingOffset, formatRunCost, formatTokenPair, humanizeEventType } from './activity-format';
import { PlayFromButton } from './player/play-from-button';
import { previewText } from './preview-text';
import { parseRecap, recapPlainText } from './recap-model';
import { StructuredList, parseStructured } from './structured-list';

function RunField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-foreground">{children}</dd>
    </div>
  );
}

/** The AI activity that produced an item: which workflow/agent/model, how long, tokens, context, cost. */
export function RunMeta({ run }: { run: RunSummary }) {
  const contextShare = run.contextWindow > 0 ? Math.min(100, Math.round((run.contextUsed / run.contextWindow) * 100)) : 0;
  // The run page is a 404 unless the Workflow & Harness domain is on, so the trace link is gated.
  const { gates } = useFeatureGates();
  const traceLinkable = gates['console.workflowHarness.enabled'] === true && !!run.runId;
  return (
    <div role="group" aria-label="AI activity" className="mt-3 border-t border-dashed pt-2">
      <dl className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {run.workflowSlug ? (
          <RunField label="workflow">
            <span className="font-mono">{run.workflowSlug}</span>
          </RunField>
        ) : null}
        {run.agentSlug ? (
          <RunField label="agent">
            <span className="font-mono">{run.agentSlug}</span>
          </RunField>
        ) : null}
        <RunField label="model">
          <span className="font-mono">{run.model}</span>
        </RunField>
        <RunField label="took">
          <span className="font-medium tabular-nums">{formatDuration(run.durationMs)}</span>
        </RunField>
        <RunField label="tokens in/out">
          <span className="tabular-nums">{formatTokenPair(run.tokensIn, run.tokensOut)}</span>
        </RunField>
        {run.contextWindow > 0 ? (
          <RunField label="context">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="bg-muted inline-block h-1.5 w-16 overflow-hidden rounded-full">
                <span className="bg-primary block h-full" style={{ width: `${contextShare}%` }} />
              </span>
              <span className="tabular-nums">{`${formatNumber(run.contextUsed)} / ${formatNumber(run.contextWindow)}`}</span>
            </span>
          </RunField>
        ) : null}
        <RunField label="cost">
          <span className="tabular-nums" title={run.costBasis ?? undefined}>
            {formatRunCost(run.costMicros)}
          </span>
        </RunField>
        {traceLinkable ? (
          <RunField label="trace">
            <Link href={`/workflow-runs/${encodeURIComponent(run.runId)}`} className="underline underline-offset-4">
              View run trace
            </Link>
          </RunField>
        ) : null}
      </dl>
    </div>
  );
}

/** The raw text the row previews: recap sections as plain text, structured data as is. */
function itemText(entry: ActivityItemEntry): string | null {
  const content = entry.latestVersion.content;
  if (!content) return null;
  const recap = entry.kind === 'ENCOUNTER_RECAP' ? parseRecap(content) : null;
  if (recap) return recapPlainText(recap);
  return content;
}

/**
 * TASK-1079 (D-5) — the feed omits `content` once the page hit its decrypt cap; that is "not loaded",
 * not "empty".
 */
function contentNotLoaded(entry: ActivityItemEntry): boolean {
  return !('content' in entry.latestVersion);
}

/** TASK-1050: an item's guardrail warn / block counts (from its notices and evaluations). */
export interface ItemGuardrailCounts {
  warn: number;
  block: number;
}

/**
 * The item's `guardrailStatus` marker (README §9.7.4; on the feed since W2e round 4), or `undefined`
 * when the feed predates it. The marker is per VERSION and outranks the derived counts: `clean` means
 * the current version is unmarked (e.g. edited and re-screened), so no badge at all.
 */
function guardrailStatusOf(entry: ActivityItemEntry): string | undefined {
  const status: unknown = (entry as { guardrailStatus?: unknown }).guardrailStatus;
  return typeof status === 'string' && status !== '' ? status.toLowerCase() : undefined;
}

function ItemContent({ entry, guardrail }: { entry: ActivityItemEntry; guardrail?: ItemGuardrailCounts }) {
  const raw = itemText(entry);
  const structured = entry.kind === 'STRUCTURED' && raw ? parseStructured(raw) : null;
  // Headings, rules, list markers, citation labels and blank lines never take a preview line.
  const text = structured ? null : previewText(entry.kind, raw);
  const guardrailStatus = guardrailStatusOf(entry);
  // The gateway's marker wins when present; the derived counts are detail (or the fallback without it).
  const showGuardrail = guardrailStatus !== undefined ? guardrailStatus !== 'clean' : !!guardrail && (guardrail.warn > 0 || guardrail.block > 0);
  return (
    <>
      {showGuardrail ? (
        <div className="mb-1.5">
          <GuardrailItemBadge status={guardrailStatus} warn={guardrail?.warn ?? 0} block={guardrail?.block ?? 0} />
        </div>
      ) : null}
      {/* TASK-1078 — rows are a two-line preview; the detail column shows everything. */}
      {structured ? (
        <div data-slot="activity-preview" className="max-h-11 overflow-hidden">
          <StructuredList data={structured} />
        </div>
      ) : text ? (
        <p data-slot="activity-preview" className="line-clamp-2 text-sm wrap-anywhere whitespace-pre-line">
          {text}
        </p>
      ) : (
        <p className="text-muted-foreground text-sm">
          {entry.media?.durationMs !== undefined
            ? `Media · ${formatDuration(entry.media.durationMs)}`
            : contentNotLoaded(entry)
              ? 'Preview not loaded — open to read'
              : 'No text content'}
        </p>
      )}
      {entry.segment ? (
        <p className="text-muted-foreground mt-1 text-xs tabular-nums">
          #{entry.segment.seq} {'·'} {formatRecordingOffset(entry.segment.t0Ms)}
          {entry.segment.speaker ? ` · ${entry.segment.speaker}` : ''}
        </p>
      ) : null}
      {entry.feedback ? (
        <p className="text-muted-foreground mt-1 text-xs">
          Feedback: {entry.feedback.up} up, {entry.feedback.down} down
        </p>
      ) : null}
      {entry.run ? <RunMeta run={entry.run} /> : null}
    </>
  );
}

function EntryContent({ entry, guardrail }: { entry: ActivityEntry; guardrail?: ItemGuardrailCounts }) {
  switch (entry.entryType) {
    case 'item':
      return <ItemContent entry={entry} guardrail={guardrail} />;
    case 'segment_run':
      return (
        <div>
          <p data-slot="activity-preview" className="line-clamp-2 text-sm wrap-anywhere">
            {entry.preview}
          </p>
          <p className="text-muted-foreground mt-1 text-xs tabular-nums">
            {entry.count} segments {'·'} #{entry.firstSeq}
            {'–'}#{entry.lastSeq} {'·'} {formatRecordingOffset(entry.t0Ms)}
            {'–'}
            {formatRecordingOffset(entry.t1Ms)}
            {entry.speakers.length > 0 ? ` · ${entry.speakers.join(', ')}` : ''}
          </p>
        </div>
      );
    case 'feedback':
      return (
        <div className="flex flex-col gap-1 text-sm">
          <p>
            Rating: {entry.rating ?? 'none'}
            {entry.target ? ` · on ${entry.target.kind.toLowerCase()}` : ''}
          </p>
          {entry.reasonCodes.length > 0 ? <p className="text-muted-foreground text-xs">{feedbackReasonsText(entry.reasonCodes)}</p> : null}
          {entry.comment ? <p className="line-clamp-2 wrap-anywhere whitespace-pre-line">{entry.comment}</p> : null}
        </div>
      );
    case 'lifecycle':
      return entry.processingReason || entry.closedReason ? (
        <p className="text-muted-foreground text-sm">{humanizeEventType((entry.processingReason ?? entry.closedReason ?? '').toLowerCase())}</p>
      ) : null;
    case 'attachment_failure':
      return <p className="text-sm">{attachmentFailureReason(entry.failureCode, entry.status)}</p>;
  }
}

/** Body of one timeline row, by entry type: what happened, who did it, and where it plays. */
export function ItemBody({ entry, guardrail }: { entry: ActivityEntry; guardrail?: ItemGuardrailCounts }) {
  return (
    <>
      <EntryContent entry={entry} guardrail={guardrail} />
      <div className="text-muted-foreground mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
        <span data-slot="activity-actor">{entryActor(entry)}</span>
        {entry.recordingOffsetMs !== undefined ? <PlayFromButton offsetMs={entry.recordingOffsetMs} /> : null}
      </div>
    </>
  );
}
