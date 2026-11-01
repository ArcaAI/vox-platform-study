'use client';

/**
 * TASK-1114 W2 (L-AGENT-MEDIA) — the per-task test panel the Agent Studio mounts through the frozen
 * slot in `./types`. A TEXT_GENERATION agent renders nothing here: the studio owns that task's run
 * and mounts `StructuredOutputView` under it. Keyed by the row under test, so switching between the
 * draft and the active version never carries one run's state into the other.
 */
import { AsrPanel } from './asr-panel';
import { NerPanel } from './ner-panel';
import { TtsPanel } from './tts-panel';
import type { TaskTestPanelProps } from './types';

export { StructuredOutputView } from './structured-output-view';

export function TaskTestPanel(props: TaskTestPanelProps) {
  const key = `${props.agent.id}:${props.target}`;
  switch (props.agent.task) {
    case 'SPEECH_TO_TEXT':
      return <AsrPanel key={key} {...props} />;
    case 'TEXT_TO_SPEECH':
      return <TtsPanel key={key} {...props} />;
    case 'NAMED_ENTITY_RECOGNITION':
      return <NerPanel key={key} {...props} />;
    default:
      return null;
  }
}
