'use client';

import { IconBulb } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { useNoteParallelSuggestion } from '../api/hooks';
import { NOTE_PARALLEL_KEYS, suggestedValueFor, type NoteParallelKey } from './note-parallel-suggestion';

const formatValue = (value: boolean | number) => (typeof value === 'boolean' ? (value ? 'On' : 'Off') : String(value));

/**
 * TASK-1069 P-11 — "Suggested" beside a `notePlan.parallel.*` value: the capacity-based
 * recommendation (the most conservative serving node), the arithmetic per node, and an Apply that
 * saves the suggested value through the drawer's own If-Match write.
 */
export function NoteParallelSuggestionPanel({
  settingKey,
  disabled,
  applying,
  onApply,
}: {
  settingKey: NoteParallelKey;
  /** The key is not writable here (a lock) — Apply is withheld, the suggestion still shown. */
  disabled?: boolean;
  applying?: boolean;
  onApply: (value: boolean | number) => void;
}) {
  const query = useNoteParallelSuggestion(true);

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-2 rounded-md border p-3" aria-hidden>
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <p className="text-muted-foreground text-sm">
        No suggestion available: {query.error instanceof Error ? query.error.message : 'the suggestion could not be loaded'}.
      </p>
    );
  }

  const suggestion = query.data;
  const suggested = suggestedValueFor(settingKey, suggestion);
  if (suggested === null) {
    return <p className="text-muted-foreground text-sm">No LM Studio model is served, so there is no capacity to suggest from.</p>;
  }
  const current = suggestion.current[NOTE_PARALLEL_KEYS[settingKey]];
  const matches = current === suggested;

  return (
    <Alert>
      <IconBulb aria-hidden />
      <AlertTitle className="flex flex-wrap items-center gap-2">
        Suggested: <span className="font-mono">{formatValue(suggested)}</span>
        <Badge variant="outline">current {formatValue(current)}</Badge>
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        <p>
          From each served model&apos;s decode slots, the KV pool it shares across them and the measured parallel speed-up. The setting applies to
          every node, so the most conservative node decides.
        </p>
        {suggestion.nodes.map((node) => (
          <details key={node.slug} className="text-xs">
            <summary className="cursor-pointer font-mono">
              {node.slug}
              {node.gpu !== null ? ` · GPU ${node.gpu}` : ''} — {node.maxGroups} group{node.maxGroups === 1 ? '' : 's'}, {node.maxConcurrentNotes}{' '}
              note
              {node.maxConcurrentNotes === 1 ? '' : 's'} at once ({node.gain.source === 'measured' ? 'measured' : 'estimated'} speed-up{' '}
              {node.gain.value.toFixed(2)}×)
            </summary>
            <ol className="mt-1 list-decimal pl-5">
              {node.arithmetic.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
          </details>
        ))}
        <div>
          <Button size="sm" variant="secondary" disabled={disabled || matches || applying} onClick={() => onApply(suggested)}>
            {applying ? <Spinner /> : null}
            Apply suggestion
          </Button>
          {matches ? <span className="text-muted-foreground ml-2 text-xs">Already the value in force.</span> : null}
        </div>
      </AlertDescription>
    </Alert>
  );
}
