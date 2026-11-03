'use client';

import { stripCitationLabels, type ActivityItemEntry } from '@arcaai/types';
import { IconFileText, IconListDetails } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { entryActor, kindLabel } from '../activity-format';
import { noteBodyText } from '../preview-text';
import { StructuredList, parseStructured } from '../structured-list';
import { SectionCard, SectionSkeleton, useItemText } from './context-shared';

/** One item as readable text under its heading, labels stripped. */
function ItemTextCard({ consultationId, entry, title }: { consultationId: string; entry: ActivityItemEntry; title: string }) {
  const content = useItemText(consultationId, entry);
  if (content.isLoading) return <SectionSkeleton label={`Loading the ${title.toLowerCase()}`} />;
  if (content.error) return <ErrorState title={`Couldn’t load the ${title.toLowerCase()}`} error={content.error} onRetry={() => void content.refetch()} />;
  const structured = entry.kind === 'STRUCTURED' && content.text ? parseStructured(content.text) : null;
  return (
    <SectionCard title={title} badge={<Badge variant="secondary">v{entry.latestVersion.number}</Badge>}>
      <p className="text-muted-foreground text-xs">
        {entryActor(entry)} {'·'} {formatDateTime(entry.occurredAt)}
      </p>
      {structured ? (
        <StructuredList data={structured} />
      ) : (
        <p className="text-sm wrap-anywhere whitespace-pre-wrap">{content.text ? stripCitationLabels(noteBodyText(content.text)) : 'No text content'}</p>
      )}
    </SectionCard>
  );
}

/** AC-17 — pre-summaries, case notes or structured fields: the same layout, a card per item. */
export function ItemsSection({
  consultationId,
  entries,
  emptyTitle,
  emptyDescription,
  structured = false,
}: {
  consultationId: string;
  entries: readonly ActivityItemEntry[];
  emptyTitle: string;
  emptyDescription: string;
  structured?: boolean;
}) {
  if (entries.length === 0) return <EmptyState icon={structured ? IconListDetails : IconFileText} title={emptyTitle} description={emptyDescription} />;
  return (
    <div className="flex flex-col gap-3">
      {entries.map((entry) => (
        <ItemTextCard key={entry.id} consultationId={consultationId} entry={entry} title={structured ? 'Structured fields' : kindLabel(entry.kind)} />
      ))}
    </div>
  );
}
