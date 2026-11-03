import type { ReactNode } from 'react';
import { cn } from '@arcaai/ui';

/**
 * StatusFooter — the console's IDE-style footer status bar (Figma "09 - Screen
 * Templates"; rule 11 §Screen Template). It rides in the `footer` slot of
 * `ScreenTemplate`, pinned at the bottom of the page (below the data grid's
 * pagination). `start` carries the primary status/message (a polite live region
 * so async updates are announced); `end` carries secondary meta (counts,
 * last-updated, endpoint hints).
 *
 * Nested inside the shell's `<main>` (SidebarInset), so `<footer>` here has a
 * generic role — NOT a `contentinfo` landmark — which means it must not carry
 * an `aria-label` (axe `aria-prohibited-attr`). The status text is exposed
 * through the inner `aria-live` region and the visible `start`/`end` content
 * instead, so no element-level name is needed.
 *
 * With only `end` (no `start`) the footer is `hidden md:flex`: `end` is itself
 * hidden below `md`, so rendering the bar there would leave an empty strip. A
 * hidden footer drops out of the accessibility tree, which is correct because it
 * has no visible content to expose.
 */
export function StatusFooter({ start, end, className }: { start?: ReactNode; end?: ReactNode; className?: string }) {
  return (
    <footer className={cn(start ? 'flex' : 'hidden md:flex', 'bg-card text-muted-foreground h-[calc(2rem+env(safe-area-inset-bottom))] items-center pb-[env(safe-area-inset-bottom)] gap-3 rounded-md border px-3 text-xs', className)}>
      <div aria-live="polite" className="flex min-w-0 flex-1 items-center gap-3 truncate">
        {start}
      </div>
      {end ? <div className="hidden shrink-0 items-center gap-3 md:flex">{end}</div> : null}
    </footer>
  );
}
