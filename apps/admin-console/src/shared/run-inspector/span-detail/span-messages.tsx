'use client';

/**
 * TASK-1114 AC-4 — the Messages tab of a model call: the stored system/user messages (opening them
 * is audited server-side) next to the streamed assistant output. All three are masked until the
 * tab's one Reveal (review PHI-2): the assistant output is the model's answer about the patient.
 */
import { IconClockHour4, IconEye, IconEyeOff, IconLock, IconFileOff } from '@tabler/icons-react';
import { useState } from 'react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { maskText } from '../lib/mask';
import type { Span } from '../lib/types';
import { useComposedPrompt } from '../use-composed-prompt';

export interface SpanMessagesProps {
  span: Span;
}

function composedPromptIdOf(span: Span): string | undefined {
  return span.model?.response?.composedPromptId ?? span.model?.composedPromptId;
}

function assistantTextOf(span: Span): string {
  const outputs = span.outputs ?? {};
  if (typeof outputs.text === 'string') return outputs.text;
  const first = Object.entries(outputs).find(([field, value]) => field !== 'reasoning' && typeof value === 'string');
  return typeof first?.[1] === 'string' ? first[1] : '';
}

function MessageBlock({ role, text, reveal, aside }: { role: string; text: string; reveal: boolean; aside?: React.ReactNode }) {
  return (
    <section className="rounded-md border" aria-label={`${role} message`}>
      <header className="flex items-center gap-2 border-b px-3 py-1.5">
        <h4 className="text-xs font-semibold">{role}</h4>
        <span className="text-muted-foreground text-xs tabular-nums">{text.length.toLocaleString('en-US')} chars</span>
        {aside}
      </header>
      <p className="px-3 py-2 text-sm whitespace-pre-wrap break-words">{reveal ? text : <span className="text-muted-foreground font-mono text-xs">{maskText(text)}</span>}</p>
    </section>
  );
}

function Notice({ icon, title, description }: { icon: React.ReactNode; title: string; description: string }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** What to say when a call has no record id: the call's own state decides (review U-2). */
function noRecordIdCopy(span: Span): string {
  if (span.status === 'error' || span.status === 'cancelled') return 'The call did not complete, so no prompt record was referenced for it. The model, timings and error are on the Model tab.';
  return 'This call does not reference a stored prompt record (a draft text test, for example, sends its messages without recording them).';
}

export function SpanMessages({ span }: SpanMessagesProps) {
  const id = composedPromptIdOf(span);
  const settled = span.status !== 'running' && span.status !== 'pending';
  const { state: read, record, retry } = useComposedPrompt(id, { enabled: settled });
  // An in-flight call may still get its record id with its response: wait rather than say "none".
  const state = !settled && read === 'idle' ? 'waiting' : read;
  const [reveal, setReveal] = useState(false);
  const assistant = assistantTextOf(span);

  return (
    <div data-slot="span-messages" className="flex flex-col gap-3">
      {state === 'loading' ? (
        <div className="flex flex-col gap-3" aria-hidden>
          {[0, 1].map((index) => (
            <div key={index} className="flex flex-col gap-2 rounded-md border p-3">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ))}
        </div>
      ) : null}

      {state === 'forbidden' ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconLock aria-hidden />
            </EmptyMedia>
            <EmptyTitle>Prompt messages need Tenant admin</EmptyTitle>
            <EmptyDescription>They can contain patient information. You can still see the prompt&apos;s structure, the model, timings and token counts.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}

      {state === 'waiting' ? <Notice icon={<IconClockHour4 aria-hidden />} title="Messages appear when this call settles" description="The prompt record is written once the model answers; it is read then." /> : null}

      {state === 'idle' ? <Notice icon={<IconFileOff aria-hidden />} title="No prompt record on this call" description={noRecordIdCopy(span)} /> : null}

      {state === 'not-recorded' ? (
        <Notice
          icon={<IconFileOff aria-hidden />}
          title="This call's messages weren't recorded"
          description="No stored record was found: recording is best effort and can be skipped, or the record has expired. The run itself was not affected."
        />
      ) : null}

      {state === 'error' ? (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <span>The prompt record could not be read.</span>
          <Button type="button" variant="outline" size="xs" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : null}

      {(state === 'ready' && record) || assistant ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-muted-foreground text-xs">
            {state === 'ready' && record ? 'Exact messages sent to the model, read from the encrypted prompt record. Opening them is audited.' : 'Messages are masked: they can contain patient information.'}
          </p>
          <Button type="button" variant="outline" size="xs" onClick={() => setReveal((value) => !value)}>
            {reveal ? <IconEyeOff aria-hidden /> : <IconEye aria-hidden />}
            {reveal ? 'Hide' : 'Reveal'}
          </Button>
        </div>
      ) : null}

      {state === 'ready' && record ? (
        <>
          <MessageBlock role="System" text={record.system ?? ''} reveal={reveal} />
          <MessageBlock role="User" text={record.user ?? ''} reveal={reveal} />
        </>
      ) : null}

      <section className="rounded-md border" aria-label="Assistant message">
        <header className="flex items-center gap-2 border-b px-3 py-1.5">
          <h4 className="text-xs font-semibold">Assistant</h4>
          {span.status === 'running' ? <Badge variant="secondary">Streaming</Badge> : null}
          {span.model?.response?.finishReason ? <span className="text-muted-foreground text-xs">finish {span.model.response.finishReason}</span> : null}
        </header>
        <p className="px-3 py-2 text-sm whitespace-pre-wrap break-words">
          {!assistant ? <span className="text-muted-foreground text-xs">No output yet.</span> : reveal ? assistant : <span className="text-muted-foreground font-mono text-xs">{maskText(assistant)}</span>}
        </p>
      </section>
    </div>
  );
}
