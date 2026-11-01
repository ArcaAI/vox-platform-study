'use client';

/**
 * TASK-1114 W2 — the TEXT_TO_SPEECH test panel (board `Agent-TTS`).
 *
 * Draft: `POST admin/agents/:id/test {input:{text|ssml}, overrides:{voice,speed}}` → `{kind:'tts', …}`.
 * Live: `POST agents/:slug/speech {delivery:'blob'}` — the published route takes `text`/`ssml` only,
 * so the overrides are a draft-test feature (OD-13) and are disabled on the live version. Both
 * answer a stored blob with its telemetry (AC-15), so every take keeps a player and its metrics and
 * takes can be compared side by side. Nothing here is ever written to the agent.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { fromTtsBlob, type TtsBlobMetrics } from '@/shared/run-inspector';
import { compactOverrides, runDraftTaskTest, synthesizeSpeechBlob, type SpeechBlob } from './api';
import { duration, errorMessage, isAbort } from './lib/format';
import { checkSsml } from './lib/ssml';
import { Fact, Facts, TestOnlyFieldset } from './test-only';
import type { TaskTestPanelProps } from './types';
import { usePanelWiring } from './use-panel-wiring';

type InputMode = 'text' | 'ssml';

interface Take {
  n: number;
  blob: SpeechBlob;
  startedAt: number;
  mode: InputMode;
  characters: number;
  voice: string | null;
  speed: number | null;
}

const SPEED_MIN = 0.25;
const SPEED_MAX = 4;

function agentParam<T extends 'string' | 'number'>(parameters: Record<string, unknown> | null, key: string, type: T) {
  const value = parameters?.[key];
  return (typeof value === type ? value : null) as (T extends 'string' ? string : number) | null;
}

function traceOf(take: Take) {
  return fromTtsBlob(
    { ...take.blob, sampleRate: take.blob.sampleRate ?? undefined, durationMs: take.blob.durationMs ?? undefined },
    { runId: take.blob.mediaId, startedAt: take.startedAt },
  );
}

function TakeMetrics({ metrics, blob }: { metrics: TtsBlobMetrics; blob: SpeechBlob }) {
  const audioSeconds = metrics.audioSeconds ?? (blob.durationMs !== null ? blob.durationMs / 1000 : undefined);
  const sampleRate = metrics.sampleRate ?? blob.sampleRate;
  return (
    <Facts label="Take metrics">
      <Fact label="First audio" value={duration(metrics.ttfaMs)} />
      <Fact label="Synthesis" value={duration(metrics.synthesisMs)} />
      <Fact label="Audio length" value={audioSeconds !== undefined ? `${audioSeconds.toFixed(1)} s` : '—'} />
      <Fact label="Characters" value={metrics.characters?.toLocaleString() ?? '—'} />
      <Fact
        label="Format"
        value={`${(metrics.format ?? blob.format ?? '—').toUpperCase()}${sampleRate ? ` · ${sampleRate.toLocaleString()} Hz` : ''}`}
      />
      <Fact label="Device" value={metrics.device || '—'} />
      <Fact label="Provider · model" value={[metrics.provider, metrics.model].filter(Boolean).join(' · ') || '—'} />
    </Facts>
  );
}

export function TtsPanel(props: TaskTestPanelProps) {
  const { agent, target, onTrace } = props;
  const ids = useId();
  const isDraft = target === 'draft';
  const agentVoice = agentParam(agent.parameters, 'voice', 'string');
  const agentSpeed = agentParam(agent.parameters, 'speed', 'number');

  const [mode, setMode] = useState<InputMode>('text');
  const [source, setSource] = useState('');
  const [voice, setVoice] = useState('');
  const [speed, setSpeed] = useState('');
  const [running, setRunning] = useState(false);
  const [takes, setTakes] = useState<Take[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const ssml = useMemo(() => (mode === 'ssml' && source.trim() ? checkSsml(source) : null), [mode, source]);
  const speedValue = speed.trim() === '' ? null : Number(speed);
  const speedInvalid = speedValue !== null && (!Number.isFinite(speedValue) || speedValue < SPEED_MIN || speedValue > SPEED_MAX);
  const canRun = source.trim().length > 0 && (mode === 'text' || !!ssml?.ok) && (!isDraft || !speedInvalid);

  async function run() {
    if (!canRun) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const input = mode === 'ssml' ? { ssml: source } : { text: source };
    const overrides = isDraft ? compactOverrides({ voice, ...(speedValue !== null ? { speed: speedValue } : {}) }) : undefined;
    const startedAt = Date.now();
    setRunning(true);
    setError(null);
    setStatus('Synthesising.');
    try {
      let blob: SpeechBlob;
      if (isDraft) {
        const answer = await runDraftTaskTest(agent.id, { input, ...(overrides ? { overrides } : {}) }, current.signal);
        if (answer.kind !== 'tts') throw new Error('The draft test returned a result for another task.');
        const { kind: _kind, ...rest } = answer;
        blob = rest;
      } else {
        blob = await synthesizeSpeechBlob(agent.slug, input, current.signal);
      }
      const take: Take = {
        n: (takes[0]?.n ?? 0) + 1,
        blob,
        startedAt,
        mode,
        characters: source.length,
        voice: overrides?.voice ?? null,
        speed: overrides?.speed ?? null,
      };
      setTakes((previous) => [take, ...previous]);
      onTrace(traceOf(take));
      setStatus(`Take ${take.n} is ready.`);
    } catch (failure) {
      if (isAbort(failure)) setStatus('Stopped.');
      else {
        setError(errorMessage(failure));
        setStatus('The synthesis failed.');
      }
    } finally {
      if (controller.current === current) setRunning(false);
    }
  }

  function stop() {
    controller.current?.abort();
    setRunning(false);
  }

  usePanelWiring(props, { canRun, running, run: () => void run(), stop });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor={`${ids}-source`}>Test text</Label>
          <RadioGroup aria-label="Input format" value={mode} onValueChange={(value) => setMode(value as InputMode)} className="flex gap-4">
            <div className="flex items-center gap-1.5">
              <RadioGroupItem id={`${ids}-mode-text`} value="text" />
              <Label htmlFor={`${ids}-mode-text`} className="font-normal">
                Plain text
              </Label>
            </div>
            <div className="flex items-center gap-1.5">
              <RadioGroupItem id={`${ids}-mode-ssml`} value="ssml" />
              <Label htmlFor={`${ids}-mode-ssml`} className="font-normal">
                SSML
              </Label>
            </div>
          </RadioGroup>
        </div>
        <Textarea
          id={`${ids}-source`}
          rows={6}
          value={source}
          spellCheck={mode === 'text'}
          className={mode === 'ssml' ? 'font-mono text-xs' : undefined}
          placeholder={mode === 'ssml' ? '<speak>Take one tablet <break time="400ms"/> every morning.</speak>' : undefined}
          aria-invalid={ssml && !ssml.ok ? true : undefined}
          aria-describedby={`${ids}-source-hint`}
          onChange={(event) => setSource(event.target.value)}
        />
        <p id={`${ids}-source-hint`} className={ssml && !ssml.ok ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}>
          {source.length.toLocaleString()} characters
          {ssml ? (ssml.ok ? ` · SSML valid${ssml.summary ? ` · ${ssml.summary}` : ''}` : ` · ${ssml.error}`) : ''} · billed by character
        </p>
      </div>

      <TestOnlyFieldset
        title="Voice and speed"
        note={
          isDraft
            ? 'Overrides here apply to this run only and are not saved to the agent. Leave a field empty to use the agent’s own.'
            : "Overrides are a draft-test feature: the published route uses the agent's own voice and speed. They are not saved to the agent."
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-voice`}>Voice</Label>
            <Input
              id={`${ids}-voice`}
              value={voice}
              disabled={!isDraft}
              placeholder={agentVoice ?? 'Model default'}
              onChange={(event) => setVoice(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-speed`}>Speed</Label>
            <Input
              id={`${ids}-speed`}
              type="number"
              inputMode="decimal"
              min={SPEED_MIN}
              max={SPEED_MAX}
              step={0.05}
              value={speed}
              disabled={!isDraft}
              placeholder={agentSpeed !== null ? String(agentSpeed) : '1'}
              aria-invalid={speedInvalid || undefined}
              aria-describedby={`${ids}-speed-hint`}
              onChange={(event) => setSpeed(event.target.value)}
            />
            <p id={`${ids}-speed-hint`} className={speedInvalid ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}>
              {SPEED_MIN}× to {SPEED_MAX}×.
            </p>
          </div>
        </div>
      </TestOnlyFieldset>

      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {running ? <Skeleton aria-hidden className="h-24 w-full" /> : null}

      {takes.length ? (
        <ol aria-label="Takes" className="flex flex-col gap-3">
          {takes.map((take, index) => (
            <li key={take.n} className="flex flex-col gap-2 rounded-md border p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 id={`${ids}-take-${take.n}`} className="text-sm font-semibold">
                  {index === 0 ? `Output · Take ${take.n}` : `Take ${take.n}`}
                </h3>
                <span className="text-muted-foreground text-xs">
                  {take.voice ?? 'Agent voice'} · {take.speed !== null ? `${take.speed}×` : 'agent speed'} ·{' '}
                  {take.mode === 'ssml' ? 'SSML' : 'plain text'} · AI voice
                </span>
              </div>
              <audio controls preload="metadata" src={take.blob.url} aria-labelledby={`${ids}-take-${take.n}`} className="w-full" />
              <TakeMetrics metrics={take.blob.metrics ?? {}} blob={take.blob} />
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" aria-label={`Inspect take ${take.n}`} onClick={() => onTrace(traceOf(take))}>
                  Inspect
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <a href={take.blob.url} download aria-label={`Download take ${take.n}`}>
                    Download
                  </a>
                </Button>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
