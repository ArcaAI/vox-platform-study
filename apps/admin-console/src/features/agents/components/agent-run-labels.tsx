import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { formatNumber } from '@/shared/format';
import type { AgentRunCaller, AgentRunGuardrailOutcome, AgentRunHistoryItem, AgentRunStatus } from '../api/types';

/** TASK-1086 — the words and badges the Runs tab and the run detail share. */

const STATUS: Record<AgentRunStatus, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  RUNNING: { label: 'Running', variant: 'secondary' },
  COMPLETED: { label: 'Completed', variant: 'default' },
  FAILED: { label: 'Failed', variant: 'destructive' },
  CANCELED: { label: 'Cancelled', variant: 'outline' },
  TIMED_OUT: { label: 'Timed out', variant: 'destructive' },
};

export function agentRunStatusLabel(status: AgentRunStatus): string {
  return STATUS[status]?.label ?? status;
}

export function AgentRunStatusBadge({ status }: { status: AgentRunStatus }) {
  const entry = STATUS[status] ?? { label: status, variant: 'outline' as const };
  return <Badge variant={entry.variant}>{entry.label}</Badge>;
}

const GUARDRAIL: Record<AgentRunGuardrailOutcome, { label: string; variant: 'secondary' | 'destructive' | 'outline' }> = {
  passed: { label: 'Passed', variant: 'outline' },
  warned: { label: 'Warned', variant: 'secondary' },
  blocked: { label: 'Blocked', variant: 'destructive' },
};

/** `null` — a task the guardrail does not screen (named entities), or a run older than the history. */
export function AgentRunGuardrailBadge({ outcome }: { outcome: AgentRunGuardrailOutcome | null }) {
  if (!outcome) return <span className="text-muted-foreground">—</span>;
  const entry = GUARDRAIL[outcome];
  return <Badge variant={entry.variant}>{entry.label}</Badge>;
}

export function tokensLabel(tokens: AgentRunHistoryItem['tokens']): string {
  if (!tokens) return '—';
  return `${formatNumber(tokens.input)} in · ${formatNumber(tokens.output)} out`;
}

const CALLER_TYPE: Record<AgentRunCaller['type'], string> = { user: 'User', apiKey: 'API key', serviceAccount: 'Service account' };

export function callerLabel(caller: AgentRunCaller | null): string {
  if (!caller) return '—';
  return caller.displayName ?? `${CALLER_TYPE[caller.type] ?? caller.type} ${caller.id.slice(0, 8)}`;
}

export function callerTypeLabel(caller: AgentRunCaller | null): string {
  return caller ? (CALLER_TYPE[caller.type] ?? caller.type) : '—';
}
