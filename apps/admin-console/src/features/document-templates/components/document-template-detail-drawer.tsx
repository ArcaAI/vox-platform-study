'use client';

/**
 * `DocumentTemplate` detail drawer — the console-wide `DetailDrawer` hosting
 * one template. Tabs: Settings (metadata OCC PATCH) → Shape (section editor +
 * publish) → Preview (dry run, TASK-1082) → Versions (history + pin).
 *
 * The Shape draft is lifted HERE rather than owned by `ShapeEditor` so that
 * switching tabs never discards in-progress editing, and so the re-seed rule
 * below has one place to live.
 */

import { useEffect, useState } from 'react';
import { IconStar, IconTrash } from '@tabler/icons-react';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { GatewayError } from '@/shared/api';
import { CopyButton } from '@/shared/copy-button';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { ErrorState } from '@/shared/state/error-state';
import { useDocumentTemplate, useDocumentTemplateUsage, useDocumentTemplateVersions } from '../api/hooks';
import { emptyShape, type DocumentTemplate, type DocumentTemplateShape, type DocumentTemplateVersion } from '../api/types';
import { CreateTemplateForm } from './create-template-form';
import { DocumentTemplateUsage } from './document-template-usage';
import { ShapeEditor } from './shape-editor';
import { TemplatePreviewPanel } from './template-preview-panel';
import { TemplateSettingsForm } from './template-settings-form';
import { TemplateVersionsPanel } from './template-versions-panel';

type DocumentTemplateTab = 'settings' | 'shape' | 'preview' | 'versions' | 'used-by';
const DOCUMENT_TEMPLATE_TABS = ['settings', 'shape', 'preview', 'versions', 'used-by'] as const;

function useDocumentTemplateTab() {
  return useQueryState('dttab', parseAsStringLiteral(DOCUMENT_TEMPLATE_TABS).withDefault('shape'));
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function latestVersionOf(versions: DocumentTemplateVersion[]): DocumentTemplateVersion | null {
  return [...versions].sort((x, y) => y.versionNumber - x.versionNumber)[0] ?? null;
}

interface Baseline {
  shape: DocumentTemplateShape;
  /** The version the draft was seeded from; null = a blank draft. */
  versionNumber: number | null;
}

export function DocumentTemplateDetailDrawer({
  templateId,
  creating,
  onOpenChange,
  onCreated,
  onRequestDelete,
}: {
  templateId: string | null;
  creating: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (template: DocumentTemplate) => void;
  onRequestDelete: (template: DocumentTemplate) => void;
}) {
  const open = creating || templateId !== null;
  const [tab, setTab] = useDocumentTemplateTab();
  const detail = useDocumentTemplate(templateId ?? '');
  const versionsQuery = useDocumentTemplateVersions(templateId ?? '');
  // TASK-1081 — the count rides in the tab label; the tab body reads the same cached query.
  const usageQuery = useDocumentTemplateUsage(templateId ?? '');
  const template = templateId ? (detail.data?.data ?? null) : null;
  const etag = detail.data?.etag ?? null;
  const versions = versionsQuery.data ?? [];

  const pinnedVersion = versions.find((version) => version.versionNumber === template?.pinnedVersionNumber) ?? null;
  const latestVersion = latestVersionOf(versions);

  const [draft, setDraft] = useState<DocumentTemplateShape>(emptyShape());
  const [baseline, setBaseline] = useState<Baseline>({ shape: draft, versionNumber: null });
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline.shape);

  // Seed the draft once per (template, first successful load of BOTH the template and its versions) —
  // adjusted DURING RENDER (React's "adjusting state when a prop changes" pattern) rather than in an
  // effect, so it fires exactly once per load. A background refetch (saving the Settings tab) keeps
  // `isSuccess` true, so it can never clobber in-progress shape edits; only a genuine template switch
  // reseeds. TASK-1080 F12: it seeds from the PINNED version — what generation serves — and only falls
  // back to the newest one when nothing is pinned. Seeding from the newest silently offered an
  // unpinned version's shape as "the current document".
  const seedKey = templateId && versionsQuery.isSuccess && detail.isSuccess ? templateId : null;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  if (seedKey && seedKey !== seededFor) {
    setSeededFor(seedKey);
    const source = pinnedVersion ?? latestVersion;
    const shape = source?.shape ?? emptyShape();
    setDraft(shape);
    setBaseline({ shape, versionNumber: source?.versionNumber ?? null });
  }

  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  // TASK-1080 F33 — never lose unpublished shape edits to a stray close, a Back, or a tab close.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function handleOpenChange(next: boolean) {
    if (!next && dirty && !creating) {
      setConfirmingDiscard(true);
      return;
    }
    onOpenChange(next);
  }

  function handleReseed(version: DocumentTemplateVersion) {
    setDraft(version.shape);
    setBaseline({ shape: version.shape, versionNumber: version.versionNumber });
  }

  if (creating) {
    return (
      <DetailDrawer open={open} onOpenChange={onOpenChange} size="lg" title="New document template">
        <CreateTemplateForm onCreated={onCreated} onCancel={() => onOpenChange(false)} />
      </DetailDrawer>
    );
  }

  return (
    <Tabs value={tab} onValueChange={(next) => void setTab(next as DocumentTemplateTab)}>
      <DetailDrawer
        open={open}
        onOpenChange={handleOpenChange}
        size="xl"
        title={template ? template.name : 'Document template'}
        badges={
          template ? (
            <>
              <Badge variant="outline">{template.status}</Badge>
              {template.isDefault ? (
                <Badge className="gap-1">
                  <IconStar aria-hidden className="size-3" />
                  Default
                </Badge>
              ) : null}
              {dirty ? <Badge variant="secondary">Unpublished changes</Badge> : null}
            </>
          ) : null
        }
        meta={
          template ? (
            <>
              <span className="font-mono">{template.id}</span>
              <CopyButton value={template.id} label="Copy template id" />
              <span aria-hidden>&middot;</span>
              <span className="font-mono">{template.slug}</span>
              <span aria-hidden>&middot;</span>
              <span>{template.pinnedVersionNumber != null ? `Pinned to v${template.pinnedVersionNumber}` : 'No published version'}</span>
            </>
          ) : null
        }
        tabs={
          template ? (
            <TabsList variant="line">
              <TabsTrigger value="settings">Settings</TabsTrigger>
              <TabsTrigger value="shape">
                Shape
                {dirty ? <span className="bg-warning ml-1 size-1.5 rounded-full" aria-hidden /> : null}
                {dirty ? <span className="sr-only"> (unpublished changes)</span> : null}
              </TabsTrigger>
              <TabsTrigger value="preview">Preview</TabsTrigger>
              <TabsTrigger value="versions">Versions ({versions.length})</TabsTrigger>
              <TabsTrigger value="used-by">{usageQuery.data ? `Used by (${usageQuery.data.count})` : 'Used by'}</TabsTrigger>
            </TabsList>
          ) : null
        }
        footer={
          template ? (
            <Button variant="destructive" size="sm" onClick={() => onRequestDelete(template)}>
              <IconTrash aria-hidden />
              Delete
            </Button>
          ) : null
        }
      >
        {!open ? null : detail.isPending ? (
          <DetailSkeleton />
        ) : detail.error || !template ? (
          <ErrorState
            error={detail.error ?? new GatewayError(404, 'This document template does not exist or is outside your access scope.')}
            onRetry={() => void detail.refetch()}
          />
        ) : (
          <>
            <TabsContent value="settings" className="mt-0">
              <TemplateSettingsForm
                key={`${template.id}-${template.updatedAt}`}
                template={template}
                etag={etag}
                onSaved={() => void detail.refetch()}
                onReload={() => void detail.refetch()}
              />
            </TabsContent>
            <TabsContent value="shape" className="mt-0">
              <ShapeEditor
                templateId={template.id}
                shape={draft}
                onShapeChange={setDraft}
                pinnedVersion={pinnedVersion}
                latestVersion={latestVersion}
                baselineVersionNumber={baseline.versionNumber}
                dirty={dirty}
                onReseed={handleReseed}
                onPublished={(published) => {
                  // What was just published is the new baseline: nothing is unpublished any more.
                  setBaseline({ shape: draft, versionNumber: published.pinnedVersionNumber });
                  void detail.refetch();
                  void versionsQuery.refetch();
                }}
              />
            </TabsContent>
            <TabsContent value="preview" className="mt-0">
              <TemplatePreviewPanel key={template.id} template={template} versions={versions} draft={draft} dirty={dirty} />
            </TabsContent>
            <TabsContent value="versions" className="mt-0">
              <TemplateVersionsPanel
                template={template}
                versions={versions}
                isPending={versionsQuery.isPending}
                error={versionsQuery.error}
                onRetry={() => void versionsQuery.refetch()}
                onChanged={() => {
                  void detail.refetch();
                  void versionsQuery.refetch();
                }}
              />
            </TabsContent>
            <TabsContent value="used-by" className="mt-0">
              <DocumentTemplateUsage templateId={template.id} />
            </TabsContent>
          </>
        )}
      </DetailDrawer>
      <ConfirmDialog
        open={confirmingDiscard}
        onOpenChange={setConfirmingDiscard}
        title="Discard unpublished changes?"
        description="You have edited this template's shape but not published it. Closing now throws those edits away."
        confirmLabel="Discard changes"
        destructive
        onConfirm={() => {
          setConfirmingDiscard(false);
          onOpenChange(false);
        }}
      />
    </Tabs>
  );
}
