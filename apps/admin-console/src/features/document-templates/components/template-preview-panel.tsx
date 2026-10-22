'use client';

/**
 * TASK-1082 — the "Preview" tab: what a document of this template looks like, before anything is
 * published. A published version is previewed by the gateway (a dry run — nothing is written, no model
 * is called); the unpublished draft is previewed here in the browser from the shape alone. When the
 * editor is dirty the two sit side by side so the effect of an edit is visible before Publish.
 */

import { useMemo, useState } from 'react';
import { IconEye } from '@tabler/icons-react';
import { CodeEditor } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useDocumentTemplatePreview } from '../api/hooks';
import type { DocumentTemplate, DocumentTemplatePreviewSection, DocumentTemplateShape, DocumentTemplateVersion } from '../api/types';
import { buildDraftPreview } from '../lib/draft-preview';

function PreviewSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function Outline({ id, sections }: { id: string; sections: DocumentTemplatePreviewSection[] }) {
  if (sections.length === 0) return <p className="text-muted-foreground text-sm">This shape has no sections yet.</p>;
  return (
    <ol aria-labelledby={id} className="flex flex-col gap-3">
      {sections.map((section) => (
        <li key={section.key} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">{section.title}</span>
            <span className="text-muted-foreground font-mono text-xs">{section.key}</span>
            {section.required ? <Badge variant="secondary">Required</Badge> : <Badge variant="outline">Optional</Badge>}
          </div>
          <ul className="text-muted-foreground flex flex-col gap-0.5 pl-3 text-xs">
            {section.fields.map((field) => (
              <li key={field.path} className="flex flex-wrap gap-x-2">
                <span className="font-mono">{field.path}</span>
                <span>{field.type}</span>
                {field.required ? <span>required</span> : null}
                {field.description ? <span>— {field.description}</span> : null}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function PreviewColumn({
  heading,
  hideHeading = false,
  sections,
  example,
  compiledSchema,
  schemaNote,
}: {
  heading: string;
  /** Visually hidden (kept as the region's accessible name) when a picker above already names the version. */
  hideHeading?: boolean;
  sections: DocumentTemplatePreviewSection[];
  example: Record<string, unknown>;
  compiledSchema?: Record<string, unknown>;
  schemaNote?: string;
}) {
  const headingId = `preview-${heading.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
      <h3 id={headingId} className={hideHeading ? 'sr-only' : 'text-sm font-semibold'}>
        {heading}
      </h3>
      <Outline id={headingId} sections={sections} />
      <div className="flex flex-col gap-1">
        <h4 className="text-sm font-medium">Example document</h4>
        <CodeEditor aria-label={`${heading} example document`} value={jsonText(example)} language="json" readOnly className="max-h-72 min-h-32" />
      </div>
      <div className="flex flex-col gap-1">
        <h4 className="text-sm font-medium">Compiled schema</h4>
        {compiledSchema ? (
          <CodeEditor aria-label={`${heading} compiled schema`} value={jsonText(compiledSchema)} language="json" readOnly className="max-h-72 min-h-32" />
        ) : (
          <p className="text-muted-foreground text-xs">{schemaNote}</p>
        )}
      </div>
    </section>
  );
}

export function TemplatePreviewPanel({
  template,
  versions,
  draft,
  dirty,
}: {
  template: DocumentTemplate;
  versions: DocumentTemplateVersion[];
  draft: DocumentTemplateShape;
  dirty: boolean;
}) {
  const ordered = useMemo(() => [...versions].sort((a, b) => b.versionNumber - a.versionNumber), [versions]);
  const fallback = template.pinnedVersionNumber ?? ordered[0]?.versionNumber ?? null;
  const [pick, setPick] = useState<number | null>(null);
  const versionNumber = pick ?? fallback;

  const query = useDocumentTemplatePreview(template.id, versionNumber);
  const draftPreview = useMemo(() => (dirty ? buildDraftPreview(draft) : null), [dirty, draft]);

  if (versionNumber === null && !dirty) {
    return <EmptyState icon={IconEye} title="Nothing to preview yet" description="Publish a version of this template — or edit its shape — and a preview appears here." />;
  }

  const pinnedLabel = versionNumber !== null ? `Version ${versionNumber}${versionNumber === template.pinnedVersionNumber ? ' (pinned)' : ''}` : 'No published version';

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground text-xs">
        A dry run: the example is generated from the schema with placeholder values — nothing is saved and no model is called.
      </p>
      {ordered.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="template-preview-version" className="text-sm font-medium">
            Version
          </label>
          <NativeSelect
            id="template-preview-version"
            value={String(versionNumber ?? '')}
            onChange={(event) => setPick(Number(event.target.value))}
            className="h-8 w-48 text-xs"
          >
            {ordered.map((row) => (
              <NativeSelectOption key={row.id} value={String(row.versionNumber)}>
                v{row.versionNumber}
                {row.versionNumber === template.pinnedVersionNumber ? ' (pinned)' : ''}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      ) : null}
      <div className={dirty ? 'grid grid-cols-1 gap-6 lg:grid-cols-2' : 'flex flex-col gap-4'}>
        {versionNumber !== null ? (
          query.isPending ? (
            <PreviewSkeleton />
          ) : query.error || !query.data ? (
            <ErrorState title="Couldn’t load the preview" error={query.error} onRetry={() => void query.refetch()} />
          ) : (
            <PreviewColumn heading={pinnedLabel} hideHeading={!dirty && ordered.length > 0} sections={query.data.sections} example={query.data.example} compiledSchema={query.data.compiledSchema} />
          )
        ) : null}
        {draftPreview ? (
          <PreviewColumn
            heading="Unpublished draft"
            sections={draftPreview.sections}
            example={draftPreview.example}
            schemaNote="The compiled schema is produced when you publish."
          />
        ) : null}
      </div>
    </div>
  );
}
