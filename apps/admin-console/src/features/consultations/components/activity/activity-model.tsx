import type { ReactNode } from 'react';
import type { ActivityEntry, ActivityItemEntry, ConsultationActivityPage, EncounterBlock } from '@arcaai/types';
import type { TimelineBadge, TimelineItemModel, TimelineRow } from '@arcaai/ui';
import { ItemBody } from './activity-item-row';
import { attachmentKindLabel, formatClockTime, formatGap, kindLabel, lifecycleTitle } from './activity-format';

export const segmentRunRowId = (runId: string) => `run:${runId}`;

function entryId(entry: ActivityEntry, index: number): string {
  switch (entry.entryType) {
    case 'item':
      return entry.id;
    case 'segment_run':
      return segmentRunRowId(entry.runId);
    case 'feedback':
      return `feedback:${entry.id ?? index}`;
    case 'lifecycle':
      return `lifecycle:${entry.at}:${entry.type}:${index}`;
    case 'attachment_failure':
      return `attachment-failure:${entry.attachmentId}`;
  }
}

function entryTime(entry: ActivityEntry): string {
  switch (entry.entryType) {
    case 'lifecycle':
      return entry.at;
    case 'feedback':
      return entry.occurredAt ?? '';
    default:
      return entry.occurredAt;
  }
}

export function entryTitle(entry: ActivityEntry): string {
  switch (entry.entryType) {
    case 'item':
      return kindLabel(entry.kind);
    case 'segment_run':
      return 'Transcript segments';
    case 'feedback':
      return 'Feedback';
    case 'lifecycle':
      return lifecycleTitle(entry);
    case 'attachment_failure':
      return `Attachment failed: ${attachmentKindLabel(entry.kind)}`;
  }
}

function entryBadges(entry: ActivityEntry): TimelineBadge[] {
  if (entry.entryType === 'item') {
    const badges: TimelineBadge[] = [{ label: entry.edited ? `v${entry.latestVersion.number} · edited` : `v${entry.latestVersion.number}`, variant: entry.edited ? 'outline' : 'secondary' }];
    if (entry.source === 'ai') badges.push({ label: 'AI', variant: 'secondary' });
    return badges;
  }
  if (entry.entryType === 'segment_run') return entry.edited ? [{ label: 'edited', variant: 'outline' }] : [];
  return [];
}

/** Encounter bands carry the visit type exactly as the API reports it, then when it ran. */
function encounterBand(block: EncounterBlock): TimelineRow {
  const end = block.endedAt ? `–${formatClockTime(block.endedAt)} · ${formatGap(Date.parse(block.endedAt) - Date.parse(block.startedAt))}` : ' · in progress';
  return { kind: 'band', id: `encounter:${block.seq}`, label: `Encounter ${block.seq} · ${block.visitType} · ${formatClockTime(block.startedAt)}${end}`, tone: 'section' };
}

/** Which encounter an entry belongs to; a feedback entry names none, and sits where it happened. */
function encounterSeqOf(entry: ActivityEntry): number | null {
  return entry.entryType === 'feedback' ? null : (entry.encounterSeq ?? null);
}

function gapBand(block: EncounterBlock): TimelineRow | null {
  if (!block.gapAfter) return null;
  return { kind: 'band', id: `gap:${block.seq}`, label: `Away ${formatGap(block.gapAfter.durationMs)}`, tone: 'gap' };
}

export interface ActivityRows {
  rows: TimelineRow[];
  /** Every selectable row id -> its source entry. */
  entries: Map<string, ActivityEntry>;
}

/**
 * The feed arrives oldest-first. What happened before the first encounter sits under its own band,
 * each encounter opens with a section band, and the gap between two encounters is a quiet band
 * placed before the next encounter's heading.
 */
export function buildActivityRows(page: Pick<ConsultationActivityPage, 'items' | 'encounters'>, renderBody: (entry: ActivityEntry) => ReactNode = (entry) => <ItemBody entry={entry} />): ActivityRows {
  const bySeq = new Map(page.encounters.map((block) => [block.seq, block]));
  const rows: TimelineRow[] = [];
  const entries = new Map<string, ActivityEntry>();
  let currentSeq: number | null = null;

  page.items.forEach((entry, index) => {
    const seq = encounterSeqOf(entry);
    if (seq === null && rows.length === 0) rows.push({ kind: 'band', id: 'before-recording', label: 'Before recording', tone: 'section' });
    if (seq !== null && seq !== currentSeq) {
      const previous = currentSeq !== null ? bySeq.get(currentSeq) : undefined;
      const gap = previous ? gapBand(previous) : null;
      if (gap) rows.push(gap);
      const block = bySeq.get(seq);
      if (block) rows.push(encounterBand(block));
      currentSeq = seq;
    }
    const id = entryId(entry, index);
    entries.set(id, entry);
    const model: TimelineItemModel = {
      id,
      timestamp: entryTime(entry),
      title: entryTitle(entry),
      variant: 'custom',
      content: { type: 'custom', render: () => renderBody(entry) },
      badges: entryBadges(entry),
      defaultExpanded: true,
    };
    rows.push(model);
  });
  return { rows, entries };
}

export function isItemEntry(entry: ActivityEntry | undefined): entry is ActivityItemEntry {
  return entry?.entryType === 'item';
}
