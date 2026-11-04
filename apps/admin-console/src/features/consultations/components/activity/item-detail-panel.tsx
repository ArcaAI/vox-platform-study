'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { IconChevronRight, IconX } from '@tabler/icons-react';
import type { ActivityItemEntry, ItemVersionSummary } from '@arcaai/types';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@arcaai/ui/components/shadcn/collapsible';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { GatewayError } from '@/shared/api';
import { CopyButton } from '@/shared/copy-button';
import { formatDateTime } from '@/shared/format';
import { ErrorState } from '@/shared/state/error-state';
import { diffLines } from '@/shared/versioning/line-diff';
import { ITEM_DETAIL_TABS, useItemDiff, useItemRuns, useItemVersion, useItemVersions, type ItemDetailTab } from '../../api';
import { PlayFromButton } from './player/play-from-button';
import { AuthorName, GuardrailNoticeList, ItemOverview, RawJson, RunOverview, jsonText } from './activity-detail';
import { changeSourceLabel, isSynthesizedVersion, kindLabel } from './activity-format';
import { parseRecap } from './recap-model';
import { RecapPanel } from './recap-panel';
import { RunDetail, RunGuardrailChecks } from './run-detail';
import { StructuredList, parseStructured } from './structured-list';

const DETAIL_TAB_LABEL: Record<ItemDetailTab, string> = { content: 'Content', changes: 'Changes', run: 'AI run', guardrail: 'Guardrail' };

const NO_HISTORY_NOTE = 'No recorded history — showing current content.';

function contentOf(value: unknown): string {
  if (typeof value === 'string') return value;
  const content = (value as { content?: unknown } | null)?.content;
  return typeof content === 'string' ? content : '';
}

/** A version's content: the recap as its sections, a JSON object as key / value, else the text. */
function ContentView({
  label,
  content,
  onCitation,
}: {
  label: string;
  content: string | null | undefined;
  onCitation: (itemId: string, versionNumber: number) => void;
}) {
  const recap = parseRecap(content);
  const raw = content ? jsonText(content) : null;
  if (recap) {
    return (
      <>
        <RecapPanel sections={recap} onCitation={onCitation} />
        {raw ? <RawJson label="Raw JSON" json={raw} /> : null}
      </>
    );
  }
  const structured = content ? parseStructured(content) : null;
  return (
    <section role="region" aria-label={label} className="flex flex-col gap-2">
      {structured ? (
        <div className="bg-muted/40 rounded-md border p-2.5">
          <StructuredList data={structured} />
        </div>
      ) : (
        <div className="bg-muted/40 rounded-md border p-2.5 text-sm wrap-anywhere whitespace-pre-wrap">
          {content ?? (content === undefined ? 'Content not loaded.' : 'No text content')}
        </div>
      )}
      {raw ? <RawJson label="Raw JSON" json={raw} /> : null}
    </section>
  );
}

function NoHistoryNote() {
  return (
    <p role="note" className="text-muted-foreground text-sm">
      {NO_HISTORY_NOTE}
    </p>
  );
}

/**
 * The viewed version, fetched on its own (an audited decrypt). A gateway that has no version rows
 * for the item answers 404 for its current version (TASK-1079 D-3, before lane B's synthesis lands):
 * then the feed's own copy of the current content is shown, marked as having no recorded history.
 */
function VersionBody({
  consultationId,
  itemId,
  version,
  isCurrent,
  fallbackContent,
  onCitation,
}: {
  consultationId: string;
  itemId: string;
  version: number;
  isCurrent: boolean;
  fallbackContent: string | null | undefined;
  onCitation: (itemId: string, versionNumber: number) => void;
}) {
  const detail = useItemVersion(consultationId, itemId, version);
  if (detail.isPending) {
    return (
      <div role="status" aria-label="Loading version content" className="flex flex-col gap-2">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className={index === 5 ? 'h-4 w-2/3' : 'h-4 w-full'} />
        ))}
      </div>
    );
  }
  if (detail.isError) {
    const missing = detail.error instanceof GatewayError && detail.error.status === 404;
    if (missing && isCurrent && fallbackContent !== undefined) {
      return (
        <>
          <NoHistoryNote />
          <ContentView label={`Content of v${version}`} content={fallbackContent} onCitation={onCitation} />
        </>
      );
    }
    return <ErrorState title={'Couldn’t load this version'} error={detail.error} onRetry={() => void detail.refetch()} />;
  }
  return <ContentView label={`Content of v${version}`} content={detail.data.content} onCitation={onCitation} />;
}

function VersionDiff({ consultationId, itemId, version, against }: { consultationId: string; itemId: string; version: number; against: number }) {
  const diff = useItemDiff(consultationId, itemId, version, against);
  if (diff.isPending) return <Skeleton className="h-20 w-full" />;
  if (diff.isError) return <ErrorState title={'Couldn’t load the changes'} error={diff.error} onRetry={() => void diff.refetch()} />;
  const result = diffLines(contentOf(diff.data.from), contentOf(diff.data.to));
  if (result.identical) return <p className="text-muted-foreground text-sm">No text changes.</p>;
  return (
    <div
      role="region"
      aria-label={`Changes from v${against} to v${version}`}
      className="bg-muted/40 flex flex-col rounded-md border p-2 font-mono text-xs"
    >
      {result.lines.map((line, index) => {
        if (line.kind === 'added') {
          return (
            <ins key={index} className="bg-success/15 text-foreground block whitespace-pre-wrap no-underline">
              <span aria-hidden>+ </span>
              {line.text}
            </ins>
          );
        }
        if (line.kind === 'removed') {
          return (
            <del key={index} className="bg-destructive/15 text-foreground block whitespace-pre-wrap">
              <span aria-hidden>{'−'} </span>
              {line.text}
            </del>
          );
        }
        return (
          <span key={index} className="text-muted-foreground block whitespace-pre-wrap">
            <span aria-hidden> </span>
            {line.text}
          </span>
        );
      })}
    </div>
  );
}

/** "Edited by clinician · Dr A · 10:51" — words, the author's display name, the time. */
function VersionMeta({ version }: { version: ItemVersionSummary }) {
  return (
    <span className="text-muted-foreground text-xs">
      {changeSourceLabel(version.changeSource)} {'·'} <AuthorName record={version} /> {'·'} {formatDateTime(version.createdAt)}
    </span>
  );
}

/** TASK-1079 r9 — "v2" or "v2 — Append 2nd encounter transcript" when the gateway noted the change. */
function versionLabel(version: ItemVersionSummary | undefined, versionNumber: number): string {
  return version?.changeNote ? `v${versionNumber} — ${version.changeNote}` : `v${versionNumber}`;
}

/** The Changes tab: a "compare with" picker (default: the version before) and the line diff. */
function ChangesTab({
  consultationId,
  itemId,
  ordered,
  viewed,
  noHistory,
}: {
  consultationId: string;
  itemId: string;
  ordered: ItemVersionSummary[];
  viewed: number | null;
  noHistory: boolean;
}) {
  const pickerId = useId();
  const others = ordered.filter((candidate) => candidate.versionNumber !== viewed);
  const defaultAgainst =
    viewed === null
      ? null
      : ([...others].reverse().find((candidate) => candidate.versionNumber < viewed)?.versionNumber ?? others[0]?.versionNumber ?? null);
  const [picked, setPicked] = useState<{ viewed: number | null; against: number } | null>(null);
  // A pick belongs to the version it was made against; viewing another version resets it.
  const against = picked && picked.viewed === viewed ? picked.against : defaultAgainst;

  if (noHistory) return <NoHistoryNote />;
  if (viewed === null || against === null) return <p className="text-muted-foreground text-sm">Only one version {'—'} nothing to compare yet.</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor={pickerId} className="text-muted-foreground">
          Compare
        </label>
        <NativeSelect
          id={pickerId}
          className="h-8 w-auto"
          value={String(against)}
          onChange={(event) => setPicked({ viewed, against: Number(event.target.value) })}
        >
          {others.map((candidate) => (
            <NativeSelectOption key={candidate.versionNumber} value={String(candidate.versionNumber)}>
              {versionLabel(candidate, candidate.versionNumber)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <span aria-hidden>{'→'}</span>
        <span data-testid="changes-viewed-version" className="font-medium">
          {versionLabel(
            ordered.find((candidate) => candidate.versionNumber === viewed),
            viewed,
          )}
        </span>
      </div>
      <VersionDiff consultationId={consultationId} itemId={itemId} version={viewed} against={against} />
    </div>
  );
}

function RunTab({
  consultationId,
  itemId,
  entry,
  viewed,
}: {
  consultationId: string;
  itemId: string;
  entry?: ActivityItemEntry;
  viewed: number | null;
}) {
  const runs = useItemRuns(consultationId, itemId, viewed ?? undefined);
  const noRuns = runs.isSuccess && runs.data.length === 0;
  return (
    <div className="flex flex-col gap-4">
      {entry?.run ? <RunOverview run={entry.run} /> : null}
      {viewed !== null ? <RunDetail consultationId={consultationId} itemId={itemId} version={viewed} showGuardrail={false} /> : null}
      {!entry?.run && noRuns ? <p className="text-muted-foreground text-sm">No AI run produced this item.</p> : null}
    </div>
  );
}

function GuardrailTab({
  consultationId,
  itemId,
  entry,
  viewed,
}: {
  consultationId: string;
  itemId: string;
  entry?: ActivityItemEntry;
  viewed: number | null;
}) {
  const runs = useItemRuns(consultationId, itemId, viewed ?? undefined);
  const runIds = runs.data?.map((run) => run.runId) ?? [];
  const notices = entry?.guardrailNotices ?? [];
  const status = entry?.guardrailStatus;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        <span className="text-muted-foreground">Status: </span>
        {status ? status.charAt(0) + status.slice(1).toLowerCase() : 'Not screened'}
      </p>
      {notices.length > 0 ? (
        <GuardrailNoticeList notices={notices} />
      ) : (
        <p className="text-muted-foreground text-sm">No guardrail notices on this item.</p>
      )}
      <RunGuardrailChecks consultationId={consultationId} runIds={runIds} />
    </div>
  );
}

/**
 * TASK-1079 C1 — the item detail column (non-modal; a full-screen sheet below `md`): the item's
 * kind, current-version line and inner tabs — Content (the viewed version, its version list, item
 * details), Changes (compare picker + line diff), AI run, Guardrail. Reading a version is an audited
 * decrypt, so only the viewed version is fetched. Focus moves to the heading when an item opens;
 * Escape closes.
 */
export function ItemDetailPanel({
  consultationId,
  itemId,
  entry,
  version,
  onVersionChange,
  tab,
  onTabChange,
  onClose,
  onSelectItem,
  embedded = false,
}: {
  consultationId: string;
  itemId: string;
  entry?: ActivityItemEntry;
  version: number | null;
  onVersionChange: (version: number) => void;
  tab: ItemDetailTab;
  onTabChange: (tab: ItemDetailTab) => void;
  onClose: () => void;
  onSelectItem: (itemId: string, versionNumber?: number) => void;
  /** Inside the mobile sheet: the sheet owns the title, the close control and the scroll. */
  embedded?: boolean;
}) {
  const versions = useItemVersions(consultationId, itemId);
  const ordered = useMemo(() => [...(versions.data ?? [])].sort((a, b) => a.versionNumber - b.versionNumber), [versions.data]);
  const latest = ordered.length > 0 ? ordered[ordered.length - 1].versionNumber : (entry?.latestVersion.number ?? null);
  const viewed = version ?? latest;
  const viewedSummary = ordered.find((candidate) => candidate.versionNumber === viewed);
  const synthesizedOnly = ordered.length === 1 && isSynthesizedVersion(ordered[0] as ItemVersionSummary & { synthesized?: unknown });
  // No version rows at all (an older gateway) or only the gateway's synthesized current version.
  const noHistory = versions.isSuccess && (ordered.length === 0 || synthesizedOnly);
  const kind = entry ? kindLabel(entry.kind) : 'Item';
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The inner tab follows the URL (`?dt=`, shareable) but switches at once, before the URL round-trip;
  // a new item or a new `tab` from the URL wins over the local pick.
  const tabKey = `${itemId}:${tab}`;
  const [picked, setPicked] = useState<{ key: string; tab: ItemDetailTab } | null>(null);
  const shownTab = picked && picked.key === tabKey ? picked.tab : tab;

  useEffect(() => {
    if (!embedded) headingRef.current?.focus();
  }, [itemId, embedded]);

  const versionLine =
    viewed === null ? null : (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="font-medium">Viewing v{viewed}</span>
        {viewed === latest ? <Badge variant="outline">Current</Badge> : null}
        {viewedSummary ? (
          <VersionMeta version={viewedSummary} />
        ) : entry && viewed === entry.latestVersion.number ? (
          <span className="text-muted-foreground">
            {changeSourceLabel(entry.latestVersion.changeSource)} {'·'} <AuthorName record={entry.latestVersion} /> {'·'}{' '}
            {formatDateTime(entry.latestVersion.createdAt)}
          </span>
        ) : null}
      </div>
    );

  let content: React.ReactNode;
  if (viewed === null) {
    content = versions.isError ? (
      <ErrorState title={'Couldn’t load version history'} error={versions.error} onRetry={() => void versions.refetch()} />
    ) : (
      <Skeleton className="h-24 w-full" />
    );
  } else if (versions.isSuccess && ordered.length === 0) {
    // No version rows: render the feed's copy of the current content, never a "Not found".
    content = (
      <>
        <NoHistoryNote />
        <ContentView label={`Content of v${viewed}`} content={entry?.latestVersion.content} onCitation={onSelectItem} />
      </>
    );
  } else {
    content = (
      <>
        {synthesizedOnly ? <NoHistoryNote /> : null}
        {viewedSummary?.changeNote ? (
          <p data-testid="viewed-version-note" className="text-sm font-medium">
            {viewedSummary.changeNote}
          </p>
        ) : viewedSummary?.changeReason ? (
          <p className="text-sm">
            Reason: {'“'}
            {viewedSummary.changeReason}
            {'”'}
          </p>
        ) : null}
        <VersionBody
          consultationId={consultationId}
          itemId={itemId}
          version={viewed}
          isCurrent={viewed === latest}
          fallbackContent={entry && viewed === entry.latestVersion.number ? entry.latestVersion.content : undefined}
          onCitation={onSelectItem}
        />
      </>
    );
  }

  return (
    <section
      role="region"
      aria-labelledby={headingId}
      data-slot="item-detail"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
      className={embedded ? 'flex min-w-0 flex-col gap-3' : 'bg-card flex min-h-0 min-w-0 flex-col overflow-y-auto rounded-md border'}
    >
      <div className={embedded ? 'flex flex-col gap-1.5' : 'flex flex-col gap-1.5 border-b px-4 py-3'}>
        <div className={embedded ? 'sr-only' : 'flex items-center gap-1'}>
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-semibold focus-visible:outline-none">
            {`${kind} details`}
          </h2>
          {embedded ? null : (
            <>
              <span className="ml-auto" />
              <CopyButton value={itemId} label="Copy item id" />
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Close item details" onClick={onClose}>
                <IconX aria-hidden />
              </Button>
            </>
          )}
        </div>
        {versionLine}
        {entry?.recordingOffsetMs !== undefined ? (
          <div className="mt-2">
            <PlayFromButton offsetMs={entry.recordingOffsetMs} withWords />
          </div>
        ) : null}
      </div>

      <Tabs
        value={shownTab}
        onValueChange={(value) => {
          const next = (ITEM_DETAIL_TABS as readonly string[]).includes(value) ? (value as ItemDetailTab) : 'content';
          setPicked({ key: tabKey, tab: next });
          onTabChange(next);
        }}
      >
        <div className={embedded ? '' : 'px-4 pt-2'}>
          <TabsList variant="line" aria-label={`${kind} detail sections`} className="max-w-full overflow-x-auto">
            {ITEM_DETAIL_TABS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {DETAIL_TAB_LABEL[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className={embedded ? 'pt-3' : 'px-4 py-3'}>
          <TabsContent value="content" className="flex flex-col gap-4">
            {content}
            {!noHistory && ordered.length > 0 ? (
              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">
                  Versions <span className="text-muted-foreground font-normal">({ordered.length}, newest first)</span>
                </h3>
                <ol className="flex flex-col gap-1.5">
                  {[...ordered].reverse().map((candidate) => (
                    <li key={candidate.versionNumber}>
                      <button
                        type="button"
                        aria-pressed={candidate.versionNumber === viewed}
                        onClick={() => onVersionChange(candidate.versionNumber)}
                        className="hover:bg-accent aria-pressed:border-primary aria-pressed:bg-accent/50 focus-visible:ring-ring flex min-h-11 w-full flex-col items-start gap-0.5 rounded-md border px-3 py-2 text-left text-sm focus-visible:ring-2 focus-visible:outline-none"
                      >
                        <span className="font-semibold">
                          v{candidate.versionNumber}
                          {candidate.versionNumber === latest ? ' (current)' : ''}
                        </span>
                        {candidate.changeNote ? <span>{candidate.changeNote}</span> : null}
                        <VersionMeta version={candidate} />
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            ) : versions.isPending ? (
              <div className="flex flex-col gap-1.5">
                {Array.from({ length: 3 }, (_, index) => (
                  <Skeleton key={index} className="h-10 w-full" />
                ))}
              </div>
            ) : null}
            {entry ? <ItemDetails entry={entry} /> : null}
          </TabsContent>
          <TabsContent value="changes">
            <ChangesTab consultationId={consultationId} itemId={itemId} ordered={ordered} viewed={viewed} noHistory={noHistory} />
          </TabsContent>
          <TabsContent value="run">
            <RunTab consultationId={consultationId} itemId={itemId} entry={entry} viewed={viewed} />
          </TabsContent>
          <TabsContent value="guardrail">
            <GuardrailTab consultationId={consultationId} itemId={itemId} entry={entry} viewed={viewed} />
          </TabsContent>
        </div>
      </Tabs>
    </section>
  );
}

/** The item's full metadata, collapsed by default under the content. */
function ItemDetails({ entry }: { entry: ActivityItemEntry }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-2">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="self-start">
          <IconChevronRight
            aria-hidden
            className={open ? 'rotate-90 transition-transform motion-reduce:transition-none' : 'transition-transform motion-reduce:transition-none'}
          />
          Item details
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ItemOverview entry={entry} />
      </CollapsibleContent>
    </Collapsible>
  );
}
