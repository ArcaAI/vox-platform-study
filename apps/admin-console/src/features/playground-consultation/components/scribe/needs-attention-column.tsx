'use client';

/**
 * TASK-1109 board 50.1 — the 4th column, "Needs attention": everything the clinician should look at
 * before signing, moved out of the case-note column so the note keeps its height. Guardrail hold /
 * warnings, correction proposals, clinical suggestions and the cited transcript evidence.
 *
 * Corrections still write through the clinician's OWN edit buffer (`editor.change`) — the R5
 * two-writer contract in `use-note-editor.ts` is untouched; they are offered live only while editing.
 */
import type { ReactNode } from 'react';
import { IconAlertTriangle } from '@tabler/icons-react';
import { EmptyState } from '@/shared/state/empty-state';
import type { CitedSegment } from '../../api';
import type { ClinicalSuggestion, CorrectionProposal, CorrectionsEnvelope } from '../../api/live-assist';
import type { UseNoteEditorResult } from '../../hooks/use-note-editor';
import { CitationEvidencePanel } from './citation-evidence-panel';
import { ClinicalSuggestionsPanel } from './clinical-suggestions-panel';
import { CorrectionProposalsPanel } from './correction-proposals-panel';

export interface NeedsAttentionColumnProps {
  hasConsultation: boolean;
  /** A persisted draft exists — cited evidence belongs to it, so the panel waits for one. */
  hasNote: boolean;
  /** The persisted note's text, checked against correction offsets when not editing. */
  noteText: string;
  approved: boolean;
  /** TASK-1050 — the guardrail block panel / warning banner. */
  guardrailSlot?: ReactNode;
  editor?: UseNoteEditorResult;
  correctionProposals?: CorrectionsEnvelope | null;
  onProposalAccepted?: (proposal: CorrectionProposal) => void;
  onCorrectionsStale?: () => void;
  suggestions?: readonly ClinicalSuggestion[] | null;
  suggestionsNodeType?: string;
  citedSegments?: CitedSegment[];
  transcriptText?: string | null;
  selectedCitationId?: string | null;
  onSelectCitation?: (segment: CitedSegment) => void;
}

export function NeedsAttentionColumn({
  hasConsultation,
  hasNote,
  noteText,
  approved,
  guardrailSlot = null,
  editor,
  correctionProposals = null,
  onProposalAccepted,
  onCorrectionsStale,
  suggestions = null,
  suggestionsNodeType,
  citedSegments = [],
  transcriptText = null,
  selectedCitationId = null,
  onSelectCitation,
}: NeedsAttentionColumnProps) {
  const isEditing = !!editor?.isEditing;
  // Rule 11 §5: a disabled control needs a visible reason.
  const correctionsDisabledReason = approved
    ? 'This note is signed — corrections can no longer be applied.'
    : isEditing
      ? null
      : 'Choose "Edit note" to accept or reject a correction.';

  return (
    <section aria-label="Needs attention" className="bg-card flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2.5 border-b p-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium">Needs attention</h2>
          <p className="text-muted-foreground truncate text-xs">Safety checks, corrections, suggestions and evidence</p>
        </div>
      </div>
      {/* tabIndex: a scrollable region must be reachable by keyboard (axe scrollable-region-focusable). */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3" tabIndex={0}>
        {!hasConsultation ? (
          <EmptyState icon={IconAlertTriangle} title="Nothing to review" description="Select a consultation to see what needs attention." />
        ) : (
          <>
            {guardrailSlot}
            <CorrectionProposalsPanel
              corrections={correctionProposals}
              onStale={onCorrectionsStale}
              onProposalAccepted={onProposalAccepted}
              // Checked against what the clinician is looking at: the buffer while editing,
              // the persisted draft otherwise.
              text={editor ? editor.value : noteText}
              onAccept={(next) => editor?.change(next)}
              disabledReason={correctionsDisabledReason}
            />
            <ClinicalSuggestionsPanel suggestions={suggestions} nodeType={suggestionsNodeType} />
            {hasNote ? (
              <CitationEvidencePanel
                citedSegments={citedSegments}
                transcriptText={transcriptText}
                selectedSegmentId={selectedCitationId}
                onSelectCitation={onSelectCitation}
              />
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
