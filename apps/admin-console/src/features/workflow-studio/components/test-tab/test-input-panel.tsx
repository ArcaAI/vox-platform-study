'use client';

/**
 * The Test tab's Test input (TASK-1036 §10.2): ONLY the controls this workflow can use, each with
 * the reason it is shown — Record (live waveform) for a speech-to-text step, a message box for an
 * Input shape with `message`, Attach for its file kinds, JSON for any other declared kind — and the
 * run controls: Run / Stop, Pause / Play, Step, Reset and playback speed.
 */
import { useId, useRef, type ReactNode } from 'react';
import { Button, CodeEditor, Label, Spinner, Switch, Textarea, ToggleGroup, ToggleGroupItem } from '@arcaai/ui';
import { IconDeviceFloppy, IconPaperclip, IconPlayerPauseFilled, IconPlayerPlayFilled, IconPlayerStopFilled, IconPlayerTrackNextFilled, IconRefresh, IconX } from '@tabler/icons-react';
import { formatBytes } from '@/shared/format';
import type { SandboxRecordingStatus } from '@/shared/sandbox/api/use-sandbox-recording';
import type { TestInputPlan } from './lib/test-inputs';
import type { AttachmentItem } from './use-attachments';
import type { PlaybackSpeed } from './use-test-run';
import { Panel } from './panel';

export interface TestInputState {
  message: string;
  extraJson: string;
  record: boolean;
}

export interface TestInputPanelProps {
  plan: TestInputPlan;
  value: TestInputState;
  onChange: (next: TestInputState) => void;
  /** A problem with the input that blocks Run (shown under the controls). */
  inputProblem: string | null;
  /** Files attached to the run (uploaded first; only ready ones ride it). */
  attachments: { items: AttachmentItem[]; uploading: boolean; onAdd: (files: File[]) => void; onRemove: (key: string) => void };
  recorder: { status: SandboxRecordingStatus; error: string | null; levels: number[]; onStop: () => void };
  running: boolean;
  /** TASK-1080 F-14 — the editor has unsaved changes: Run is withheld, "Save and run" is offered. */
  unsavedChanges?: boolean;
  onSaveAndRun?: () => void;
  savingForRun?: boolean;
  /** TASK-1080 F-06 — the saved-fixture picker; a chosen fixture replaces the typed input. */
  fixture?: ReactNode;
  fixtureSelected?: boolean;
  starting: boolean;
  cancelling: boolean;
  hasEvents: boolean;
  paused: boolean;
  playing: boolean;
  speed: PlaybackSpeed;
  onRun: () => void;
  onStopRun: () => void;
  onPause: () => void;
  onPlay: () => void;
  onStep: () => void;
  onReset: () => void;
  onSpeedChange: (speed: PlaybackSpeed) => void;
}

function Waveform({ levels }: { levels: number[] }) {
  const bars = levels.length > 0 ? levels : [0];
  return (
    <div role="img" aria-label="Microphone level" className="flex h-8 items-center gap-0.5" data-slot="test-waveform">
      {bars.map((level, index) => (
        // Height carries the level; the colour is a token (rule 07).
        <span key={index} className="bg-primary w-1 rounded-full" style={{ height: `${Math.max(8, level)}%` }} />
      ))}
    </div>
  );
}

function Reason({ children }: { children: string }) {
  return <p className="text-muted-foreground text-xs">{children}</p>;
}

export function TestInputPanel(props: TestInputPanelProps) {
  const { plan, value, onChange, recorder } = props;
  const messageId = useId();
  const recordId = useId();
  const jsonId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recording = recorder.status === 'recording' || recorder.status === 'starting' || recorder.status === 'stopping';
  const nothingToShow = !plan.record && !plan.message && !plan.attach && plan.extraKinds.length === 0;

  return (
    <Panel title="Test input">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Run controls">
        {props.running ? (
          <Button type="button" variant="outline" onClick={props.onStopRun} disabled={props.cancelling}>
            {props.cancelling ? <Spinner /> : <IconPlayerStopFilled aria-hidden="true" />}
            Stop run
          </Button>
        ) : (
          <>
            <Button
              type="button"
              onClick={props.onRun}
              disabled={props.unsavedChanges || props.starting || props.inputProblem !== null || props.attachments.uploading}
              aria-describedby={props.unsavedChanges ? `${jsonId}-unsaved` : undefined}
            >
              {props.starting ? <Spinner /> : <IconPlayerPlayFilled aria-hidden="true" />}
              Run test
            </Button>
            {props.unsavedChanges && props.onSaveAndRun ? (
              <Button type="button" variant="outline" onClick={props.onSaveAndRun} disabled={props.savingForRun || props.starting || props.inputProblem !== null}>
                {props.savingForRun ? <Spinner /> : <IconDeviceFloppy aria-hidden="true" />}
                Save and run
              </Button>
            ) : null}
          </>
        )}
        {props.paused ? (
          <Button type="button" variant="outline" onClick={props.onPlay} disabled={!props.hasEvents}>
            <IconPlayerPlayFilled aria-hidden="true" />
            Play
          </Button>
        ) : (
          // TASK-1080 F-16 — this freezes the VIEW; the run itself keeps going. "Pause" read as
          // pausing the run.
          <Button
            type="button"
            variant="outline"
            onClick={props.onPause}
            disabled={!props.hasEvents}
            title="Freezes what you see here — the run keeps going"
            aria-describedby={`${jsonId}-playback`}
          >
            <IconPlayerPauseFilled aria-hidden="true" />
            Freeze view
          </Button>
        )}
        <Button type="button" variant="outline" onClick={props.onStep} disabled={!props.hasEvents}>
          <IconPlayerTrackNextFilled aria-hidden="true" />
          Step
        </Button>
        <Button type="button" variant="ghost" onClick={props.onReset} disabled={!props.hasEvents && !props.running}>
          <IconRefresh aria-hidden="true" />
          Reset
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-muted-foreground text-xs" id={`${jsonId}-speed`}>
            Speed
          </span>
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            aria-labelledby={`${jsonId}-speed`}
            value={String(props.speed)}
            onValueChange={(next) => next && props.onSpeedChange(Number(next) as PlaybackSpeed)}
          >
            <ToggleGroupItem value="1">1×</ToggleGroupItem>
            <ToggleGroupItem value="2">2×</ToggleGroupItem>
            <ToggleGroupItem value="4">4×</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
      {props.unsavedChanges ? (
        <p id={`${jsonId}-unsaved`} role="status" className="text-warning-strong text-xs">
          Run test is off until your changes are saved — or use Save and run.
        </p>
      ) : null}
      <p id={`${jsonId}-playback`} className="text-muted-foreground text-xs">
        {props.paused
          ? props.playing
            ? 'Replaying the events up to live.'
            : 'The view is frozen: the run keeps going. Step moves one event, Play catches up.'
          : props.hasEvents
            ? 'Freeze view holds what you see while the run keeps going.'
            : 'Freeze view, Step and Reset become available once the run has events.'}
      </p>
      {props.attachments.uploading ? (
        <p role="status" className="text-muted-foreground text-xs">
          Waiting for the attachments to finish uploading.
        </p>
      ) : null}
      {props.inputProblem ? (
        <p role="alert" className="text-destructive text-sm">
          {props.inputProblem}
        </p>
      ) : null}

      {/* TASK-1080 F-18 — the sandbox is not a place for real patients. */}
      <p className="text-muted-foreground text-xs">Use synthetic test data only — never real patient details. Test runs are recorded and audited.</p>

      {props.fixture ? (
        <div className="flex flex-col gap-1.5">
          {props.fixture}
          {props.fixtureSelected ? <Reason>The fixture’s saved input replaces anything typed below.</Reason> : null}
        </div>
      ) : null}

      {plan.record ? (
        <div className="flex flex-col gap-1.5 rounded-md border p-3">
          <div className="flex items-center gap-2">
            <Switch id={recordId} checked={value.record} disabled={recording} onCheckedChange={(checked) => onChange({ ...value, record: checked })} />
            <Label htmlFor={recordId}>Record from the microphone</Label>
          </div>
          <Reason>{plan.record.reason}</Reason>
          {recording ? (
            <div className="flex items-center gap-3">
              <Waveform levels={recorder.levels} />
              <span className="text-xs">{recorder.status === 'recording' ? 'Recording — speak now.' : recorder.status === 'starting' ? 'Opening the microphone…' : 'Finishing…'}</span>
              <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={recorder.onStop} disabled={recorder.status !== 'recording'}>
                Stop recording
              </Button>
            </div>
          ) : value.record ? (
            <p className="text-xs">Run test opens the microphone and streams it into the run’s sandbox consultation.</p>
          ) : null}
          {recorder.error ? (
            <p role="alert" className="text-destructive text-xs">
              {recorder.error}
            </p>
          ) : null}
        </div>
      ) : null}

      {plan.message ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={messageId}>{plan.message.label === 'Message' ? 'Message' : `${plan.message.label} (message)`}</Label>
          <Textarea id={messageId} rows={3} value={value.message} onChange={(event) => onChange({ ...value, message: event.target.value })} placeholder="Type what the workflow should work on" />
          <Reason>{plan.message.reason}</Reason>
        </div>
      ) : null}

      {plan.attach ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              tabIndex={-1}
              aria-label="Choose files to attach"
              accept={plan.attach.mimeTypes.join(',') || undefined}
              onChange={(event) => {
                props.attachments.onAdd(Array.from(event.target.files ?? []));
                // Clear the field so choosing the same file again fires a change.
                event.target.value = '';
              }}
            />
            <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} aria-describedby={`${jsonId}-attach`}>
              <IconPaperclip aria-hidden="true" />
              Attach files
            </Button>
            <span className="text-muted-foreground text-xs">{plan.attach.mimeTypes.length > 0 ? plan.attach.mimeTypes.join(', ') : 'Any allowed type'}</span>
          </div>
          <p id={`${jsonId}-attach`} className="text-muted-foreground text-xs">
            {plan.attach.reason}
          </p>
          {/* A refusal or upload failure appears inside a chip; this region says it aloud without moving focus. */}
          <p data-slot="attachment-announcer" role="status" aria-live="polite" className="sr-only">
            {props.attachments.items.flatMap((item) => (item.error ? [`${item.name}: ${item.error}`] : [])).join(' ')}
          </p>
          {props.attachments.items.length > 0 ? (
            <ul aria-label="Attached files" className="flex flex-col gap-1">
              {props.attachments.items.map((item) => (
                <li key={item.key} aria-label={item.name} className="flex items-center gap-2 rounded-md border px-2 py-1 text-xs">
                  <IconPaperclip aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-medium" title={item.name}>
                    {item.name}
                  </span>
                  <span className="text-muted-foreground shrink-0 tabular-nums">{formatBytes(item.sizeBytes)}</span>
                  {item.status === 'uploading' ? <span className="text-muted-foreground shrink-0">Uploading…</span> : null}
                  {item.status === 'ready' ? <span className="text-success-strong shrink-0">Attached</span> : null}
                  {item.error ? <span className="text-destructive min-w-0 shrink">{item.error}</span> : null}
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${item.name}`} onClick={() => props.attachments.onRemove(item.key)}>
                    <IconX aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {plan.extraKinds.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-medium">Other input (JSON)</p>
          <CodeEditor language="json" value={value.extraJson} onChange={(next: string) => onChange({ ...value, extraJson: next })} aria-label="Other input (JSON)" className="min-h-24" />
          <Reason>{`Shown because the Input shape also declares ${plan.extraKinds.map((kind) => kind.label).join(', ')}.`}</Reason>
        </div>
      ) : null}

      {nothingToShow ? (
        <p className="text-muted-foreground text-sm">
          {plan.schemaKnown ? 'This workflow takes no test input.' : 'This workflow declares no Input shape, so it runs on an empty input.'} Press Run test to start it.
        </p>
      ) : null}
    </Panel>
  );
}
