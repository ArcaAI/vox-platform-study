'use client';

/**
 * Column 2 of the Consultation Scribe workspace: the live
 * session. A recording bar (REC pill + elapsed timer + level-driven waveform +
 * start/stop) over the canonical `LiveTranscript` composite fed straight from
 * the SDK (`audio.transcriptSegments` + `audio.currentTranscript`).
 *
 * The waveform renders a rolling buffer of the SDK's `audio.level` — one
 * amplitude source of truth (no second `getUserMedia`). `audio.level` is now
 * live: the SDK samples an AnalyserNode on the capture graph, so the
 * bars track the mic input while recording.
 *
 * click-to-source review mode: `audio.transcriptSegments`
 * are the SDK's LIVE, in-browser STT segments (ephemeral, no relationship to
 * the persisted transcript's character offsets a citation resolves to). Once
 * a `reviewTranscriptText` prop is supplied (the persisted transcript,
 * post-recording) and capture is NOT active, this column renders that text
 * instead, highlighting + scrolling to `reviewHighlight` when the clinician
 * clicks a citation in the case-note column's evidence panel. Absent
 * `reviewTranscriptText`, behavior is unchanged (the live SDK view).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { IconArrowsExchange, IconMicrophone, IconPlayerPlay, IconPlayerStop, IconShieldLock } from '@tabler/icons-react';
import { LiveTranscript, type LiveTranscriptSegment } from '@arcaai/ui';
import { Waveform } from '@arcaai/ui/components/elevenlabs/waveform';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { cn } from '@arcaai/ui';
import { EmptyState } from '@/shared/state/empty-state';
import { AddDetailControl } from './add-detail-control';

const WAVE_BARS = 80;
const WAVE_FLOOR = 0.08;
/** Shared flat idle waveform — rendered when capture is off (never mutated in place). */
const IDLE_WAVE: number[] = Array.from({ length: WAVE_BARS }, () => WAVE_FLOOR);

function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** SDK store segment → LiveTranscript segment (id from index — the store list is append-only). */
export interface SdkTranscriptSegment {
  text: string;
  startTime?: number;
  endTime?: number;
  isFinal?: boolean;
  speakerLabel?: string;
  confidence?: number;
  language?: string;
  words?: Array<{ word: string; start: number; end: number; confidence?: number | null }>;
}

export function toLiveTranscriptSegments(segments: readonly SdkTranscriptSegment[]): LiveTranscriptSegment[] {
  return segments.map((segment, index) => ({
    id: `seg-${index}`,
    text: segment.text,
    startTime: segment.startTime,
    endTime: segment.endTime,
    isFinal: segment.isFinal ?? true,
    speakerLabel: segment.speakerLabel,
    confidence: segment.confidence,
    language: segment.language,
    wordTimestamps: segment.words,
  }));
}

/** A character span to highlight within `reviewTranscriptText`. */
export interface TranscriptReviewHighlight {
  charStart: number;
  charEnd: number;
}

/** Persisted-transcript review pane: plain text, with an optional highlighted + auto-scrolled span. */
function TranscriptReview({ text, highlight }: { text: string; highlight: TranscriptReviewHighlight | null | undefined }) {
  const markRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (highlight) markRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    // `highlight` is memoized by the caller (stable reference unless the
    // cited span actually changes) — see consultation-demo-screen.tsx.
  }, [highlight]);

  const valid = !!highlight && highlight.charStart >= 0 && highlight.charEnd <= text.length && highlight.charStart < highlight.charEnd;
  if (!valid) {
    return (
      <p className="text-sm leading-relaxed whitespace-pre-wrap" aria-label="Persisted transcript">
        {text}
      </p>
    );
  }

  const before = text.slice(0, highlight.charStart);
  const marked = text.slice(highlight.charStart, highlight.charEnd);
  const after = text.slice(highlight.charEnd);

  return (
    <p className="text-sm leading-relaxed whitespace-pre-wrap" aria-label="Persisted transcript">
      {before}
      <mark ref={markRef} className="bg-primary/25 text-foreground rounded px-0.5">
        {marked}
      </mark>
      {after}
    </p>
  );
}

export interface LiveSessionColumnProps {
  hasConsultation: boolean;
  isRecording: boolean;
  /** Mic capture actually running (SDK `audio.isCapturing`). */
  isCapturing: boolean;
  captureBusy: boolean;
  canRecord: boolean;
  /** SDK `audio.level` (0–100). */
  level: number;
  segments: readonly SdkTranscriptSegment[];
  /** SDK `audio.currentTranscript` — the in-flight partial. */
  interim: string;
  onStart: () => void;
  onStop: () => void;
  /** Persisted transcript text — renders in place of the live SDK view while not capturing. */
  reviewTranscriptText?: string | null;
  /** The cited span to highlight + scroll to within `reviewTranscriptText`. */
  reviewHighlight?: TranscriptReviewHighlight | null;
  /** SDK `audio.sttConnectionState` — drives the reconnecting/error/switch banner. */
  sttConnectionState?: 'connected' | 'reconnecting' | 'switched_fallback' | 'error' | 'taken_over';
  /** True once the live session has switched to the tenant fallback pipeline (SDK `audio.activePipeline.isFallback`). */
  onFallback?: boolean;
  /** Request an on-the-fly switch to the tenant fallback pipeline (SDK `audio.switchToFallback`). */
  onSwitchToFallback?: () => void;
  /**
   * why recording is blocked on consent, or null when it is not.
   *
   * A CONVENIENCE gate, never the security boundary: `PatientConsentGuard`
   * remains authoritative and 403s regardless of what this column renders. It
   * is set only when the console has POSITIVELY established that no active
   * AI_DOCUMENTATION grant exists — never while the read is in flight and never
   * when it failed — so an unreadable consent register degrades to "let the
   * server decide", not to a locked-out clinician.
   */
  consentBlockedReason?: string | null;
  /** Opens the attestation dialog. Absent ⇒ the gate explains but offers no action. */
  onRecordConsent?: () => void;
  /**
   * D-17 — writes a clinician-entered detail via the SDK's `context.addCaseNote`.
   * Absent ⇒ the affordance does not render at all (mirrors `onSwitchToFallback`).
   */
  onAddDetail?: (content: string) => Promise<void>;
}

export function LiveSessionColumn({
  hasConsultation,
  isRecording,
  isCapturing,
  captureBusy,
  canRecord,
  level,
  segments,
  interim,
  onStart,
  onStop,
  reviewTranscriptText = null,
  reviewHighlight = null,
  sttConnectionState = 'connected',
  onFallback = false,
  onSwitchToFallback,
  consentBlockedReason = null,
  onRecordConsent,
  onAddDetail,
}: LiveSessionColumnProps) {
  // Rolling amplitude buffer + elapsed seconds. State is written ONLY inside
  // the interval callbacks (never synchronously in the effect body, and no
  // ref/clock reads during render); idle values are derived purely.
  const [wave, setWave] = useState<number[]>(IDLE_WAVE);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const levelRef = useRef(level);
  useEffect(() => {
    levelRef.current = level;
  }, [level]);

  useEffect(() => {
    if (!isCapturing) return;
    const startedAt = Date.now();
    const waveTimer = setInterval(() => {
      setWave((previous) => {
        const next = previous.slice(1);
        next.push(Math.max(WAVE_FLOOR, Math.min(1, levelRef.current / 100)));
        return next;
      });
    }, 80);
    const elapsedTimer = setInterval(() => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000)), 250);
    return () => {
      clearInterval(waveTimer);
      clearInterval(elapsedTimer);
    };
  }, [isCapturing]);

  const displayElapsed = isCapturing ? elapsedSeconds : 0;
  const displayWave = isCapturing ? wave : IDLE_WAVE;
  const transcriptSegments = useMemo(() => toLiveTranscriptSegments(segments), [segments]);

  return (
    <section aria-label="Live session" className="bg-background flex h-full min-h-0 flex-col">
      <div className="bg-card m-3 mb-1 flex shrink-0 items-center gap-3.5 rounded-xl border p-3">
        <div
          className={cn(
            'flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5',
            isRecording ? 'border-destructive/35 bg-destructive/10' : 'border-border bg-muted/50',
          )}
        >
          <span aria-hidden className={cn('size-2 rounded-full', isRecording ? 'bg-destructive animate-pulse' : 'bg-muted-foreground')} />
          <span className={cn('text-sm font-medium', isRecording ? 'text-destructive' : 'text-muted-foreground')}>
            {isRecording ? 'Recording' : 'Idle'}
          </span>
          <span className="font-mono text-sm font-medium" aria-label="Elapsed time">
            {formatElapsed(displayElapsed)}
          </span>
        </div>
        <div aria-hidden className="text-foreground min-w-0 flex-1">
          {/* No `active` prop: @arcaai/ui's Waveform declares `active?: boolean`
              but never consumes it, so it lands on the container <div> and React
              logs "Received `false` for a non-boolean attribute `active`". The
              idle/live distinction is already carried by `displayWave`. */}
          <Waveform data={displayWave} height={40} />
        </div>
        {/* D-17 — add-details-during-consultation. Available whenever a
            consultation is open, not gated on active capture: a clinician may
            want to add a detail before recording starts or between segments. */}
        {onAddDetail ? <AddDetailControl disabled={!hasConsultation} onAdd={onAddDetail} /> : null}
        {/* On-the-fly switch to the tenant fallback pipeline. */}
        {isCapturing && onSwitchToFallback && !onFallback ? (
          <Button variant="outline" onClick={onSwitchToFallback} disabled={captureBusy} className="shrink-0">
            <IconArrowsExchange aria-hidden />
            Use fallback
          </Button>
        ) : null}
        {isRecording ? (
          <Button variant="outline" onClick={onStop} disabled={captureBusy} className="border-destructive text-destructive shrink-0">
            {captureBusy ? <Spinner aria-hidden /> : <IconPlayerStop aria-hidden />}
            Stop
          </Button>
        ) : (
          <Button
            onClick={onStart}
            disabled={!canRecord || captureBusy || Boolean(consentBlockedReason)}
            aria-describedby={consentBlockedReason ? 'consent-gate' : undefined}
            className="shrink-0"
          >
            {captureBusy ? <Spinner aria-hidden /> : <IconPlayerPlay aria-hidden />}
            Start
          </Button>
        )}
      </div>
      {/*
 Consent gate. A disabled control must always carry a
          visible reason (rule 11 §5) — and here the reason is also the fix, so
          the banner carries the action rather than only explaining the block. 
*/}
      {consentBlockedReason ? (
        <div
          id="consent-gate"
          role="status"
          className="border-warning/35 bg-warning/10 mx-3 mb-1 flex shrink-0 items-start gap-2 rounded-lg border px-3 py-2 text-sm"
        >
          <IconShieldLock aria-hidden className="text-warning-strong mt-0.5 size-4 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <p>{consentBlockedReason}</p>
            {onRecordConsent ? (
              <Button size="sm" variant="outline" onClick={onRecordConsent} className="self-start">
                Record consent
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {/* Switch / connection banner: shown only off the nominal state. */}
      {onFallback || sttConnectionState === 'reconnecting' || sttConnectionState === 'error' || sttConnectionState === 'taken_over' ? (
        <div
          role="status"
          className={cn(
            'mx-3 mb-1 shrink-0 rounded-lg border px-3 py-1.5 text-sm font-medium',
            sttConnectionState === 'error' || sttConnectionState === 'taken_over'
              ? 'border-destructive/35 bg-destructive/10 text-destructive'
              : 'border-warning/35 bg-warning/10 text-warning-foreground',
          )}
        >
          {sttConnectionState === 'taken_over'
            ? 'Capture was taken over by another window or device. This window has stopped recording.'
            : sttConnectionState === 'error'
              ? 'Transcription connection lost — the session could not be recovered.'
              : sttConnectionState === 'reconnecting'
                ? 'Reconnecting transcription…'
                : 'Switched to the fallback transcription provider.'}
        </div>
      ) : null}

      {/* tabIndex 0 — WCAG 2.1.1/2.1.3: this pane scrolls but can hold no
          focusable child (empty state, or a plain transcript), so without a
          tab stop a keyboard user cannot scroll it. axe
          `scrollable-region-focusable`, impact serious. */}
      <div tabIndex={0} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {!hasConsultation ? (
          <EmptyState
            icon={IconMicrophone}
            title="No consultation selected"
            description="Pick a consultation on the left — or open a new one — to start a live session."
          />
        ) : reviewTranscriptText && !isCapturing ? (
          <TranscriptReview text={reviewTranscriptText} highlight={reviewHighlight} />
        ) : (
          // `LiveTranscript` groups adjacent same-speaker utterances into
          // flowing paragraphs by default (TASK-998) — no prop needed here
          // for that; override `paragraphGapSeconds` only if this session's
          // ASR vendor produces meaningfully different inter-utterance gaps
          // than the component's generic default.
          <LiveTranscript
            segments={transcriptSegments}
            interim={interim || undefined}
            isListening={isCapturing}
            showSpeakers
            showTimestamps
            autoScroll
            height="100%"
            aria-label="Live consultation transcript"
          />
        )}
      </div>
    </section>
  );
}
