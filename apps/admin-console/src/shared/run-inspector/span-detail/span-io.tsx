'use client';

/**
 * TASK-1114 — the Input / Output tab. Bound inputs AND outputs are PHI-masked until the tab's one
 * Reveal (review PHI-2): text becomes a length placeholder, objects masked JSON. Outputs are kept
 * after a failure or cancel, labelled as partial.
 */
import { IconEye, IconEyeOff } from '@tabler/icons-react';
import { useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { JsonViewer } from '../json-viewer';
import { maskText } from '../lib/mask';
import { descendantsOf } from '../lib/run-trace';
import type { RunTrace, Span } from '../lib/types';

function inputsOf(trace: RunTrace, span: Span) {
  if (span.bindings) return span.bindings;
  const bound = descendantsOf(trace, span.id).filter((child) => child.kind === 'binding' && child.bindings);
  return bound.flatMap((child) => child.bindings ?? []);
}

function outputsOf(trace: RunTrace, span: Span): Array<{ owner: string; field: string; value: unknown }> {
  if (span.kind === 'run') {
    return descendantsOf(trace, span.id)
      .filter((child) => child.kind === 'node')
      .flatMap((node) => Object.entries(node.outputs ?? {}).map(([field, value]) => ({ owner: node.name, field, value })));
  }
  return Object.entries(span.outputs ?? {}).map(([field, value]) => ({ owner: span.name, field, value }));
}

export function SpanIo({ trace, span }: { trace: RunTrace; span: Span }) {
  const [reveal, setReveal] = useState(false);
  const inputs = inputsOf(trace, span);
  const outputs = outputsOf(trace, span);
  const partial = span.status === 'error' || span.status === 'cancelled' || span.status === 'running' || trace.status === 'failed' || trace.status === 'cancelled';
  const inputValue = Object.fromEntries(inputs.map((input) => [input.input, input.value !== undefined ? input.value : input.empty ? '' : null]));

  return (
    <div data-slot="span-io" className="flex flex-col gap-4">
      {inputs.length > 0 || outputs.length > 0 ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-muted-foreground text-xs">{reveal ? 'Values shown as recorded.' : 'Values are masked: they can contain patient information.'}</p>
          <Button type="button" variant="outline" size="xs" onClick={() => setReveal((value) => !value)}>
            {reveal ? <IconEyeOff aria-hidden /> : <IconEye aria-hidden />}
            {reveal ? 'Hide' : 'Reveal'}
          </Button>
        </div>
      ) : null}
      <section aria-label="Input" className="flex flex-col gap-2">
        <h4 className="text-xs font-semibold">Input · bound variables</h4>
        {inputs.length > 0 ? <JsonViewer value={inputValue} reveal={reveal} payload label={`${inputs.length} input${inputs.length === 1 ? '' : 's'}`} /> : <p className="text-muted-foreground text-xs">No bound inputs on this span.</p>}
      </section>
      <section aria-label="Output" className="flex flex-col gap-2">
        <h4 className="text-xs font-semibold">{partial ? 'Output · so far (partial output kept)' : 'Output'}</h4>
        {outputs.length === 0 ? <p className="text-muted-foreground text-xs">No output on this span.</p> : null}
        {outputs.map((output) => (
          <div key={`${output.owner}:${output.field}`} className="flex flex-col gap-1">
            <span className="text-muted-foreground font-mono text-xs">
              {output.owner} · {output.field}
            </span>
            {typeof output.value === 'string' ? (
              <p className="rounded-md border px-3 py-2 text-sm whitespace-pre-wrap break-words">{reveal ? output.value : <span className="text-muted-foreground font-mono text-xs">{maskText(output.value)}</span>}</p>
            ) : (
              <JsonViewer value={output.value} reveal={reveal} payload />
            )}
          </div>
        ))}
      </section>
    </div>
  );
}
