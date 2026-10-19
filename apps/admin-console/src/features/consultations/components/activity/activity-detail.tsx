'use client';

import { useId, useState, type ReactNode } from 'react';
import { IconChevronRight } from '@tabler/icons-react';
import type { ActivityItemEntry, ActivityItemGuardrailNotice, RunSummary } from '@arcaai/types';
import { CodeEditor } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@arcaai/ui/components/shadcn/collapsible';
import { formatDateTime, formatNumber } from '@/shared/format';
import { authorLabel, changeSourceLabel, formatDuration, formatRecordingOffset, formatRunCost, formatTokenPair, kindLabel } from './activity-format';

/**
 * TASK-1078 — the detail column's readable blocks: labelled key / value lists for the item and the
 * AI run that produced it, and a collapsible read-only CodeEditor for any raw JSON.
 */
export type DetailRow = [label: string, value: ReactNode | null | undefined];

/** A key / value list that skips rows without a value. */
export function DetailList({ rows }: { rows: DetailRow[] }) {
  const shown = rows.filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (shown.length === 0) return null;
  return (
    <dl className="grid grid-cols-[minmax(6.5rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
      {shown.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const mono = (value: string | number | null | undefined) =>
  value === null || value === undefined || value === '' ? null : <span className="font-mono text-xs">{value}</span>;
const tnum = (text: string) => <span className="tabular-nums">{text}</span>;
const contextBar = (run: RunSummary, share: number) => (
  <span className="inline-flex flex-wrap items-center gap-1.5 tabular-nums">
    <span aria-hidden className="bg-muted inline-block h-1.5 w-16 overflow-hidden rounded-full">
      <span className="bg-primary block h-full" style={{ width: `${share}%` }} />
    </span>
    {`${formatNumber(run.contextUsed)} / ${formatNumber(run.contextWindow)} (${share}%)`}
  </span>
);
const withVersion = (slug: string, version: number | string | null | undefined) =>
  slug ? (
    <span className="font-mono text-xs">
      {slug}
      {version !== null && version !== undefined && version !== '' ? ` · v${version}` : ''}
    </span>
  ) : null;

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The author of a version: display name, with the actor id on hover. */
export function AuthorName({ record }: { record: { changedBy?: string | null; changedByName?: unknown } }) {
  const author = authorLabel(record);
  return <span title={author.id ?? undefined}>{author.name}</span>;
}

/** What the feed knows about the item itself. */
export function ItemOverview({ entry, title = 'Item' }: { entry: ActivityItemEntry; title?: string }) {
  const actorName = entry.actor
    ? authorLabel({ changedBy: entry.actor.userId, changedByName: (entry.actor as { displayName?: unknown }).displayName })
    : null;
  return (
    <DetailSection title={title}>
      <DetailList
        rows={[
          ['Type', kindLabel(entry.kind)],
          ['Item id', mono(entry.id)],
          ['Source', entry.source],
          [
            'Actor',
            entry.actor && actorName ? (
              <span title={entry.actor.userId}>
                {actorName.name}
                {entry.actor.credentialClass ? <span className="text-muted-foreground"> ({entry.actor.credentialClass})</span> : null}
              </span>
            ) : null,
          ],
          ['Encounter', entry.encounterSeq ?? null],
          ['Occurred', formatDateTime(entry.occurredAt)],
          [
            'Latest version',
            <>
              {`v${entry.latestVersion.number} · ${changeSourceLabel(entry.latestVersion.changeSource)} · `}
              <AuthorName record={entry.latestVersion} />
            </>,
          ],
          ['Versions', entry.versionCount],
          ['Edited', entry.edited ? (entry.lastEditedAt ? `Yes · ${formatDateTime(entry.lastEditedAt)}` : 'Yes') : 'No'],
          ['Guardrail', entry.guardrailStatus ? entry.guardrailStatus.toLowerCase() : null],
          [
            'Segment',
            entry.segment
              ? `#${entry.segment.seq} · ${formatRecordingOffset(entry.segment.t0Ms)}–${formatRecordingOffset(entry.segment.t1Ms)}${entry.segment.speaker ? ` · ${entry.segment.speaker}` : ''}`
              : null,
          ],
          [
            'Media',
            entry.media
              ? mono(`${entry.media.mediaId}${entry.media.durationMs !== undefined ? ` · ${formatDuration(entry.media.durationMs)}` : ''}`)
              : null,
          ],
          ['Feedback', entry.feedback ? `${entry.feedback.up} up / ${entry.feedback.down} down` : null],
        ]}
      />
    </DetailSection>
  );
}

/** TASK-1078 — the guardrail notices marking the item, with who acknowledged them and when. */
export function GuardrailNoticeList({ notices }: { notices: ActivityItemGuardrailNotice[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Guardrail notices ({notices.length})</h3>
      <ul className="flex flex-col gap-1.5">
        {notices.map((notice) => (
          <li key={notice.noticeId} className="rounded-md border px-3 py-2 text-sm">
            <DetailList
              rows={[
                ['Notice', mono(notice.type)],
                ['Status', `${notice.status.toLowerCase()}${notice.requiresAcknowledgement ? ' · needs acknowledgement' : ''}`],
                [
                  'Acknowledged',
                  notice.acknowledgedAt
                    ? `${formatDateTime(notice.acknowledgedAt)} · ${notice.acknowledgedBy ?? 'unknown'}`
                    : notice.requiresAcknowledgement
                      ? 'Not yet'
                      : null,
                ],
                [
                  'Resolved',
                  notice.resolvedAt
                    ? `${formatDateTime(notice.resolvedAt)}${notice.resolution ? ` · ${notice.resolution.replace(/_/g, ' ')}` : ''}`
                    : null,
                ],
                ['Notice id', mono(notice.noticeId)],
              ]}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The AI run that produced the item's latest version (the feed's run summary). */
export function RunOverview({ run }: { run: RunSummary }) {
  const share = run.contextWindow > 0 ? Math.min(100, Math.round((run.contextUsed / run.contextWindow) * 100)) : null;
  const id = useId();
  return (
    <section role="region" aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-sm font-semibold">
        AI run
      </h3>
      <DetailList
        rows={[
          ['Model', mono(run.model)],
          ['Provider', mono(run.provider)],
          ['Workflow', withVersion(run.workflowSlug, run.workflowVersion)],
          ['Agent', withVersion(run.agentSlug, run.agentVersion)],
          ['Node', run.nodeLabel ? `${run.nodeLabel} (${run.nodeId ?? ''})` : mono(run.nodeId)],
          ['Outcome', run.outcome ? `${run.outcome}${run.status ? ` · ${run.status}` : ''}` : null],
          ['Stop reason', run.stopReason ? mono(run.stopReason) : null],
          ['Duration', tnum(formatDuration(run.durationMs))],
          ['Tokens in/out', tnum(formatTokenPair(run.tokensIn, run.tokensOut))],
          ['Context', share !== null ? contextBar(run, share) : null],
          ['Cost', tnum(`${formatRunCost(run.costMicros)}${run.costBasis ? ` · ${run.costBasis}` : ''}`)],
          ['Started', run.startedAt ? formatDateTime(run.startedAt) : null],
          ['Ended', run.endedAt ? formatDateTime(run.endedAt) : null],
          ['Run id', mono(run.runId)],
        ]}
      />
    </section>
  );
}

/** Pretty-printed JSON of a value, or `null` when the string is not a JSON object / array. */
export function jsonText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trimStart();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return null;
    }
  }
  return value === undefined ? null : JSON.stringify(value, null, 2);
}

/** Raw JSON, collapsed by default; the read-only editor mounts only when opened. */
export function RawJson({ label, json }: { label: string; json: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-2">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="self-start">
          <IconChevronRight
            aria-hidden
            className={open ? 'rotate-90 transition-transform motion-reduce:transition-none' : 'transition-transform motion-reduce:transition-none'}
          />
          {label}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <CodeEditor aria-label={label} value={json} readOnly language="json" className="max-h-96 min-h-32" />
      </CollapsibleContent>
    </Collapsible>
  );
}
