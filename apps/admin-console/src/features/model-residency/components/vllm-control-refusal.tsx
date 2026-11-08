import Link from 'next/link';
import { IconAlertTriangle } from '@tabler/icons-react';
import type { VllmControlRefusal } from './vllm-control-display';

/**
 * TASK-1165 — a named refusal of a pool / placement / serving write, inline: its title, the code BY
 * NAME (operators search runbooks for it), and every number the gateway sent. Never a bare code.
 */
export function VllmControlRefusalAlert({ refusal }: { refusal: VllmControlRefusal }) {
  return (
    <div role="alert" className="border-destructive/50 bg-destructive/5 flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
      <IconAlertTriangle aria-hidden className="text-destructive mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium break-words">
          {refusal.title} <span className="text-muted-foreground font-mono text-xs font-normal">{refusal.code}</span>
        </p>
        {refusal.lines.map((line) => (
          <p key={line} className="break-words">
            {line}
          </p>
        ))}
        {refusal.mergeRequestUrl ? (
          <a href={refusal.mergeRequestUrl} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
            Open the running merge request
          </a>
        ) : null}
        {refusal.link ? (
          <Link href={refusal.link.href} className="font-medium underline underline-offset-2">
            {refusal.link.label}
          </Link>
        ) : null}
      </div>
    </div>
  );
}
