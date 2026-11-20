'use client';

/**
 * Frame 50 — Consultation Scribe workspace (matrix row 34;
 * redesign of the former two-tab demo). A single live 3-column clinical-scribe
 * view built on `@arcaai/vox`: a real consultation list (col 1), the live
 * session — level-driven waveform + `LiveTranscript` (col 2), the
 * personalized case note with the harness assurance envelope folded in
 * (col 3), and "Needs attention" — guardrail, corrections, suggestions,
 * cited evidence (col 4, TASK-1109 board 50.1). The header carries the
 * Capture → Transcript → Review note → Sign stepper and the one sign control. Columns are user-resizable and persist per user through the
 * SDK settings plane ({@link useColumnLayout}); the footer surfaces the ASR +
 * note model selectors and real per-session metrics.
 *
 * Frame: `PlaygroundFrame` (TASK-1109) with `contentMode="fill"` (rule 11 §1) — the column
 * group takes the remaining height and each column scrolls internally, and
 * `ScribeFooter` rides the pinned `footer` slot it was already shaped for.
 *
 * Below `md` (TASK-1142 AC-7) one column shows at a time behind `Tabs`; from `md` the resizable group
 * applies. Session state lives in this workspace and each column in its own stable host
 * ({@link useColumnHosts}), so neither a tab switch nor a rotation across `md` remounts anything.
 *

 * Transport split (unchanged): SDK/REST calls go through the BFF proxy
 * (`/api/hope`, auth injected server-side — no token in the browser); the STT
 * WebSocket and every SSE stream connect DIRECTLY to the gateway
 * (`publicEnv.apiHost`) — WS via the SDK `wsUrl` config, SSE via single-use
 * tickets minted through `/api/auth/stream-ticket`.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AgenticProvider,
  useArca,
  useArcaLiveSummary,
  useArcaSttLanguageModes,
  useConsultationWorkflow,
  useStoreApi,
} from '@arcaai/vox';
import { toast } from 'sonner';
import { GatewayError } from '@/shared/api';
import { registerIdentitySwitchGuard } from '@/shared/auth/identity-switch-guard';
import { PURPOSE_META, grantLifecycle, isConsentDenied, usePatientConsentGrants } from '@/features/consent/api';
import { RecordConsentDialog } from '@/features/consent/components/record-consent-dialog';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@arcaai/ui/components/shadcn/resizable';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { publicEnv } from '@/config/public-env';
import { useSession } from '@/shared/auth';
import { useViewportTier } from '@/shared/layout/use-viewport-tier';
import { PlaygroundFrame } from '@/features/playground-shared/components/playground-frame';
import { WorkingTenantGate } from '@/shared/tenant-scope/working-tenant-gate';
import {
  getLatestSummary,
  personalizationErrorCode,
  playgroundConsultationKeys,
  useCancelConsultationJob,
  useConfirmDocumentSection,
  useConsultationLoopStream,
  useDepartmentWorkflows,
  useGenerateSummaryAsync,
  useHarnessAssuranceStream,
  useHarnessProgressStream,
  useDocumentSectionsStream,
  usePreSummaryStream,
  useLiveAssistStream,
  useLatestSummary,
  useNamedEntities,
  useNoteCoverage,
  useNoteCriticalTermFlags,
  getContextSchemaDefinition,
  useScopingDepartments,
  useStartRecording,
  useSummaryJobProgress,
  useStopRecording,
  useSummaryProvenance,
  useTranscriptions,
  useUpdateSummary,
  type CitedSegment,
} from '../api';
import { useApproveConsultation } from '../api/guardrail';
import type { CorrectionProposal } from '../api/live-assist';
import { normalizeScribeStatus, type TranscriptContextItem } from '../api/types';
import { useColumnLayout } from '../hooks/use-column-layout';
import { useConsultationGuardrail } from '../hooks/use-consultation-guardrail';
import { GuardrailWarningDialog } from '@/shared/guardrail/guardrail-warning-dialog';
import { approveResolutionsFor, isRedactionUnavailableNotice } from '@/shared/guardrail/notice';
import type { GuardrailHoldResolution } from '@arcaai/types';
import { ConsultationGuardrailBadge, ConsultationGuardrailSlot } from './scribe/consultation-guardrail-slot';
import { useLiveMetrics } from '../hooks/use-live-metrics';
import { useNoteEditor, type EditableDraft } from '../hooks/use-note-editor';
import { CaseNoteColumn } from './scribe/case-note-column';
import { ColumnSlot, SCRIBE_COLUMNS, useColumnHosts, type ScribeColumnId } from './scribe/column-host';
import { ConsultationsColumn, type ConsultationListRow } from './scribe/consultations-column';
import { NotePersonalizationPanel } from './scribe/note-personalization-panel';
import type { OpenConsultationOptions } from './scribe/consultations-column';
import { cancelGenerationErrorMessage } from '../lib/cancel-generation-error';
import { buildPlaygroundOpenContext, localDay } from '../lib/open-context';
import { deriveSummaryLanguages } from '../lib/summary-languages';
import { GoverningWorkflowMeta } from './scribe/governing-workflow-meta';
import { LiveSessionColumn, type SdkTranscriptSegment, type TranscriptReviewHighlight } from './scribe/live-session-column';
import { NeedsAttentionColumn } from './scribe/needs-attention-column';
import { ScribeFooter } from './scribe/scribe-footer';
import { ScribeStepper } from './scribe/scribe-stepper';
import { SignAction } from './scribe/sign-action';

// ─── helpers ───

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * The stored transcript to review: a typed transcript is one row; real speech is a row per utterance
 * plus one aggregate, which is the text citation offsets point into (BUG-009).
 */
function storedTranscriptText(rows: readonly TranscriptContextItem[] | undefined): string | null {
  const row = rows?.length === 1 ? rows[0] : rows?.find((item) => item.metadata?.subType === 'STT_AGGREGATE');
  return row?.content ?? null;
}

/**
 * R4/OD-5 — the two OCC outcomes a section confirm can hit need clinician-facing wording, not
 * the raw gateway message: 412 means the section moved under them (re-read, don't blind-retry);
 * 409 means the encounter finalized and locked it (retrying can never help, unlike a 412).
 */
function confirmSectionErrorMessage(error: unknown): string {
  if (error instanceof GatewayError) {
    if (error.isVersionConflict) return 'This section changed since you loaded it — reload the note and try again.';
    if (error.status === 409) return 'This note is finalized and can no longer be confirmed.';
  }
  return errorMessage(error, 'Could not confirm this section.');
}

/**
 * The SDK's streaming sessionId (needed by `recording/start` so the live
 * summariser can attach to the STT session) lives on the transcription
 * pipeline's transport, reached imperatively through the provider store.
 * The chain is version-tolerant (`unknown`-typed navigation) and bounded —
 * when the id can't be read the body field is simply omitted; the
 * LiveDocumentationService then falls back to context-item ingestion.
 */
function readStreamingSessionId(state: unknown): string | null {
  const pipeline = (state as { pluginManager?: { getTranscriptionPipeline?: () => unknown } | null }).pluginManager?.getTranscriptionPipeline?.();
  const transport = (pipeline as { getConfig?: () => { stt?: { streamingTransport?: unknown } } } | null)?.getConfig?.()?.stt?.streamingTransport;
  const sessionId = (transport as { sessionManager?: { getSessionId?: () => string | null } } | undefined)?.sessionManager?.getSessionId?.();
  return sessionId ?? null;
}

async function resolveStreamingSessionId(storeApi: { getState: () => unknown }, attempts = 8, delayMs = 250): Promise<string | null> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const sessionId = readStreamingSessionId(storeApi.getState());
    if (sessionId) return sessionId;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return null;
}

// ─── screen shell ───

/**
 * Route skeleton, mirrored by the route's loading.tsx; the full-height workspace. It renders on the
 * server, where the viewport is unknown, so the phone layout is CSS only.
 */
export function ConsultationDemoSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="bg-card grid min-h-0 flex-1 grid-cols-[1fr_2px_1.5fr_2px_1.5fr_2px_1fr] overflow-hidden rounded-xl border max-md:grid-cols-1">
        {[0, 1, 2, 3].map((column) => (
          <div
            key={column}
            data-slot="scribe-skeleton-column"
            className={column === 0 ? 'flex flex-col gap-3 p-4' : 'flex flex-col gap-3 border-l p-4 max-md:hidden'}
            style={{ gridColumn: column * 2 + 1 }}
          >
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ))}
      </div>
      <Skeleton className="h-20 w-full rounded-lg" />
    </div>
  );
}

/** Frame 50 — tenant-gated `@arcaai/vox` consultation scribe workspace. */
export function ConsultationDemoScreen() {
  return (
    <WorkingTenantGate
      title="Consultation Scribe"
      meta={<span>@arcaai/vox — live capture, transcription, personalized SOAP and sign-off</span>}
      description="The workspace opens consultations and stores drafts in the working tenant. Pick one from the switcher in the top bar."
    >
      <SdkBoundary />
    </WorkingTenantGate>
  );
}

/**
 * Structural subset of the SDK's `AgenticConfig` this screen actually sets.
 * Kept as a local narrowing (the object is assignable to `AgenticConfig`); the
 * SDK validates the full config at runtime.
 */
interface VoxProviderConfig {
  api: { baseUrl: string; wsUrl?: string; tenantId?: string };
  audio?: {
    stt?: { enabled: boolean; provider: 'backend' | 'auto' };
  };
  autoWireTokenRefresh?: boolean;
}

const emptySubscribe = () => () => {};

/** False during SSR + the hydration render, true afterwards. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

/**
 * Client-only SDK mount: the provider config needs `window.location.origin`,
 * so the interactive area renders after hydration (the skeleton covers SSR
 * and the first client frame).
 */
function SdkBoundary() {
  const session = useSession();
  const mounted = useHydrated();

  const tenantId = session.data ? (session.data.effectiveTenantId ?? session.data.user.tenantId) || undefined : undefined;

  const config = useMemo<VoxProviderConfig | null>(() => {
    if (!mounted) return null;
    return {
      // REST → BFF proxy (auth injected server-side; SDK carries no token).
      // WS → gateway directly (AgenticClient.getWsUrl).
      api: {
        baseUrl: `${window.location.origin}/api/hope`,
        wsUrl: publicEnv.apiHost,
        tenantId,
      },
      // The browser never runs a model (TASK-865): no client VAD, no client
      // denoise — the backend runs both, selected by the tenant's ASR Agent.
      // Backend streaming STT; the agent is picked per capture via
      // audio.start({ agentSlug }) or left to the assignment cascade.
      audio: {
        stt: { enabled: true, provider: 'backend' },
      },
      autoWireTokenRefresh: false,
    };
  }, [mounted, tenantId]);

  if (!config) return <ConsultationDemoSkeleton />;

  return (
    <AgenticProvider config={config}>
      <ScribeWorkspace />
    </AgenticProvider>
  );
}

// ─── the workspace (inside the provider) ───

function ScribeWorkspace() {
  // D-17: `context` was never destructured, so `addCaseNote`/`addAttachment` had zero call
  // sites — a clinician had no way to hand the loop a supplementary detail mid-consultation.
  const { session: sdkSession, audio, context, isReady: sdkReady } = useArca();
  const storeApi = useStoreApi();

  const layout = useColumnLayout();
  const metrics = useLiveMetrics();
  // TASK-1142 AC-7: this component only mounts after hydration (`SdkBoundary`), so the tier is the
  // real one on its first render and the tabs or the columns can never mismatch the server HTML.
  const singleColumn = useViewportTier() === 'mobile';
  const columnHosts = useColumnHosts();
  // A session starts by opening or picking a consultation, so that is where a phone user lands.
  const [activeColumn, setActiveColumn] = useState<ScribeColumnId>('consultations');

  const queryClient = useQueryClient();
  const [consultation, setConsultation] = useState<ConsultationListRow | null>(null);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  // end-user STT language mode. TASK-891 OD-1: EMPTY IS THE DELIBERATE
  // DEFAULT — code-switch stays always on unless a language is declared. No
  // opinion here ever resolves to English; the picker labels the empty
  // selection honestly instead of defaulting it away (A6, `scribe-footer.tsx`).
  // The backend guarantees an explicit mode fits the session's engines (422 otherwise).
  const [languageMode, setLanguageMode] = useState('');
  // W2 — the department scoping input found was never supplied.
  // `departmentId` is bound at OPEN (it is a property of the consultation and
  // feeds the workflow-assignment cascade).
  const [departmentId, setDepartmentId] = useState('');
  // which PUBLISHED consultation workflow governs the session being opened.
  // Bound at OPEN like `departmentId` (it is a property of the consultation, not of the
  // capture). EMPTY IS THE DEFAULT and means "send no slug": the department → tenant
  // WorkflowAssignment cascade decides, which is what the tenant configured. Preselecting the
  // tenant default would have sent a slug on every open and silently overridden a DEPARTMENT
  // assignment — `isTenantDefault` describes the tenant tier, not this consultation.
  const [workflowChoice, setWorkflowChoice] = useState('');
  // TASK-1102 (OD-5) — the document template picked for the NEXT generation: `undefined` leaves the
  // consultation's sticky choice alone, `null` is "use the default" (clears it), a slug sets it.
  const [templateChoice, setTemplateChoice] = useState<string | null | undefined>(undefined);
  // A generate answered 403 TEMPLATE_CHOICE_NOT_ALLOWED: only the consultation's doctor may choose.
  const [choiceNotAllowed, setChoiceNotAllowed] = useState(false);
  /**
   * TASK-932 §3.7 — the consultation's SPOKEN (source) language, declared at OPEN. TASK-1001 OD-12:
   * it never chooses the language the NOTE is written in — that is the tenant's output-language
   * policy, else the platform default (English). The state keeps its historical "summary" name.
   *
   * A different control from `languageMode` above and bound at a different moment: the STT mode is
   * a property of the CAPTURE (`audio.start`), this is a property of the CONSULTATION
   * (`session.open`). EMPTY IS THE DEFAULT: nothing is sent.
   */
  const [summaryLanguage, setSummaryLanguage] = useState('');
  const languageModes = useArcaSttLanguageModes();
  /** The offerable spoken languages, DERIVED from the same catalogue the STT picker reads. */
  const summaryLanguages = useMemo(() => deriveSummaryLanguages(languageModes.modes), [languageModes.modes]);
  // the citation currently highlighted in the live-session
  // column's transcript-review pane (click-to-source from the case-note
  // column's evidence panel).
  const [selectedCitationId, setSelectedCitationId] = useState<string | null>(null);

  const departments = useScopingDepartments();
  const departmentList = departments.data ?? [];
  // BUG-441 — the acting clinician, for the structured context a governed open carries.
  const sessionQuery = useSession();
  // TASK-1102 OD-11 — the department the consultation opens in: the clinician's pick, else their
  // default department, else the only one they have. With several departments and no default it stays
  // empty and the column asks (DEPARTMENT_REQUIRED).
  const defaultDepartment = departmentList.find((department) => department.isPrimary) ?? (departmentList.length === 1 ? departmentList[0] : undefined);
  const effectiveDepartmentId = departmentId || defaultDepartment?.id || '';
  /**
   * the selectable workflow set: the effective department's set plus the tenant's (OD-12), read from
   * the BFF rather than the SDK hook so it can be scoped to the department being opened.
   *
   * `workflows.workflows` is deliberately tri-state (`null` could-not-ask vs `[]` none
   * published) and the read fails OPEN — a discovery read must never stop a consultation.
   * Nothing is sent by default: the assignment cascade decides, and the picker NAMES the default.
   *
   * TASK-891 OD-5 — this is now the ONLY selector in the workspace: it names the ASR agent,
   * the partial/finalize summarization agents and the DNA writing-style redaction agent.
   */
  const selectableWorkflows = useDepartmentWorkflows(effectiveDepartmentId, !departments.isLoading);

  const recordingStart = useStartRecording();
  const recordingStop = useStopRecording();
  // W5/M-7 — manual generation runs as a QUEUED JOB with an SSE progress
  // stream, not a blocking mutation. That path was fully built and had zero
  // call sites; the sync mutation it replaces held the button for the whole
  // LLM generation with no feedback and no way out.
  const summaryAsync = useGenerateSummaryAsync();
  const cancelSummaryJob = useCancelConsultationJob();
  const [summaryJobId, setSummaryJobId] = useState<string | null>(null);
  const summaryEdit = useUpdateSummary();

  const consultationId = consultation?.id ?? null;
  // TASK-1050 — signing approves the whole consultation (`POST :id/approve`), acknowledging the
  // outstanding guardrail warnings in the same transaction (README §9.8.3).
  const approve = useApproveConsultation(consultationId);
  // Which engine ACTUALLY took the consultation — a selection at open is not a guarantee
  // (dispatch is best-effort so a harness outage never blocks an open).
  const governingWorkflow = useConsultationWorkflow(consultationId ?? undefined);
  const isRecording = (consultation?.status ?? '').toUpperCase() === 'RECORDING';
  // Approved and both closed outcomes end the visit; legacy values normalise onto them.
  const isClosed = ['APPROVED', 'CLOSED_COMPLETE', 'CLOSED_INCOMPLETE'].includes(normalizeScribeStatus(consultation?.status)?.status ?? '');

  // SDK-native live running-SOAP preview (opens SSE direct to the gateway via
  // the SDK client). Driven imperatively from the record/select handlers.
  const live = useArcaLiveSummary();
  // BUG-009 — `live.stop()` keeps the last snapshot, which serves the gap between Stop and the saved
  // note. It must never reach another consultation, so only this consultation's own snapshot counts.
  const liveSnapshot = live.snapshot?.consultationId === consultationId ? live.snapshot : null;
  // TASK-932 R-16a — the stop being settled: the durable finalizer lands the note AFTER
  // `recording/stop` returns and sends this screen no signal, so the draft query polls (bounded)
  // from here until the note exists, then the list is refreshed so the row says "Pending review".
  const [awaitingFinalizeSince, setAwaitingFinalizeSince] = useState<number | null>(null);
  // One list refresh per settled stop — a ref, not state, so the effect synchronises with the
  // query cache without scheduling a render of its own (the hook already stops polling the
  // moment `draft.data` exists, so the timestamp needs no clearing here).
  const finalizeSettledRef = useRef(false);
  const draft = useLatestSummary(consultationId, !!consultationId, { awaitingFinalizeSince });
  /**
   * TASK-1050 — guardrail results: a warning on the FINAL note opens one modal; live / partial warnings
   * toast once per check and badge the note; a block is a resumable hold shown in the note column.
   * Replaces the generic toast this screen used to raise for every guardrail failure.
   */
  const guardrail = useConsultationGuardrail({
    consultationId,
    draftId: draft.data?.id ?? null,
    isRecording,
    onResumed: (result) => {
      if (typeof result.status === 'string') setConsultation((previous) => (previous ? { ...previous, status: result.status as string } : previous));
    },
  });
  useEffect(() => {
    if (awaitingFinalizeSince === null || !draft.data || finalizeSettledRef.current) return;
    finalizeSettledRef.current = true;
    void queryClient.invalidateQueries({ queryKey: playgroundConsultationKeys.root });
  }, [awaitingFinalizeSince, draft.data, queryClient]);
  const progress = useHarnessProgressStream(consultationId, !!consultationId);
  // TASK-932 OD-5 — the harness-progress stream ALSO carries the terminal signal (a
  // `HARNESS_PROGRESS_TERMINAL_STAGE` event, folded to `snapshot.closed === true` with
  // `stages: []`) for the case the interpreter persists a note WITHOUT a summary job. Learning
  // it here means the poll above (now a 60s fallback, not the primary path) rarely has to fire —
  // ref-guarded the same way, so a stop that settles via this push invalidates exactly once.
  const harnessTerminalHandledRef = useRef(false);
  useEffect(() => {
    if (awaitingFinalizeSince === null || !progress.snapshot?.closed || harnessTerminalHandledRef.current) return;
    harnessTerminalHandledRef.current = true;
    void queryClient.invalidateQueries({ queryKey: playgroundConsultationKeys.latestSummary(consultationId ?? 'none') });
    void queryClient.invalidateQueries({ queryKey: playgroundConsultationKeys.root });
  }, [awaitingFinalizeSince, progress.snapshot?.closed, consultationId, queryClient]);
  const assurance = useHarnessAssuranceStream(consultationId, !!consultationId);
  // W4 — the agentic loop's live activity feed (realtime summaries etc).
  const loop = useConsultationLoopStream(consultationId, !!consultationId);
  // / — interpreter suggestions + PROPOSED corrections, live
  // while recording. The gateway route was; nothing in the console consumed it
  // until this hook.
  const liveAssist = useLiveAssistStream(consultationId, isRecording);
  // / — N documents from the section.patch plane. A SEPARATE
  // connection from `live` (useArcaLiveSummary) — that SDK hook only ever parses the legacy
  // undiscriminated payload on the same channel.
  const documentSections = useDocumentSectionsStream(consultationId, isRecording);
  // R4/OD-5 — the clinician's checkpoint over one section (`onConfirmSection` below).
  const confirmSection = useConfirmDocumentSection();
  /**
   * TASK-932 D-9 — the WARM-START feed.
   *
   * Enabled whenever a consultation is selected, NOT gated on `isRecording` like the section
   * stream: the warm start fires when the live session opens, which is the same moment recording
   * starts, and a stream opened only once `isRecording` has propagated through React state would
   * routinely miss the `running` event and sometimes the `ready` one too.
   */
  const preSummaryStream = usePreSummaryStream(consultationId, !!consultationId);
  // corrections the clinician ACCEPTED, accumulated for `feedback.capture` to
  // promote over the raw transcript when the endpoint sequence runs at recording-stop.
  // Reset per consultation, same as every other derived-state reset on this screen.
  const [acceptedProposals, setAcceptedProposals] = useState<CorrectionProposal[]>([]);

  // the evidence panel + its transcript-review highlight
  // only apply once a persisted draft exists (the reviewable artifact); both
  // reads are best-effort and never block the rest of the workspace.
  const draftId = draft.data?.id ?? null;
  const provenance = useSummaryProvenance(consultationId, draftId, !!draftId);
  const transcripts = useTranscriptions(consultationId, !!draftId);
  // TASK-1111 — the draft's coverage; keyed on its version so a regenerate or a re-finalisation refetches it.
  const coverage = useNoteCoverage(consultationId, draftId, draft.data?.version);
  // TASK-1124 — the draft's flags; the transcript count moves with new finals while a live summary updates.
  const criticalTermFlags = useNoteCriticalTermFlags(consultationId, draftId, draft.data?.version);
  const liveSummaryAt = liveSnapshot?.updatedAt;
  useEffect(() => {
    if (consultationId && draftId && liveSummaryAt) {
      void queryClient.invalidateQueries({
        queryKey: playgroundConsultationKeys.noteCriticalTermFlags(consultationId, draftId, draft.data?.version ?? 0),
      });
    }
  }, [consultationId, draftId, draft.data?.version, liveSummaryAt, queryClient]);

  // TASK-1102 — a note written by the harness (not by this screen's Generate) stamps its template and
  // writing-style provenance too: re-read the chips whenever a new draft lands.
  useEffect(() => {
    if (consultationId && draftId) void queryClient.invalidateQueries({ queryKey: playgroundConsultationKeys.personalization(consultationId) });
  }, [consultationId, draftId, queryClient]);

  /**
   * W3 — the PERSISTED NER aggregate. `useNamedEntities` has existed since this feature
   * was written and had ZERO callers, so `GET :id/named-entities` was never read: once
   * recording stopped, the live snapshot's entities disappeared and nothing replaced them.
   * Enabled only once a draft exists — that is the review phase this read serves, and it
   * keeps the call off the recording path where the live stream is already authoritative.
   */
  const namedEntities = useNamedEntities(consultation?.id ?? null, 'single', !!draft.data);
  const transcriptText = storedTranscriptText(transcripts.data);
  const citedSegments: CitedSegment[] = provenance.data?.citedSegments ?? [];
  const selectedCitation = citedSegments.find((segment) => segment.id === selectedCitationId) ?? null;
  const highlightCharStart = selectedCitation?.charStart ?? null;
  const highlightCharEnd = selectedCitation?.charEnd ?? null;
  // Memoized so the reference is stable across unrelated re-renders (e.g. an
  // SSE tick) — LiveSessionColumn's auto-scroll effect keys off this object's
  // identity, and re-scrolling on every render (not just a genuine citation
  // change) would be janky.
  const reviewHighlight = useMemo<TranscriptReviewHighlight | null>(
    () => (highlightCharStart != null && highlightCharEnd != null ? { charStart: highlightCharStart, charEnd: highlightCharEnd } : null),
    [highlightCharStart, highlightCharEnd],
  );

  // Fold live-summary flushes into the real per-session metrics.
  useEffect(() => {
    if (liveSnapshot) metrics.ingest(liveSnapshot);
  }, [liveSnapshot, metrics]);

  // Real consultation list — TanStack Query over the SDK method (rule 13: no
  // fetch-in-useEffect). The SDK is untyped at the app boundary (dts: false).
  const listQuery = useQuery({
    // Gated on SDK readiness. `listConsultations` throws `SDK not initialized`
    // until AgenticProvider has wired `apiClient` onto the store; firing before
    // that leaves the retry in TanStack's `paused` fetchStatus, where the query
    // is neither loading (`isFetching` false) nor errored — so the column
    // renders "No consultations yet" permanently and the clinician can never
    // re-open a prior consultation. Observed at runtime,
    enabled: sdkReady,
    queryKey: [...playgroundConsultationKeys.root, 'scribe-list'],
    queryFn: async (): Promise<ConsultationListRow[]> => {
      const page = await sdkSession.listConsultations({ limit: 50 });
      const items: Array<{ id: string; patientId: string; status?: unknown; createdAt?: string; parentConsultationId?: string | null }> = page?.data ?? [];
      return items.map((item) => ({
        id: item.id,
        patientId: item.patientId,
        status: String(item.status ?? 'OPEN'),
        createdAt: item.createdAt,
        parentConsultationId: item.parentConsultationId ?? null,
      }));
    },
  });
  const rows = listQuery.data ?? [];
  const listError = listQuery.error ? errorMessage(listQuery.error, 'Could not load consultations') : null;

  // ─── Consent gate ───
  //
  // `recording/start` and `prime` both carry
  // `@RequiresConsent(AI_DOCUMENTATION)`, so without an active grant for this
  // patient the session cannot start at all. Reading it here turns a raw 403
  // at the end of a failed start (mic already open, audio already running)
  // into a pre-flight block with the fix attached.
  const patientId = consultation?.patientId ?? null;
  const consentQuery = usePatientConsentGrants(patientId);
  const [consentDialogOpen, setConsentDialogOpen] = useState(false);

  const hasDocumentationConsent = useMemo(
    () => (consentQuery.data ?? []).some((grant) => grant.purpose === 'AI_DOCUMENTATION' && grantLifecycle(grant) === 'ACTIVE'),
    [consentQuery.data],
  );

  /**
   * Null ⇒ do not block. Deliberately blocks ONLY on a settled, successful read
   * that found no active grant: while the read is in flight, or when it failed
   * (a role that cannot read the consent register still holds a valid session),
   * the server stays the authority and the clinician is not locked out of a
   * gate the console merely could not see.
   */
  const consentBlockedReason = useMemo(() => {
    if (!consultation || consentQuery.isPending || consentQuery.error) return null;
    if (hasDocumentationConsent) return null;
    return `Recording is blocked: patient ${consultation.patientId} has no active ${PURPOSE_META.AI_DOCUMENTATION.label} consent on record.`;
  }, [consultation, consentQuery.isPending, consentQuery.error, hasDocumentationConsent]);

  function selectConsultation(next: ConsultationListRow | null) {
    setConsultation(next);
    finalizeSettledRef.current = false;
    harnessTerminalHandledRef.current = false;
    setAwaitingFinalizeSince(null);
    setApproved(false);
    setTemplateChoice(undefined);
    setChoiceNotAllowed(false);
    setSelectedCitationId(null);
    setAcceptedProposals([]);
    metrics.reset();
    // Live SOAP only streams while recording; a terminal consultation shows
    // its persisted draft instead.
    if (next && next.status.toUpperCase() === 'RECORDING') live.start(next.id);
    else live.stop();
  }

  async function handleSelect(row: ConsultationListRow) {
    try {
      const loaded = await sdkSession.load(row.id);
      selectConsultation({
        id: loaded.id,
        patientId: loaded.patientId,
        status: String(loaded.status ?? row.status),
        createdAt: loaded.createdAt ?? row.createdAt,
        parentConsultationId: (loaded as { parentConsultationId?: string | null }).parentConsultationId ?? row.parentConsultationId ?? null,
      });
    } catch (error) {
      toast.error(errorMessage(error, 'Could not open the consultation'));
    }
  }

  async function handleOpenPatient(patientId: string, options: OpenConsultationOptions) {
    try {
      // Every field reaches the gateway DTO verbatim; the SDK forwards the input object as the
      // request body. The slug is authorized by the same predicate that produced the selectable
      // list, so anything offered here is accepted.
      //
      // TASK-932 §3.7 — `language` and `parentConsultationId` join it. `parentConsultationId` is
      // how a REVISIT is declared: the platform derives the visit type from it, and the
      // department workflows branch on that (`n_visit`), so there is no separate visit-type field
      // to send.
      // BUG-441 — the structured context the tenant's governing workflow requires (UAT: `encounter`).
      // Without it the run's trigger rejects an empty payload and neither the pre-summary nor a
      // later Generate can run. `undefined` (no required kind, no schema, a value the console cannot
      // name) leaves the open exactly as it was.
      const effectiveDepartment = departmentList.find((department) => department.id === (options.departmentId ?? effectiveDepartmentId));
      const openContext = buildPlaygroundOpenContext({
        definition: await getContextSchemaDefinition(options.departmentId ?? (effectiveDepartmentId || undefined)),
        departmentCode: effectiveDepartment?.code ?? null,
        doctorId: sessionQuery.data?.effectiveUser.id ?? null,
        patientId,
        parentConsultationId: options.parentConsultationId ?? options.previousConsultationIds?.[0] ?? null,
        today: localDay(),
      });
      const opened = await sdkSession.open({
        patientId,
        ...(openContext ? { context: openContext } : {}),
        ...(options.departmentId ? { departmentId: options.departmentId } : {}),
        ...(options.workflowDefinitionSlug ? { workflowDefinitionSlug: options.workflowDefinitionSlug } : {}),
        ...(options.language ? { language: options.language } : {}),
        ...(options.parentConsultationId ? { parentConsultationId: options.parentConsultationId } : {}),
        ...(options.previousConsultationIds?.length ? { previousConsultationIds: options.previousConsultationIds } : {}),
      });

      /**
       * TASK-932 §3.7 — the PRIOR RECORD, submitted immediately after the open and BEFORE the
       * clinician can press Record.
       *
       * Order is the whole point: the warm-start node reads the consultation's CASE_NOTE items
       * when the live session opens, so a note added after `recording/start` arrives too late to
       * be summarised and the pre-summary panel would resolve to `no_case_notes` while the notes
       * sat right there. Best-effort: a consultation that opened is open, and losing the paste is
       * a smaller failure than refusing the consultation — but it is SAID, never swallowed.
       */
      if (options.previousCaseNotes) {
        try {
          await context.addCaseNote(options.previousCaseNotes, undefined, { consultationId: opened.id });
        } catch (error) {
          toast.error(errorMessage(error, 'The consultation opened, but the previous case notes could not be added'));
        }
      }
      const row: ConsultationListRow = {
        id: opened.id,
        patientId: opened.patientId,
        status: String(opened.status ?? 'OPEN'),
        createdAt: typeof opened.createdAt === 'string' ? opened.createdAt : new Date().toISOString(),
        parentConsultationId: (opened as { parentConsultationId?: string | null }).parentConsultationId ?? null,
      };
      selectConsultation(row);
      void listQuery.refetch();
      // BUG-009 — a revisit must land on its OWN consultation. Should the gateway ever hand back
      // the previous visit itself, say so rather than read its note as this visit's.
      if (options.parentConsultationId && opened.id === options.parentConsultationId) {
        toast.warning('The previous visit was reopened instead of starting a new one.');
      } else {
        toast.success('Consultation opened');
      }
    } catch (error) {
      toast.error(errorMessage(error, 'Could not open the consultation'));
      throw error;
    }
  }

  async function handleStart() {
    if (!consultation) return;
    // Pre-flight: never open the microphone for a session the gateway will
    // refuse. The button is already disabled in this state; this covers the
    // programmatic path.
    if (consentBlockedReason) {
      setConsentDialogOpen(true);
      return;
    }
    setCaptureBusy(true);
    try {
      // TASK-891 OD-5 — no more `agentSlug`: the workflow picked at open already names the
      // ASR agent, so the assignment cascade decides here, same as before that workflow existed.
      await audio.start({ ...(languageMode ? { languageMode } : {}) });
      const sessionId = (await resolveStreamingSessionId(storeApi)) ?? undefined;
      const state = await recordingStart.mutateAsync({ consultationId: consultation.id, sessionId });
      setConsultation((previous) => (previous ? { ...previous, status: state.status } : previous));
      live.start(consultation.id);
      toast.success('Recording started');
    } catch (error) {
      // A consent denial is not a fault the clinician can debug from a raw
      // exception message — it is an action they can take. It can still land
      // here despite the pre-flight above: the grant may have been revoked
      // between the read and the start, or the read may have failed and been
      // (correctly) treated as "let the server decide".
      if (error instanceof GatewayError && isConsentDenied(error)) {
        void consentQuery.refetch();
        setConsentDialogOpen(true);
        toast.error('Recording needs patient consent for AI documentation.');
      } else if (guardrail.handleError(error)) {
        // TASK-1050: 409 GUARDRAIL_HOLD — recording cannot resume until the hold is resolved.
        toast.error('A guardrail hold is open. Resolve it in the case note column, then record again.');
      } else {
        toast.error(errorMessage(error, 'Could not start recording'));
      }
      void audio.stop().catch(() => undefined);
    } finally {
      setCaptureBusy(false);
    }
  }

  /** Resolves whether the recording is now stopped — the identity-switch guard depends on it. */
  async function handleStop(): Promise<boolean> {
    if (!consultation) return true;
    setCaptureBusy(true);
    try {
      await audio.stop();
      // every correction the clinician accepted this session rides the stop call, so
      // `feedback.capture` has something to promote over the raw transcript.
      const state = await recordingStop.mutateAsync({ consultationId: consultation.id, acceptedProposals });
      setConsultation((previous) => (previous ? { ...previous, status: state.status } : previous));
      finalizeSettledRef.current = false;
      harnessTerminalHandledRef.current = false;
      setAwaitingFinalizeSince(Date.now());
      live.stop();
      liveAssist.close();
      documentSections.close();
      preSummaryStream.close();
      toast.success('Recording stopped — final snapshot persisted');
      return true;
    } catch (error) {
      toast.error(errorMessage(error, 'Could not stop recording'));
      return false;
    } finally {
      setCaptureBusy(false);
    }
  }

  // BUG-103 follow-up — a recording belongs to the identity that started it. Before "Stop acting" or a
  // persona switch swaps the bearer, stop it as that identity; afterwards, drop the consultation so
  // nothing keeps reading it as the new one. Refs keep the registration stable across renders.
  const identityGuardRef = useRef({ isRecording, handleStop, selectConsultation });
  useEffect(() => {
    identityGuardRef.current = { isRecording, handleStop, selectConsultation };
  });
  useEffect(
    () =>
      registerIdentitySwitchGuard({
        beforeSwitch: async () => (identityGuardRef.current.isRecording ? identityGuardRef.current.handleStop() : true),
        // Synchronous, so the consultation queries are disabled before the switch refetches the cache.
        afterSwitch: () => flushSync(() => identityGuardRef.current.selectConsultation(null)),
      }),
    [],
  );

  async function handleSwitchToFallback() {
    try {
      await audio.switchToFallback();
      toast.success('Switching to the fallback transcription provider');
    } catch (error) {
      toast.error(errorMessage(error, 'Could not switch to the fallback provider'));
    }
  }

  // D-17 — the add-details-during-consultation affordance. Errors surface through the
  // control's own toast (AddDetailControl); rethrow so it can show pending state correctly.
  async function handleAddDetail(content: string) {
    await context.addCaseNote(content);
  }

  // records a clinician's acceptance for promotion over the raw transcript. Keyed by
  // proposalId ( rule 3) — the same envelope re-delivered after a retry must not
  // double the accumulator.
  function handleProposalAccepted(proposal: CorrectionProposal) {
    setAcceptedProposals((current) => (current.some((p) => p.proposalId === proposal.proposalId) ? current : [...current, proposal]));
  }

  const summaryJob = useSummaryJobProgress(summaryJobId, {
    onTerminal: (job) => {
      setSummaryJobId(null);
      if (consultationId) refreshPersonalization(consultationId);
      // TASK-1050: a guardrail outcome is shown in the note column (block) or the modal (warning),
      // not as the generic failure toast.
      if (guardrail.handleJobTerminal(job)) return;
      const status = job.status.toUpperCase();
      if (status === 'COMPLETED') toast.success('Note generated');
      else if (status === 'CANCELLED') toast.success('Note generation cancelled');
      else toast.error(job.errorMessage || 'Note generation failed');
    },
  });

  function refreshPersonalization(id: string) {
    void queryClient.invalidateQueries({ queryKey: playgroundConsultationKeys.personalization(id) });
  }

  function handleGenerate() {
    if (!consultation) return;
    // TASK-891 OD-5 — no more `dnaStyleId`: the writing style is chosen by tier (doctor, department
    // house style, hospital style) and reported as provenance beside the note.
    //
    // TASK-1102 — the template pick rides the request: a slug sets the sticky choice, `null` clears it.
    const body = templateChoice === undefined ? undefined : { documentTemplateSlug: templateChoice };
    summaryAsync.mutate(
      { consultationId: consultation.id, body },
      {
        onSuccess: (job) => {
          setSummaryJobId(job.jobId);
          setTemplateChoice(undefined);
          refreshPersonalization(consultation.id);
        },
        onError: (error) => {
          if (guardrail.handleError(error)) return;
          const code = personalizationErrorCode(error);
          if (code === 'TEMPLATE_CHOICE_NOT_ALLOWED') {
            setChoiceNotAllowed(true);
            setTemplateChoice(undefined);
            toast.error('Only the consultation\u2019s doctor can choose its note template.');
            return;
          }
          if (code === 'CONSULTATION_APPROVED') {
            toast.error('This consultation is signed, so its note can no longer be regenerated.');
            return;
          }
          if (code === 'TEMPLATE_NOT_SELECTABLE') {
            toast.error('That template is no longer available for this consultation. Pick another.');
            refreshPersonalization(consultation.id);
            return;
          }
          toast.error(errorMessage(error, 'Note generation failed'));
        },
      },
    );
  }

  function handleCancelGenerate() {
    if (!summaryJobId) return;
    cancelSummaryJob.mutate(summaryJobId, {
      onError: (error) => toast.error(cancelGenerationErrorMessage(error)),
    });
  }

  function handleApprove({
    overrideSafetyFlag,
    acknowledgeGuardrailNotices,
    resolveHold,
  }: {
    overrideSafetyFlag: boolean;
    acknowledgeGuardrailNotices?: boolean;
    resolveHold?: GuardrailHoldResolution;
  }) {
    if (!consultation || !draft.data?.id) return;
    // TASK-1050 §9.8.3: one action — the confirm step showed the outstanding warnings, and the server
    // acknowledges every one of them inside the approve transaction. Warnings never block signing.
    approve.mutate(
      // OD-24: an inbound hold is resolved inside the same approve transaction (`resolveHold`).
      { overrideSafetyFlag, acknowledgeGuardrailNotices, ...(resolveHold ? { resolveHold } : {}) },
      {
        onSuccess: (result) => {
          setApproved(true);
          const acknowledged = result?.acknowledgedNotices?.length ?? 0;
          toast.success(
            acknowledged > 0 ? `Note signed; ${acknowledged} safety ${acknowledged === 1 ? 'warning' : 'warnings'} acknowledged` : 'Note signed',
          );
          void guardrail.refetch();
        },
        onError: (error) => {
          if (guardrail.handleError(error)) {
            toast.error('A guardrail hold is open. Resolve it before signing.');
            return;
          }
          toast.error(errorMessage(error, 'Could not sign the note'));
        },
      },
    );
  }

  // R4/OD-5 — the clinician's checkpoint over one section.
  function handleConfirmSection(documentKey: string, sectionKey: string) {
    if (!consultationId) return;
    confirmSection.mutate(
      { consultationId, documentKey, sectionKey },
      {
        onSuccess: () => toast.success('Section confirmed'),
        onError: (error) => toast.error(confirmSectionErrorMessage(error)),
      },
    );
  }

  // W1/R5 — the clinician's editing buffer over the persisted draft. The
  // two-writer policy lives in the hook (see its docblock); this only supplies
  // the transport: an If-Match PATCH, and a fresh read for the 412 comparison.
  const editableDraft = useMemo<EditableDraft | null>(
    () => (draft.data ? { id: draft.data.id, content: draft.data.content, version: draft.data.version } : null),
    [draft.data],
  );
  const noteEditor = useNoteEditor({
    draft: editableDraft,
    onSave: async ({ summaryId, content, expectedVersion }) => {
      const saved = await summaryEdit.mutateAsync({
        consultationId: consultationId as string,
        summaryId,
        body: { content, changeSource: 'doctor_edit', changeReason: 'Clinician edit' },
        expectedVersion,
      });
      toast.success('Note saved');
      return { id: saved.id, content: saved.content, version: saved.version };
    },
    // Deliberately NOT the cached query: a 412 means the cache is the stale
    // thing, so the comparison must come off the wire.
    onReload: async () => {
      if (!consultationId) return null;
      const latest = await getLatestSummary(consultationId);
      return latest ? { id: latest.id, content: latest.content, version: latest.version } : null;
    },
  });

  /**
   * TASK-1050 OD-24 — signing during a guardrail hold. An INBOUND safety hold may be resolved and signed
   * in one action (only its allowed resolutions). An OUTBOUND hold withheld the note: sign stays
   * disabled until the hold is resumed and the note regenerated; likewise the egress-redaction pause,
   * which is retried, and a block that arrived without a notice.
   */
  const approveResolutions = guardrail.blocking ? approveResolutionsFor(guardrail.blocking) : [];
  const approveHold = guardrail.blocking && approveResolutions.length > 0 ? { notice: guardrail.blocking, resolutions: approveResolutions } : null;
  const holdSignReason = guardrail.blocking
    ? isRedactionUnavailableNotice(guardrail.blocking)
      ? 'Processing is paused: retry it in the case note before signing.'
      : guardrail.blocking.direction === 'outbound'
        ? 'The note was withheld by a safety check. Resume the hold and regenerate the note before signing.'
        : 'Resolve the guardrail hold before signing.'
    : guardrail.errorBlock
      ? 'Resolve the guardrail hold before signing.'
      : null;

  // Harness owns drafting while a run is in flight — hide the manual generate action then
  // (avoids the generate-vs-auto-harness race). The terminal frame keeps its stages, so a finished
  // run must not count (BUG-009 OD-2).
  const harnessActive = !!progress.snapshot && (progress.snapshot.stages?.length ?? 0) > 0 && !progress.snapshot.closed;
  // A note generated on a signed or closed visit is discarded, so it is never offered (BUG-009).
  const canGenerate = !harnessActive && !isClosed && !approved;

  return (
    // `PlaygroundFrame` (TASK-1109) in `fill` mode (rule 11 §1): the resizable
    // 4-column group owns the remaining height and each column scrolls
    // internally, so nothing is nested inside a second scroll area.
    // `ScribeFooter` — already an IDE-style bottom bar — rides the pinned
    // `footer` slot. Board 50.1: the header action is the one sign control;
    // capture and generate stay in their columns.
    //
    // Rule 11 tabs contract: `Tabs` wraps the template, the list rides the `tabs` region and the panels
    // are its children. `contents` leaves no box, so from `md` the frame lays out exactly as before.
    <Tabs value={activeColumn} onValueChange={(next) => setActiveColumn(next as ScribeColumnId)} className="contents">
      <PlaygroundFrame
        contentMode="fill"
        title="Consultation Scribe"
        description="Capture a consultation, review the transcript and sign off the note"
        badges={
          <>
            {/* Board 50.1 — where the visit is, from its lifecycle status. */}
            <ScribeStepper status={consultation?.status} hasNote={!!draft.data} />
            {/* Which engine is actually writing this note. */}
            <GoverningWorkflowMeta workflow={governingWorkflow.workflow} isLoading={governingWorkflow.isLoading} hasConsultation={!!consultationId} />
          </>
        }
        actions={
          <SignAction
            hasNote={!!draft.data}
            isEditing={noteEditor.isEditing}
            safetyFlag={assurance.snapshot?.safetyFlag === true}
            onApprove={handleApprove}
            approvePending={approve.isPending}
            approved={approved}
            approveWarnings={guardrail.outstandingWarnings}
            approveHold={approveHold}
            approveDisabledReason={approveHold ? null : holdSignReason}
          />
        }
        footer={
          <ScribeFooter
            languageModes={languageModes.modes}
            selectedLanguageMode={languageMode}
            onLanguageModeChange={setLanguageMode}
            languageModesLoading={languageModes.isLoading}
            metrics={{
              tokensPerSecond: metrics.tokensPerSecond,
              latencyP95Ms: metrics.latencyP95Ms,
              uplinkBitsPerSecond: audio.uplinkBitrate || null,
            }}
          />
        }
        tabs={
          layout.isReady && singleColumn ? (
            <TabsList variant="line" aria-label="Workspace column" className="w-full gap-0 pointer-coarse:h-11!">
              {SCRIBE_COLUMNS.map(({ id, label }) => (
                <TabsTrigger key={id} value={id} className="px-1.5">
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          ) : undefined
        }
      >
        {layout.isReady ? (
          singleColumn ? (
            <div className="bg-card min-h-0 flex-1 overflow-hidden rounded-xl border">
              {SCRIBE_COLUMNS.map(({ id }) => (
                // `forceMount` keeps the panel and `hidden` takes it out of the tab order and the a11y tree.
                <TabsContent key={id} value={id} forceMount hidden={activeColumn !== id} className="h-full min-h-0">
                  <ColumnSlot host={columnHosts[id]} />
                </TabsContent>
              ))}
            </div>
          ) : (
            <ResizablePanelGroup
              orientation="horizontal"
              defaultLayout={{ consultations: layout.sizes[0], live: layout.sizes[1], note: layout.sizes[2], attention: layout.sizes[3] }}
              onLayoutChanged={(next, meta) => {
                if (!meta.isUserInteraction) return;
                const sizes = [next.consultations, next.live, next.note, next.attention];
                if (sizes.every((size) => typeof size === 'number' && Number.isFinite(size))) layout.persist(sizes);
              }}
              className="bg-card min-h-0 flex-1 overflow-hidden rounded-xl border"
            >
              <ResizablePanel id="consultations" defaultSize={layout.sizes[0]} minSize={16} className="min-w-0">
                <ColumnSlot host={columnHosts.consultations} />
              </ResizablePanel>
              <ResizableHandle withHandle />
              <ResizablePanel id="live" defaultSize={layout.sizes[1]} minSize={22} className="min-w-0">
                <ColumnSlot host={columnHosts.live} />
              </ResizablePanel>
              <ResizableHandle withHandle />
              <ResizablePanel id="note" defaultSize={layout.sizes[2]} minSize={22} className="min-w-0">
                <ColumnSlot host={columnHosts.note} />
              </ResizablePanel>
              <ResizableHandle withHandle />
              <ResizablePanel id="attention" defaultSize={layout.sizes[3]} minSize={16} className="min-w-0">
                <ColumnSlot host={columnHosts.attention} />
              </ResizablePanel>
            </ResizablePanelGroup>
          )
        ) : (
          <div className="min-h-0 flex-1">
            <ConsultationDemoSkeleton />
          </div>
        )}

        {/* TASK-1142 AC-7: the columns themselves, one fixed spot in the tree whichever layout holds them. */}
        {layout.isReady ? (
          <>
            {createPortal(
              <ConsultationsColumn
                rows={rows}
                // While the SDK is still initializing the query is disabled, so
                // TanStack reports isLoading=false — the column must still read as
                // LOADING, never as an (untrue) empty list.
                isLoading={!sdkReady || listQuery.isLoading}
                error={listError}
                selectedId={consultationId}
                onSelect={handleSelect}
                onOpenPatient={handleOpenPatient}
                activeIsRecording={isRecording}
                departments={departments.data ?? []}
                // P-4: the catalog's loading/failed states reach the column so
                // it can EXPLAIN them, instead of collapsing all three into the
                // same silent blank.
                departmentsLoading={departments.isLoading}
                departmentsError={departments.isError}
                selectedDepartmentId={effectiveDepartmentId}
                // A workflow belongs to a department's set: changing the department drops the pick.
                onDepartmentChange={(next) => {
                  setDepartmentId(next);
                  setWorkflowChoice('');
                }}
                // The workflow the clinician picks at open. Tri-state by design: `null` reaches
                // the column as "could not read", as "none published" (rule 11 §5).
                workflows={selectableWorkflows.workflows}
                workflowsLoading={selectableWorkflows.isLoading}
                selectedWorkflowSlug={workflowChoice}
                onWorkflowChange={setWorkflowChoice}
                // TASK-932 §3.7 — the note's language, derived from the same catalogue the STT
                // picker reads. Empty stays the default: undeclared is not English.
                summaryLanguages={summaryLanguages}
                selectedSummaryLanguage={summaryLanguage}
                onSummaryLanguageChange={setSummaryLanguage}
              />,
              columnHosts.consultations,
            )}
            {createPortal(
              <LiveSessionColumn
                hasConsultation={!!consultation}
                isRecording={isRecording}
                isCapturing={audio.isCapturing}
                captureBusy={captureBusy}
                canRecord={!!consultation && !isClosed}
                level={audio.level}
                segments={audio.transcriptSegments as SdkTranscriptSegment[]}
                interim={audio.currentTranscript}
                onStart={handleStart}
                onStop={handleStop}
                reviewTranscriptText={transcriptText}
                reviewHighlight={reviewHighlight}
                sttConnectionState={audio.sttConnectionState}
                onFallback={audio.activePipeline?.isFallback ?? false}
                onSwitchToFallback={handleSwitchToFallback}
                consentBlockedReason={consentBlockedReason}
                onRecordConsent={() => setConsentDialogOpen(true)}
                onAddDetail={handleAddDetail}
              />,
              columnHosts.live,
            )}
            {createPortal(
              <CaseNoteColumn
                hasConsultation={!!consultation}
                isRecording={isRecording}
                live={liveSnapshot}
                liveStatus={live.status}
                liveError={live.error?.message ?? null}
                draft={draft.data ?? null}
                draftLoading={draft.isLoading}
                progress={progress.snapshot}
                assurance={assurance.snapshot}
                onGenerate={canGenerate ? handleGenerate : null}
                generatePending={summaryAsync.isPending || (!!summaryJobId && !summaryJob.isTerminal)}
                generateStatus={summaryJob.job?.currentStep ?? null}
                onCancelGenerate={summaryJobId ? handleCancelGenerate : null}
                approved={approved}
                guardrailBadge={
                  <ConsultationGuardrailBadge held={!!guardrail.blocking || !!guardrail.errorBlock} warnings={guardrail.liveWarnings.length} />
                }
                editor={noteEditor}
                loopActivity={loop.feed}
                namedEntities={namedEntities.data ?? null}
                coverage={coverage.data ?? null}
                criticalTermFlags={criticalTermFlags.data ?? null}
                documentSections={documentSections.documents}
                onConfirmSection={handleConfirmSection}
                confirmSectionPending={confirmSection.isPending}
                preSummary={preSummaryStream.preSummary}
                isRevisit={Boolean(consultation?.parentConsultationId)}
                personalizationSlot={
                  <NotePersonalizationPanel
                    consultationId={consultationId}
                    status={consultation?.status}
                    approved={approved || normalizeScribeStatus(consultation?.status)?.status === 'APPROVED'}
                    departments={departmentList}
                    templateChoice={templateChoice}
                    onTemplateChoiceChange={setTemplateChoice}
                    choiceNotAllowed={choiceNotAllowed}
                  />
                }
              />,
              columnHosts.note,
            )}
            {createPortal(
              <NeedsAttentionColumn
                hasConsultation={!!consultation}
                hasNote={!!draft.data}
                noteText={draft.data?.content ?? ''}
                approved={approved}
                guardrailSlot={
                  <ConsultationGuardrailSlot
                    blocking={guardrail.blocking}
                    errorBlock={guardrail.errorBlock}
                    liveWarnings={guardrail.liveWarnings}
                    onResume={guardrail.resume}
                    resumePending={guardrail.resumePending}
                    pendingResolution={guardrail.pendingResolution}
                  />
                }
                editor={noteEditor}
                correctionProposals={liveAssist.corrections}
                onProposalAccepted={handleProposalAccepted}
                onCorrectionsStale={liveAssist.reopen}
                suggestions={liveAssist.suggestions}
                suggestionsNodeType={liveAssist.suggestionsNodeType ?? undefined}
                citedSegments={citedSegments}
                transcriptText={transcriptText}
                selectedCitationId={selectedCitationId}
                onSelectCitation={(segment) => setSelectedCitationId(segment.id)}
              />,
              columnHosts.attention,
            )}
          </>
        ) : null}

        {/*
 Point-of-care consent capture. The patient is fixed to the
            open consultation and the purpose to the one recording needs, so the
            clinician confirms an attestation rather than filling a form. 
  */}
        {/* TASK-1050 OD-15 — the ONE guardrail modal: a warning on the final note. */}
        <GuardrailWarningDialog
          open={guardrail.dialog.open}
          onOpenChange={guardrail.dialog.onOpenChange}
          notices={guardrail.dialog.notices}
          onAcknowledge={guardrail.dialog.onAcknowledge}
          pending={guardrail.dialog.pending}
        />
        <RecordConsentDialog
          open={consentDialogOpen}
          onOpenChange={setConsentDialogOpen}
          patientId={consultation?.patientId}
          defaultPurpose="AI_DOCUMENTATION"
          onRecorded={() => void consentQuery.refetch()}
        />
      </PlaygroundFrame>
    </Tabs>
  );
}
