'use client';

/**
 * TASK-1114 W2 — the SPEECH_TO_TEXT test panel (board `Agent-ASR`).
 *
 * Draft: `POST media` → `POST admin/agents/:id/test {mediaId, overrides}` → `{kind:'stt', jobId}`.
 * Live: `POST media` → `POST agents/:slug/transcriptions {mediaId, languageMode}`. Either way the
 * job is polled to a terminal state and then its admin detail is read (AC-14): segments, speakers,
 * words with confidence, language, servedBy. The transcript is PHI, so the detail is read MASKED
 * and only an explicit Reveal re-reads it with `reveal=true` (audited server-side). The language
 * override applies to this run only (OD-13) and is never written to the agent.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Progress } from '@arcaai/ui/components/shadcn/progress';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { fromTranscriptionJobDetail } from '@/shared/run-inspector';
import { cancelAgentTranscriptionJob, startAgentTranscription, TERMINAL_TRANSCRIPTION_STATUSES, uploadAgentTestMedia } from '../../api';
import { compactOverrides, runDraftTaskTest, type LanguageMode, type TranscriptionJobDetail } from './api';
import { useLanguageModes, useTranscriptionJobDetail, useTranscriptionJobPoll } from './hooks';
import { clock, duration, errorMessage, isAbort } from './lib/format';
import { Fact, Facts, TestOnlyFieldset } from './test-only';
import type { TaskTestPanelProps } from './types';
import { usePanelWiring } from './use-panel-wiring';

/** Words below this confidence are marked in the transcript (a display aid, not a model setting). */
const LOW_CONFIDENCE = 0.6;
const SPEAKER_TONES = ['bg-chart-1/60', 'bg-chart-2/60', 'bg-chart-3/60', 'bg-chart-4/60', 'bg-chart-5/60'];

type Segment = NonNullable<TranscriptionJobDetail['segments']>[number];

function agentLanguageMode(parameters: Record<string, unknown> | null): string | null {
  const decoding = parameters?.decoding as Record<string, unknown> | undefined;
  const mode = decoding?.languageMode;
  return typeof mode === 'string' && mode ? mode : null;
}

function modeLabel(modes: readonly LanguageMode[], id: string | null): string {
  if (!id) return 'Model default';
  return modes.find((mode) => mode.id === id)?.label ?? id;
}

/** `SPEAKER_00` → "Speaker 1", numbered by first appearance. */
function speakerNames(segments: readonly Segment[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const segment of segments) {
    if (segment.speakerId && !names.has(segment.speakerId)) names.set(segment.speakerId, `Speaker ${names.size + 1}`);
  }
  return names;
}

/** Peak amplitudes for the waveform, when the browser can decode the file (decorative only). */
function usePeaks(file: File | null, bins = 160): number[] | null {
  const [decoded, setDecoded] = useState<{ file: File; peaks: number[] } | null>(null);
  useEffect(() => {
    const Context = typeof window !== 'undefined' ? window.AudioContext : undefined;
    if (!file || !Context || typeof file.arrayBuffer !== 'function') return;
    let cancelled = false;
    const context = new Context();
    file
      .arrayBuffer()
      .then((buffer) => context.decodeAudioData(buffer))
      .then((audio) => {
        const data = audio.getChannelData(0);
        const size = Math.max(1, Math.floor(data.length / bins));
        const out: number[] = [];
        for (let bin = 0; bin < bins; bin += 1) {
          let max = 0;
          for (let i = bin * size; i < Math.min(data.length, (bin + 1) * size); i += 1) max = Math.max(max, Math.abs(data[i] ?? 0));
          out.push(max);
        }
        if (!cancelled) setDecoded({ file, peaks: out });
      })
      .catch(() => undefined)
      .finally(() => void context.close().catch(() => undefined));
    return () => {
      cancelled = true;
    };
  }, [file, bins]);
  return decoded && decoded.file === file ? decoded.peaks : null;
}

function Waveform({
  segments,
  totalSeconds,
  speakers,
  peaks,
  selected,
  onSelect,
}: {
  segments: readonly Segment[];
  totalSeconds: number;
  speakers: Map<string, string>;
  peaks: number[] | null;
  selected: number | null;
  onSelect: (index: number) => void;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusable = selected ?? 0;
  const tones = [...speakers.keys()];

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = segments.length - 1;
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? Math.min(last, index + 1)
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? Math.max(0, index - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    refs.current[next]?.focus();
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="group"
        aria-label="Audio segments"
        aria-describedby="asr-waveform-hint"
        className="bg-muted/40 relative h-16 w-full overflow-hidden rounded-md border"
      >
        {peaks ? (
          <svg
            aria-hidden
            viewBox={`0 0 ${peaks.length} 100`}
            preserveAspectRatio="none"
            className="text-muted-foreground/50 absolute inset-0 h-full w-full"
          >
            {peaks.map((peak, i) => (
              <rect key={i} x={i + 0.15} width={0.7} y={50 - peak * 48} height={Math.max(1, peak * 96)} fill="currentColor" />
            ))}
          </svg>
        ) : null}
        {segments.map((segment, index) => {
          const left = totalSeconds > 0 ? (segment.start / totalSeconds) * 100 : 0;
          const width = totalSeconds > 0 ? Math.max(0.5, ((segment.end - segment.start) / totalSeconds) * 100) : 100 / segments.length;
          const speaker = segment.speakerId ? (speakers.get(segment.speakerId) ?? 'Speaker') : 'Unattributed';
          const tone = SPEAKER_TONES[Math.max(0, tones.indexOf(segment.speakerId ?? '')) % SPEAKER_TONES.length];
          return (
            <button
              key={`${segment.start}-${index}`}
              ref={(node) => {
                refs.current[index] = node;
              }}
              type="button"
              tabIndex={index === focusable ? 0 : -1}
              aria-pressed={selected === index}
              aria-label={`${speaker}, ${clock(segment.start)} to ${clock(segment.end)}`}
              onKeyDown={(event) => onKeyDown(event, index)}
              onClick={() => onSelect(index)}
              style={{ left: `${left}%`, width: `${width}%` }}
              className={`${tone} focus-visible:ring-ring absolute inset-y-1 rounded-sm opacity-70 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 aria-pressed:opacity-100 aria-pressed:ring-2 aria-pressed:ring-foreground`}
            />
          );
        })}
      </div>
      <p id="asr-waveform-hint" className="text-muted-foreground text-xs">
        Each region is a segment. Arrow keys move between segments; Enter jumps the player there.
        {speakers.size ? ` ${[...speakers.values()].join(', ')}.` : ''}
      </p>
    </div>
  );
}

function SegmentText({ segment }: { segment: Segment }) {
  if (segment.text === null) return <span className="text-muted-foreground italic">Masked</span>;
  if (!segment.words?.length) return <span>{segment.text}</span>;
  return (
    <span>
      {segment.words.map((word, index) => {
        const low = typeof word.confidence === 'number' && word.confidence < LOW_CONFIDENCE;
        return (
          <span key={`${word.start}-${index}`}>
            {index > 0 ? ' ' : ''}
            {low ? (
              <>
                <span className="decoration-destructive underline decoration-dotted decoration-2 underline-offset-4">{word.word}</span>
                <span className="sr-only"> (low confidence {word.confidence!.toFixed(2)})</span>
              </>
            ) : (
              <span>{word.word}</span>
            )}
          </span>
        );
      })}
    </span>
  );
}

export function AsrPanel(props: TaskTestPanelProps) {
  const { agent, target, onTrace } = props;
  const ids = useId();
  const isDraft = target === 'draft';
  const [file, setFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  function chooseFile(next: File | null) {
    setFile(next);
    setAudioUrl((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return next && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(next) : null;
    });
  }
  const [languageMode, setLanguageMode] = useState('');
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'starting'>('idle');
  const [jobId, setJobId] = useState<string | null>(null);
  const [reveal, setReveal] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const modes = useLanguageModes(isDraft ? null : agent.slug);
  const job = useTranscriptionJobPoll(jobId);
  const jobStatus = job.data?.status ?? null;
  const settled = !!jobStatus && TERMINAL_TRANSCRIPTION_STATUSES.includes(jobStatus);
  const detail = useTranscriptionJobDetail(jobId, settled, reveal);
  const peaks = usePeaks(file);

  useEffect(() => () => controller.current?.abort(), []);

  // The inspector gets the job as a trace once its detail is known (masked text stays masked).
  // (`placeholderData` keeps the previous view during Reveal/Hide — never another job's.)
  const data = detail.data && detail.data.jobId === jobId ? detail.data : undefined;
  useEffect(() => {
    if (data) onTrace(fromTranscriptionJobDetail(data));
  }, [data, onTrace]);

  const running = phase !== 'idle' || (!!jobId && !settled);

  async function run() {
    if (!file) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setError(null);
    setJobId(null);
    setReveal(false);
    setSelected(null);
    onTrace(null);
    const overrides = compactOverrides({ languageMode });
    try {
      setPhase('uploading');
      const media = await uploadAgentTestMedia(file, current.signal);
      setPhase('starting');
      if (isDraft) {
        const answer = await runDraftTaskTest(agent.id, { mediaId: media.mediaId, ...(overrides ? { overrides } : {}) }, current.signal);
        if (answer.kind !== 'stt') throw new Error('The draft test returned a result for another task.');
        setJobId(answer.jobId);
      } else {
        const started = await startAgentTranscription(agent.slug, {
          mediaId: media.mediaId,
          ...(overrides?.languageMode ? { languageMode: overrides.languageMode } : {}),
        });
        setJobId(started.id);
      }
    } catch (failure) {
      if (!isAbort(failure)) setError(errorMessage(failure));
    } finally {
      if (controller.current === current) setPhase('idle');
    }
  }

  async function stop() {
    controller.current?.abort();
    setPhase('idle');
    if (!jobId || settled) return;
    try {
      await cancelAgentTranscriptionJob(jobId);
      await job.refetch();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  usePanelWiring(props, { canRun: !!file, running, run: () => void run(), stop: () => void stop() });

  function select(index: number) {
    setSelected(index);
    const segment = data?.segments?.[index];
    if (segment && audioRef.current) {
      try {
        audioRef.current.currentTime = segment.start;
      } catch {
        // a player without a loaded source cannot seek; the selection still shows
      }
    }
  }

  const segments = useMemo(() => data?.segments ?? [], [data]);
  const speakers = useMemo(() => speakerNames(segments), [segments]);
  const totalSeconds = data?.audio?.durationSeconds ?? segments.at(-1)?.end ?? 0;
  const lowConfidence = useMemo(
    () =>
      segments.reduce(
        (sum, segment) => sum + (segment.words ?? []).filter((w) => typeof w.confidence === 'number' && w.confidence < LOW_CONFIDENCE).length,
        0,
      ),
    [segments],
  );
  const catalogue = modes.data ?? [];
  const ownMode = agentLanguageMode(agent.parameters);

  const status =
    phase === 'uploading'
      ? 'Uploading the audio.'
      : phase === 'starting'
        ? 'Starting the transcription.'
        : jobStatus === 'COMPLETED'
          ? 'Transcription finished.'
          : jobStatus === 'CANCELLED'
            ? 'Stopped.'
            : jobStatus === 'FAILED' || jobStatus === 'DEAD'
              ? 'The transcription failed.'
              : jobId
                ? 'Transcribing.'
                : '';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-file`}>Test audio</Label>
        <Input
          id={`${ids}-file`}
          type="file"
          accept="audio/*"
          aria-describedby={`${ids}-file-hint`}
          onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
        />
        <p id={`${ids}-file-hint`} className="text-muted-foreground text-xs">
          {file ? `${file.name} · ${(file.size / 1024).toFixed(0)} KB. ` : ''}A recording (wav, mp3, m4a, ogg, flac, webm), stored in the
          tenant&apos;s audio bucket like any upload.
        </p>
      </div>

      <TestOnlyFieldset title="Language" note="Applies to this run only and is not saved to the agent.">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-language`}>Spoken language</Label>
          <NativeSelect id={`${ids}-language`} value={languageMode} onChange={(event) => setLanguageMode(event.target.value)}>
            <NativeSelectOption value="">Agent&apos;s own — {modeLabel(catalogue, ownMode)}</NativeSelectOption>
            {catalogue.map((mode) => (
              <NativeSelectOption key={mode.id} value={mode.id}>
                {mode.label}
                {mode.effective === 'degraded' ? ' (limited)' : mode.effective === 'unsupported' ? ' (not supported by this agent)' : ''}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </TestOnlyFieldset>

      {audioUrl ? <audio ref={audioRef} controls preload="metadata" src={audioUrl} aria-label="Test audio player" className="w-full" /> : null}

      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {jobStatus === 'FAILED' || jobStatus === 'DEAD' ? (
        <p role="alert" className="text-destructive text-sm">
          {job.data?.errorMessage ?? 'The speech service could not transcribe this recording.'}
        </p>
      ) : null}

      {running ? (
        <div className="flex flex-col gap-2">
          <Progress value={job.data?.progress ?? 0} aria-label="Transcription progress" />
          <span className="text-muted-foreground text-xs">
            {!jobId ? status : jobStatus === 'QUEUED' || !jobStatus ? 'Queued' : `Transcribing — ${job.data?.progress ?? 0}%`}
          </span>
          <Skeleton aria-hidden className="h-16 w-full" />
          <Skeleton aria-hidden className="h-32 w-full" />
        </div>
      ) : null}
      {settled && detail.isPending ? <Skeleton aria-hidden className="h-32 w-full" /> : null}

      {data ? (
        <>
          <Facts label="Transcription facts">
            <Fact
              label="Language"
              value={
                data.language
                  ? `${modeLabel(catalogue, data.language.code)}${typeof data.language.probability === 'number' ? ` · detected ${data.language.probability.toFixed(2)}` : ''}`
                  : '—'
              }
            />
            <Fact label="Words" value={data.wordCount?.toLocaleString() ?? '—'} />
            <Fact
              label="Low confidence"
              value={data.masked ? 'Reveal to see' : `${lowConfidence} low-confidence ${lowConfidence === 1 ? 'word' : 'words'}`}
            />
            <Fact label="Audio" value={typeof data.audio?.durationSeconds === 'number' ? clock(data.audio.durationSeconds) : '—'} />
            <Fact label="Processing" value={duration(data.processingMs)} />
            <Fact label="Queue wait" value={duration(data.queueWaitMs)} />
            <Fact
              label="Served by"
              value={
                data.servedBy
                  ? `${data.servedBy.source === 'fallback' ? `Fallback ${data.servedBy.chainIndex}` : 'Primary'} · ${data.servedBy.provider ?? data.servedBy.engine ?? '—'}`
                  : '—'
              }
            />
          </Facts>

          {data.payload !== 'present' ? (
            <p className="text-muted-foreground text-sm">
              {data.payload === 'expired' ? 'The transcript has expired from storage; only the job facts remain.' : 'This job stored no transcript.'}
            </p>
          ) : null}

          {segments.length ? (
            <Waveform segments={segments} totalSeconds={totalSeconds} speakers={speakers} peaks={peaks} selected={selected} onSelect={select} />
          ) : null}

          <section aria-labelledby={`${ids}-transcript`} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id={`${ids}-transcript`} className="text-sm font-semibold">
                Transcript
              </h3>
              {data.payload === 'present' ? (
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground text-xs">
                    {reveal ? 'Shown unmasked.' : 'Masked — patient speech is PHI.'} Revealing is recorded in the audit log.
                  </span>
                  <Button type="button" size="sm" variant="outline" disabled={detail.isFetching} onClick={() => setReveal((value) => !value)}>
                    {reveal ? 'Hide transcript' : 'Reveal transcript'}
                  </Button>
                </div>
              ) : null}
            </div>
            {segments.length ? (
              <ol aria-label="Transcript" className="flex max-h-96 flex-col gap-1 overflow-y-auto">
                {segments.map((segment, index) => (
                  <li
                    key={`${segment.start}-${index}`}
                    aria-current={selected === index ? 'true' : undefined}
                    className="aria-[current=true]:bg-accent grid grid-cols-[auto_auto_1fr] items-baseline gap-3 rounded-md px-2 py-1.5 text-sm"
                  >
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-auto px-1 py-0 font-mono text-xs tabular-nums"
                      aria-label={`Jump to ${clock(segment.start)}`}
                      onClick={() => select(index)}
                    >
                      {clock(segment.start)}
                    </Button>
                    <span className="text-muted-foreground text-xs font-medium">
                      {segment.speakerId ? (speakers.get(segment.speakerId) ?? 'Speaker') : '—'}
                    </span>
                    <SegmentText segment={segment} />
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-muted-foreground text-sm">
                {jobStatus === 'COMPLETED' ? 'No speech was recognised in this recording.' : 'No transcript.'}
              </p>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
