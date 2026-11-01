'use client';

import { cn } from '@arcaai/ui';
import { CopyButton } from '@/shared/copy-button';
import { toDisplayJson } from './lib/mask';

export interface JsonViewerProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  value: unknown;
  /** Show the values as they are. Default masked: what is shown is what Copy copies. */
  reveal?: boolean;
  /** The whole value is payload (its top-level keys are field names): mask every leaf. */
  payload?: boolean;
  /** Visible caption above the JSON (e.g. `model.response · seq 49`). */
  label?: string;
  /** Show the Copy JSON control (default true). */
  copyable?: boolean;
}

/** Masked, copyable JSON. Copy copies exactly the text shown. */
export function JsonViewer({ value, reveal = false, payload = false, label, copyable = true, className, ...props }: JsonViewerProps) {
  const text = toDisplayJson(value, reveal, { payload });
  return (
    <div data-slot="json-viewer" className={cn('bg-muted/50 min-w-0 rounded-md border', className)} {...props}>
      {label || copyable ? (
        <div className="flex items-center justify-between gap-2 border-b px-3 py-1">
          <span className="text-muted-foreground truncate font-mono text-xs">{label}</span>
          {copyable ? <CopyButton value={text} label="Copy JSON" /> : null}
        </div>
      ) : null}
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">{text}</pre>
    </div>
  );
}
