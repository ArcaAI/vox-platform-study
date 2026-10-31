'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQueryState } from 'nuqs';
import { toast } from 'sonner';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { useSession } from '@/shared/auth';
import { PlaygroundError } from '@/features/playground-shared/components/playground-error';
import { PlaygroundFrame } from '@/features/playground-shared/components/playground-frame';
import type { ConnectionState } from '@/features/playground-shared/components/run-bar';
import { StatusFooter } from '@/shared/page/status-footer';
import { WorkingTenantGate } from '@/shared/tenant-scope/working-tenant-gate';
import { useLiveSttSession, usePlaygroundAsrAgents } from '../api';
import type { LiveSttStatus } from '../api';
import { isStalledQuery } from '../lib/stalled-query';
import { BatchTab } from './batch-tab';

/**
 * TASK-932 §3.7 — the languages this screen offers to DECLARE.
 *
 * The pair the platform's own ASR agent transcribes (`ASR_PARAMETERS.decoding.languageMode:
 * 'ml-en'`). It is not a default and it is not a catalogue: the empty option stays selected, and
 * an agent that serves another language is reached by the SDK caller declaring its tag. Kept here
 * rather than read from `GET /audio/transcription-jobs/language-modes` because that catalogue
 * describes MODES (`ml-en` code-switch) and this control declares a single LANGUAGE — the two are
 * different axes, which is exactly what OD-1 turned on.
 */
const LANGUAGE_OPTIONS: ReadonlyArray<{ tag: string; label: string }> = [
  { tag: 'en', label: 'English' },
  { tag: 'ml', label: 'Malayalam' },
];
import { StreamingTab } from './streaming-tab';

const FOOTER_STATUS: Record<LiveSttStatus, string> = {
  idle: 'Ready — no active session',
  requesting_mic: 'Waiting for microphone permission',
  creating_session: 'Creating streaming session',
  connecting: 'Connecting to the gateway WebSocket',
  streaming: 'Streaming live audio',
  reconnecting: 'Reconnecting with a fresh ticket',
  stopping: 'Stopping the session',
  error: 'Session closed',
};

/** TASK-1109 — the header RunBar's connection chip for each session status. */
const CONNECTION: Record<LiveSttStatus, ConnectionState> = {
  idle: 'idle',
  requesting_mic: 'connecting',
  creating_session: 'connecting',
  connecting: 'connecting',
  streaming: 'live',
  reconnecting: 'connecting',
  stopping: 'closed',
  error: 'error',
};

/** Statuses during which starting another session makes no sense. */
const BUSY_STATUSES: readonly LiveSttStatus[] = ['requesting_mic', 'creating_session', 'connecting', 'streaming', 'reconnecting', 'stopping'];

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function ScreenBody() {
  const session = useSession();
  const live = useLiveSttSession();
  const agentsQuery = usePlaygroundAsrAgents();

  const [tabParam, setTabParam] = useQueryState('tab');
  const tab = tabParam === 'batch' ? 'batch' : 'streaming';

  // Which published ASR Agent transcribes (TASK-865). `null` — the default — means
  // "send no slug": the tenant → department AgentAssignment cascade decides. The
  // tenant default is shown as a hint in the picker, never preselected.
  const [agentSlug, setAgentSlug] = useState<string | null>(null);
  /**
   * TASK-932 §3.7 — the transcription language.
   *
   * `null` is the DEFAULT and is not English: TASK-891 OD-1 settled that the code-switch mode
   * stays on until a language is DECLARED, so the empty option is labelled honestly rather than
   * defaulted away. The transport has carried this field since TASK-891
   * (`use-live-stt-session.ts`, `uploadBatchAudio`) and nothing has ever sent it — this screen is
   * the missing half, on both tabs.
   */
  const [language, setLanguage] = useState<string | null>(null);

  const agents = useMemo(() => agentsQuery.data ?? [], [agentsQuery.data]);

  // BUG-014: a pending query that is NOT fetching never resolves, so the
  // skeleton would stand forever. Fold it in with the error case and render
  // one retryable terminal control instead (rules 10 and 11 Only when
  // there is nothing to show — a refetch that fails over cached options must
  // keep the working picker rather than take the screen away.
  const pickerFailed = !agentsQuery.data && (agentsQuery.isError || isStalledQuery(agentsQuery));

  // Sessions bind to the effective (impersonated, when active) tenant;
  // tenant-bound admins use their home tenant. The WS tenant-claim guard
  // fails closed without this value.
  const tenantId = session.data ? (session.data.effectiveTenantId ?? session.data.user.tenantId) : null;

  const [now, setNow] = useState(() => Date.now());
  const recording = live.status === 'streaming' && live.session !== null;
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [recording]);
  const progressLabel = recording && live.session ? `\u25cf Recording ${formatElapsed(now - live.session.startedAt)}` : undefined;

  const busy = BUSY_STATUSES.includes(live.status);
  // No agent is REQUIRED: with none selected the gateway resolves the tenant default.
  const canStart = !!tenantId && !busy;

  function handleStart() {
    if (!tenantId) {
      toast.error('Sessions need a tenant scope.');
      return;
    }
    void setTabParam(null);
    void live.start({ ...(agentSlug ? { agentSlug } : {}), ...(language ? { language } : {}), tenantId });
  }

  return (
    <Tabs className="flex min-h-0 flex-1 flex-col" value={tab} onValueChange={(next) => void setTabParam(next === 'streaming' ? null : next)}>
      <PlaygroundFrame
        title="Live Transcription"
        description="Stream your microphone to a transcription agent"
        run={{
          // TASK-1109 OD-2 — the header run slot is the ONLY Start/Stop (reverses BUG-026).
          running: busy,
          onRun: handleStart,
          onStop: () => void live.stop(),
          connection: CONNECTION[live.status],
          disabled: busy ? live.status === 'stopping' : !canStart,
          disabledReason: !busy && !tenantId ? 'Sessions need a tenant scope' : undefined,
          progressLabel,
          runLabel: 'Start session',
          stopLabel: 'Stop session',
        }}
        toolbar={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {/* No control to point at while the picker is unavailable. */}
            <Label htmlFor={pickerFailed ? undefined : 'agent-picker'}>Transcription agent</Label>
            {pickerFailed ? (
              <PlaygroundError
                title="Couldn't load transcription agents"
                description="Sessions use the tenant default agent until the list loads."
                onRetry={() => void agentsQuery.refetch()}
                retryLabel="Retry loading agents"
                details={{ method: 'GET', path: '/agents?task=SPEECH_TO_TEXT' }}
              />
            ) : agentsQuery.isPending ? (
              <Skeleton className="h-9 w-64" />
            ) : (
              <NativeSelect id="agent-picker" className="w-64" value={agentSlug ?? ''} onChange={(event) => setAgentSlug(event.target.value || null)} disabled={busy}>
                {/* Empty = the tenant assignment cascade decides; a published tenant default is named as the hint. */}
                <NativeSelectOption value="">{agents.length === 0 ? 'No agents published \u00b7 tenant default' : 'Tenant default'}</NativeSelectOption>
                {agents.map((agent) => (
                  <NativeSelectOption key={agent.slug} value={agent.slug}>
                    {agent.name}
                    {agent.isTenantDefault ? ' \u00b7 tenant default' : ''}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
            {/* TASK-932 §3.7 — the transcription language. A sibling of the agent picker rather
                than a property of it: the same ASR agent serves several languages, and OD-1 says
                a specific one is reached only by declaring it. */}
            <Label htmlFor="language-picker">Language</Label>
            <NativeSelect
              id="language-picker"
              className="w-48"
              value={language ?? ''}
              onChange={(event) => setLanguage(event.target.value || null)}
              disabled={busy}
            >
              {/* Empty = undeclared: the agent's own code-switch mode decides (TASK-891 OD-1). */}
              <NativeSelectOption value="">Not declared &middot; code-switch</NativeSelectOption>
              {LANGUAGE_OPTIONS.map((option) => (
                <NativeSelectOption key={option.tag} value={option.tag}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {/* The hook's start() takes no deviceId, so the mic is read-only: the browser default input. */}
            <span className="text-muted-foreground text-xs">
              Mic: <span className="text-foreground">{live.micLabel ?? 'System default'}</span>
            </span>
            {busy ? <span className="text-muted-foreground text-xs">Locked while recording</span> : null}
            <TabsList variant="line" className="ml-auto">
              <TabsTrigger value="streaming">Streaming</TabsTrigger>
              <TabsTrigger value="batch">Batch upload</TabsTrigger>
            </TabsList>
          </div>
        }
        footer={
          // The session-lifecycle line and the session id were already
          // written as footer content (`FOOTER_STATUS`) but rendered inline in
          // the toolbar; they now ride the pinned status bar so they stay
          // visible while the transcript scrolls.
          <StatusFooter
            start={FOOTER_STATUS[live.status]}
            end={
              live.session ? (
                <span className="font-mono" title={live.session.sessionId}>
                  session {live.session.sessionId}
                </span>
              ) : null
            }
          />
        }
      >
        <div className="py-6">
          <TabsContent value="streaming">
            <StreamingTab live={live} onStart={handleStart} />
          </TabsContent>
          <TabsContent value="batch">
<BatchTab agentSlug={agentSlug} language={language} />
          </TabsContent>
        </div>
      </PlaygroundFrame>
    </Tabs>
  );
}

/**
 * Frame 51 — Live transcription playground (matrix row 35). Tenant context
 * is required: streaming sessions bind `user.tenantId`, so an elevated
 * session without a working tenant gets the NoTenant gate.
 *
 * Frame: `ScreenTemplate` (rule 11 §1) in `scroll` mode, wrapped in `<Tabs>`
 * so the pinned `tabs` region shares context with the panels in `children`.
 * The pipeline picker is the `toolbar`; the session-lifecycle line and session
 * id are the pinned `StatusFooter`.
 */
export function LiveTranscriptionScreen() {
  return (
    <WorkingTenantGate
      title="Live Transcription"
      meta={
        <span aria-hidden className="text-muted-foreground font-mono text-xs">
          POST /audio/transcription-jobs/stream/session
        </span>
      }
      description="Live streaming sessions bind to a tenant. Pick a working tenant from the switcher in the top bar to start transcribing."
    >
      <ScreenBody />
    </WorkingTenantGate>
  );
}
