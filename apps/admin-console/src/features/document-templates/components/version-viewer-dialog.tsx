'use client';

/**
 * Read-only viewer for one published version (TASK-1080 F32), with a client-side comparison against any
 * other version (default: the pinned one). Versions are immutable and already fetched, so nothing here
 * calls the backend.
 */

import { useState } from 'react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { formatDateTime } from '@/shared/format';
import type { DocumentTemplateVersion } from '../api/types';
import { ShapeDiff } from './shape-diff';

export function VersionViewerDialog({
  version,
  versions,
  pinnedVersionNumber,
  open,
  onOpenChange,
}: {
  version: DocumentTemplateVersion | null;
  versions: DocumentTemplateVersion[];
  pinnedVersionNumber: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const others = versions.filter((row) => row.id !== version?.id).sort((a, b) => b.versionNumber - a.versionNumber);
  const preferred = others.find((row) => row.versionNumber === pinnedVersionNumber) ?? others[0] ?? null;
  const [pick, setPick] = useState('');
  const compareWith = others.find((row) => String(row.versionNumber) === pick) ?? preferred;

  if (!version) return null;
  const sections = Array.isArray(version.shape?.sections) ? version.shape.sections : [];
  // Always older → newer, so + means "added in the later version".
  const [older, newer] = compareWith && compareWith.versionNumber < version.versionNumber ? [compareWith, version] : [version, compareWith];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[60vw]">
        <DialogHeader>
          <DialogTitle>Version {version.versionNumber}</DialogTitle>
          <DialogDescription>
            Published {formatDateTime(version.createdAt)}
            {version.changeReason ? ` — ${version.changeReason}` : ''}. Published versions never change.
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{version.shape?.title || 'Untitled'}</h3>
            {version.shape?.globalInstruction ? <p className="text-muted-foreground text-xs">{version.shape.globalInstruction}</p> : null}
            <ol aria-label={`Sections of version ${version.versionNumber}`} className="flex flex-col gap-1">
              {sections.map((section) => (
                <li key={section.key} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{section.title}</span>
                  <span className="text-muted-foreground font-mono text-xs">{section.key}</span>
                  <Badge variant="outline">{section.form}</Badge>
                  {section.required ? <Badge variant="secondary">Required</Badge> : null}
                </li>
              ))}
            </ol>
          </section>
          {compareWith && older && newer ? (
            <section className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="version-viewer-compare" className="text-sm font-medium">
                  Compare with
                </label>
                <NativeSelect
                  id="version-viewer-compare"
                  value={String(compareWith.versionNumber)}
                  onChange={(event) => setPick(event.target.value)}
                  className="h-8 w-40 text-xs"
                >
                  {others.map((row) => (
                    <NativeSelectOption key={row.id} value={String(row.versionNumber)}>
                      v{row.versionNumber}
                      {row.versionNumber === pinnedVersionNumber ? ' (pinned)' : ''}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <ShapeDiff from={older.shape} to={newer.shape} fromLabel={`v${older.versionNumber}`} toLabel={`v${newer.versionNumber}`} />
            </section>
          ) : (
            <p className="text-muted-foreground text-xs">This is the only published version, so there is nothing to compare it with.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
