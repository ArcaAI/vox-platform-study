'use client';

import type { ComponentProps, KeyboardEvent, ReactNode } from 'react';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { PlaygroundIdentity } from './playground-identity';
import { RunBar } from './run-bar';

export type PlaygroundRunProps = ComponentProps<typeof RunBar>;

function isInside(target: EventTarget, selector: string): boolean {
  return target instanceof Element && target.closest(selector) !== null;
}

/**
 * TASK-1109 — the one page frame every playground screen composes:
 * `ScreenTemplate` regions, the h1 + identity chip in the pinned
 * header, and exactly one action slot at its right edge — `run` (the shared
 * `RunBar`) for a screen with a single run/stop action, or `actions` for one
 * that has none. It adds no width cap and no gutters of its own: the console
 * shell already pads the content region, so a playground uses the whole
 * screen like every other console page. ⌘/Ctrl+Enter runs
 * and Esc stops while focus is inside the frame (OD-3) — scoped to the frame, never a window listener.
 */
export function PlaygroundFrame({
  title,
  description,
  badges,
  run,
  actions,
  toolbar,
  tabs,
  footer,
  contentMode,
  children,
}: {
  title: string;
  description?: ReactNode;
  badges?: ReactNode;
  run?: PlaygroundRunProps;
  actions?: ReactNode;
  toolbar?: ReactNode;
  tabs?: ReactNode;
  footer?: ReactNode;
  contentMode?: 'scroll' | 'fill';
  children: ReactNode;
}) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!run) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      // A prompt textarea owns ⌘/Ctrl+Enter for itself.
      if (run.running || run.disabled || isInside(event.target, 'textarea')) return;
      event.preventDefault();
      run.onRun();
    } else if (event.key === 'Escape') {
      // Fields, selects and open popovers use Esc to cancel their own state.
      if (!run.running || run.disabled || isInside(event.target, 'input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      run.onStop();
    }
  }


  return (
    <div data-slot="playground-frame" className="flex min-h-0 flex-1 flex-col" onKeyDown={handleKeyDown}>
      <ScreenTemplate
        contentMode={contentMode}
        header={
          // Design 00 shell: h1 + identity chip (+ screen badges) on one row,
          // the action slot at its right edge, the description underneath.
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div data-slot="playground-frame-title-row" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                <h1 className="text-2xl font-medium tracking-tight">{title}</h1>
                <PlaygroundIdentity />
                {badges}
              </div>
              <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{run ? <RunBar {...run} /> : actions}</div>
            </div>
            {description ? <p className="text-muted-foreground text-sm">{description}</p> : null}
          </div>
        }
        toolbar={toolbar}
        tabs={tabs}
        footer={footer}
      >
        {children}
      </ScreenTemplate>
    </div>
  );
}
