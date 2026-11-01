'use client';

/**
 * TASK-1114 — the detail of one span, in line tabs. The tabs a span offers follow its kind:
 * a model call has Messages (LLM) and Model; a screen has Guardrail; every span has Overview and Raw.
 */
import { useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { isModelCallSpan } from '../lib/run-trace';
import type { RunTrace, Span } from '../lib/types';
import { guardrailSpansOf, SpanGuardrail } from './span-guardrail';
import { SpanIo } from './span-io';
import { SpanMessages } from './span-messages';
import { SpanModel } from './span-model';
import { SpanOverview } from './span-overview';
import { SpanRaw } from './span-raw';

export type SpanDetailTab = 'overview' | 'messages' | 'io' | 'model' | 'guardrail' | 'raw';

const TAB_LABEL: Record<SpanDetailTab, string> = { overview: 'Overview', messages: 'Messages', io: 'Input / Output', model: 'Model', guardrail: 'Guardrail', raw: 'Raw' };

export function tabsOf(trace: RunTrace, span: Span): SpanDetailTab[] {
  if (span.kind === 'guardrail') return ['overview', 'guardrail', 'raw'];
  if (isModelCallSpan(span)) return span.kind === 'llm' ? ['overview', 'messages', 'io', 'model', 'raw'] : ['overview', 'io', 'model', 'raw'];
  const tabs: SpanDetailTab[] = ['overview', 'io'];
  if (guardrailSpansOf(trace, span).length > 0) tabs.push('guardrail');
  tabs.push('raw');
  return tabs;
}

export interface SpanDetailProps {
  trace: RunTrace;
  span: Span;
  connectionNames?: Readonly<Record<string, string>>;
  defaultTab?: SpanDetailTab;
  className?: string;
}

export function SpanDetail({ trace, span, connectionNames, defaultTab = 'overview', className }: SpanDetailProps) {
  const [chosen, setChosen] = useState<SpanDetailTab>(defaultTab);
  const tabs = tabsOf(trace, span);
  const tab = tabs.includes(chosen) ? chosen : 'overview';

  return (
    <Tabs value={tab} onValueChange={(value) => setChosen(value as SpanDetailTab)} className={className} data-slot="span-detail">
      <TabsList variant="line" aria-label="Span detail" className="max-w-full justify-start overflow-x-auto">
        {tabs.map((key) => (
          <TabsTrigger key={key} value={key}>
            {TAB_LABEL[key]}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="overview" className="pt-3">
        <SpanOverview trace={trace} span={span} />
      </TabsContent>
      {tabs.includes('messages') ? (
        <TabsContent value="messages" className="pt-3">
          <SpanMessages span={span} />
        </TabsContent>
      ) : null}
      <TabsContent value="io" className="pt-3">
        <SpanIo trace={trace} span={span} />
      </TabsContent>
      {tabs.includes('model') ? (
        <TabsContent value="model" className="pt-3">
          <SpanModel trace={trace} span={span} connectionNames={connectionNames} />
        </TabsContent>
      ) : null}
      {tabs.includes('guardrail') ? (
        <TabsContent value="guardrail" className="pt-3">
          <SpanGuardrail trace={trace} span={span} />
        </TabsContent>
      ) : null}
      <TabsContent value="raw" className="pt-3">
        <SpanRaw trace={trace} span={span} />
      </TabsContent>
    </Tabs>
  );
}
