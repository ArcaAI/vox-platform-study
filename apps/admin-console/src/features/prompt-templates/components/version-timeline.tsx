'use client';

/**
 * Shared version-history pieces for the drawer's Versions tab and the Governance tab (TASK-1080
 * F09 F17 F18 F19). Both used to carry near-identical private copies of the timeline, the diff
 * columns and the pickers; they now compose these.
 *
 * - The diff is UNIFIED with a +/− gutter on every changed line (colour alone would fail WCAG 1.4.1)
 *   and renders `diff.fields[]` so a variables-only change is visible, not folded into the content.
 * - `changedBy` is resolved to a username and `changeReason` is shown.
 * - The pickers default to "what clinical flows serve" → "what is being edited", the comparison an
 *   admin about to approve actually needs.
 */

import { useState, type ReactNode } from 'react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { formatDateTime } from '@/shared/format';
import { ErrorState } from '@/shared/state/error-state';
import { useUserLabels, useVersionDiff } from '../api/hooks';
import type { PromptDiffChange, PromptFieldDiff, PromptTemplate, PromptVersion, PromptVersionDiff } from '../api/types';

const FIELD_LABEL: Record<string, string> = { content: 'Prompt content', variables: 'Variables' };

interface GutterLine {
  kind: 'added' | 'removed' | 'context';
  text: string;
}

/** Split line-diff segments into one entry per line, remembering which side owns it. */
export function toGutterLines(changes: PromptDiffChange[]): GutterLine[] {
  const lines: GutterLine[] = [];
  for (const segment of changes) {
    const kind = segment.added ? 'added' : segment.removed ? 'removed' : 'context';
    const parts = segment.value.split('\n');
    if (parts[parts.length - 1] === '') parts.pop();
    for (const text of parts) lines.push({ kind, text });
  }
  return lines;
}

const GUTTER: Record<GutterLine['kind'], { mark: string; spoken: string; className: string }> = {
  added: { mark: '+', spoken: 'Added: ', className: 'bg-success/15' },
  removed: { mark: '−', spoken: 'Removed: ', className: 'bg-destructive/15' },
  context: { mark: ' ', spoken: '', className: '' },
};

function GutterDiff({ changes, label }: { changes: PromptDiffChange[]; label: string }) {
  const lines = toGutterLines(changes);
  return (
    <div role="group" aria-label={label} className="bg-muted/40 max-h-56 overflow-y-auto rounded-md border py-1 font-mono text-xs">
      {lines.map((line, index) => (
        <div key={index} className={`flex gap-2 px-2 ${GUTTER[line.kind].className}`}>
          <span aria-hidden className="text-muted-foreground w-3 shrink-0 select-none">
            {GUTTER[line.kind].mark}
          </span>
          <span className="min-w-0 break-words whitespace-pre-wrap">
            {GUTTER[line.kind].spoken ? <span className="sr-only">{GUTTER[line.kind].spoken}</span> : null}
            {line.text || ' '}
          </span>
        </div>
      ))}
    </div>
  );
}

function StatBadges({ stats }: { stats: { additions: number; deletions: number } }) {
  return (
    <span className="flex items-center gap-1">
      <Badge variant="outline" className="text-success tabular-nums">
        +{stats.additions}
      </Badge>
      <Badge variant="outline" className="text-destructive tabular-nums">
        {'−'}
        {stats.deletions}
      </Badge>
    </span>
  );
}

/** The diff body: one gutter block per changed field (content / variables), else the combined diff. */
export function PromptDiffView({ diff }: { diff: PromptVersionDiff }) {
  const changedFields: PromptFieldDiff[] = (diff.fields ?? []).filter((field) => field.changed);
  if ((diff.fields ?? []).length > 0 && changedFields.length === 0) {
    return <p className="text-muted-foreground text-xs">These two versions are identical.</p>;
  }
  if (changedFields.length === 0) {
    return <GutterDiff changes={diff.changes} label={`Changes from v${diff.fromVersion} to v${diff.toVersion}`} />;
  }
  return (
    <div className="flex flex-col gap-3">
      {changedFields.map((field) => (
        <div key={field.field} className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-medium">{FIELD_LABEL[field.field] ?? field.field}</h4>
            <StatBadges stats={field.stats} />
          </div>
          <GutterDiff changes={field.changes} label={`${FIELD_LABEL[field.field] ?? field.field}: v${diff.fromVersion} to v${diff.toVersion}`} />
        </div>
      ))}
    </div>
  );
}

/**
 * Pickers + the diff itself. Defaults to the version clinical flows serve (the approval pin) versus
 * the version being edited; with no pin it falls back to previous → latest.
 */
export function VersionDiffSection({ template, versions }: { template: PromptTemplate; versions: PromptVersion[] }) {
  const [fromPick, setFromPick] = useState('');
  const [toPick, setToPick] = useState('');
  const numbers = versions.map((version) => version.versionNumber);
  const pinned = template.approvedVersionNumber ?? null;
  const defaultTo = numbers.includes(template.currentVersionNumber) ? template.currentVersionNumber : (numbers[0] ?? null);
  const defaultFrom =
    pinned !== null && numbers.includes(pinned) && pinned !== defaultTo ? pinned : (numbers.find((number) => number !== defaultTo) ?? null);
  const to = toPick ? Number(toPick) : defaultTo;
  const from = fromPick ? Number(fromPick) : defaultFrom;
  const diffQuery = useVersionDiff(template.id, from, to);
  const diff = diffQuery.data;

  const options = versions.map((version) => (
    <NativeSelectOption key={version.id} value={String(version.versionNumber)}>
      v{version.versionNumber}
      {version.versionNumber === pinned ? ' (serving)' : ''}
    </NativeSelectOption>
  ));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label="Diff from version"
          value={from === null ? '' : String(from)}
          onChange={(event) => setFromPick(event.target.value)}
          className="h-8 w-36 text-xs"
        >
          {options}
        </NativeSelect>
        <span aria-hidden className="text-muted-foreground text-xs">
          {'→'}
        </span>
        <NativeSelect
          aria-label="Diff to version"
          value={to === null ? '' : String(to)}
          onChange={(event) => setToPick(event.target.value)}
          className="h-8 w-36 text-xs"
        >
          {options}
        </NativeSelect>
        {diff ? (
          <span className="ml-auto">
            <StatBadges stats={diff.stats} />
          </span>
        ) : null}
      </div>
      {from === to ? (
        <p className="text-muted-foreground text-xs">Pick two different versions to compare.</p>
      ) : diffQuery.isPending ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-32 w-full" />
        </div>
      ) : diffQuery.error ? (
        <ErrorState error={diffQuery.error} onRetry={() => void diffQuery.refetch()} />
      ) : diff ? (
        <PromptDiffView diff={diff} />
      ) : null}
    </div>
  );
}

function VersionBadges({ version, template }: { version: PromptVersion; template: PromptTemplate }) {
  const serving = version.versionNumber === template.approvedVersionNumber;
  const draft = version.versionNumber === template.currentVersionNumber;
  return (
    <span className="flex w-32 shrink-0 gap-1">
      {serving ? (
        <Badge variant="default" className="text-xs">
          serving
        </Badge>
      ) : null}
      {draft ? (
        <Badge variant="secondary" className="text-xs">
          draft
        </Badge>
      ) : null}
      {!serving && !draft ? (
        <span aria-hidden className="text-muted-foreground">
          {'—'}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Newest-first timeline. `renderAction` adds a per-row control (the drawer's Activate button), so the
 * action is bound to the row it acts on rather than to whichever version the diff picker last held.
 */
export function VersionTimeline({
  template,
  versions,
  renderAction,
}: {
  template: PromptTemplate;
  versions: PromptVersion[];
  renderAction?: (version: PromptVersion) => ReactNode;
}) {
  const labels = useUserLabels(versions.map((version) => version.changedBy));
  return (
    <ol aria-label={`Versions of ${template.name}`} className="flex flex-col gap-1">
      {versions.map((version) => {
        const who = version.changedBy
          ? (labels.get(version.changedBy) ?? (version.changedBy.length > 24 ? version.changedBy.slice(0, 8) : version.changedBy))
          : '—';
        return (
          <li key={version.id} className="flex flex-col gap-0.5 py-1 text-sm">
            <div className="flex min-h-8 items-center gap-3">
              <span className="w-8 shrink-0 font-mono text-xs">v{version.versionNumber}</span>
              <VersionBadges version={version} template={template} />
              <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{formatDateTime(version.createdAt, 'date')}</span>
              <span className="text-muted-foreground min-w-0 flex-1 truncate text-right text-xs" title={version.changedBy ?? undefined}>
                {who}
              </span>
              {renderAction ? <span className="shrink-0">{renderAction(version)}</span> : null}
            </div>
            {version.changeReason ? <p className="text-muted-foreground pl-11 text-xs break-words">{version.changeReason}</p> : null}
          </li>
        );
      })}
    </ol>
  );
}
