'use client';

import { useId } from 'react';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { FieldLegend, FieldSet } from '@arcaai/ui/components/shadcn/field';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { ENGINE_FORMATS, ENGINE_TASKS } from '@/shared/ai-platform/inference-engines';

export const TASK_LABEL: Readonly<Record<string, string>> = { llm: 'LLM', stt: 'Speech-to-text', tts: 'Text-to-speech', embeddings: 'Embeddings' };

function CheckItem({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <span className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(value) => onChange(value === true)} />
      <Label htmlFor={id} className="text-sm font-normal">
        {label}
      </Label>
    </span>
  );
}

function toggle(values: readonly string[], value: string, on: boolean): string[] {
  return on ? [...values, value] : values.filter((entry) => entry !== value);
}

/** Served tasks + accepted formats pickers, shared by the register and edit dialogs. */
export function TasksAndFormats({
  tasks,
  formats,
  onTasks,
  onFormats,
  tasksError,
}: {
  tasks: readonly string[];
  formats: readonly string[];
  onTasks: (next: string[]) => void;
  onFormats: (next: string[]) => void;
  tasksError?: string | null;
}) {
  return (
    <>
      <FieldSet>
        <FieldLegend variant="label">Served tasks</FieldLegend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {ENGINE_TASKS.map((task) => (
            <CheckItem key={task} label={TASK_LABEL[task] ?? task} checked={tasks.includes(task)} onChange={(on) => onTasks(toggle(tasks, task, on))} />
          ))}
        </div>
        {tasksError ? (
          <p role="alert" className="text-destructive text-sm">
            {tasksError}
          </p>
        ) : null}
      </FieldSet>
      <FieldSet>
        <FieldLegend variant="label">Accepted formats</FieldLegend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {ENGINE_FORMATS.map((format) => (
            <CheckItem key={format} label={format} checked={formats.includes(format)} onChange={(on) => onFormats(toggle(formats, format, on))} />
          ))}
        </div>
      </FieldSet>
    </>
  );
}
