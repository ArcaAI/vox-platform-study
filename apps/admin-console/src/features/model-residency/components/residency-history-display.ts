import { formatDateTime, formatRelativeTime } from '@/shared/format';
import type { ResidencyHistoryActor } from '../api/types';

const EM_DASH = '—';
const ACTION_PREFIX = 'model-residency.';
const DAY_MS = 24 * 3_600_000;

/** TASK-1084 — every action the audit trail records, in plain words. */
const ACTION_LABEL: Record<string, string> = {
  'model-residency.load': 'Load requested',
  'model-residency.load.succeeded': 'Load finished',
  'model-residency.load.failed': 'Load failed',
  'model-residency.replace': 'Reload requested',
  'model-residency.replace.succeeded': 'Reload finished',
  'model-residency.replace.failed': 'Reload failed',
  'model-residency.unload': 'Unloaded',
  'model-residency.pin': 'Pinned',
  'model-residency.unpin': 'Unpinned',
  'model-residency.link': 'Runtime key linked',
  'model-residency.default-device': 'Default device set',
  'model-residency.suggestion.dismiss': 'Recommendation dismissed',
  'model-residency.policy.unload': 'Unloaded by policy',
  'model-residency.policy.pin': 'Pinned by policy',
  'model-residency.policy.unpin': 'Unpinned by policy',
  'model-residency.policy.create': 'Keep policy created',
  'model-residency.policy.update': 'Keep policy changed',
  'model-residency.policy.delete': 'Keep policy removed',
};

/** An action this build does not know is shown by its own name (minus the prefix) rather than hidden. */
export function historyActionLabel(action: string): string {
  return ACTION_LABEL[action] ?? (action.startsWith(ACTION_PREFIX) ? action.slice(ACTION_PREFIX.length) : action);
}

export function historyActorLabel(actor: ResidencyHistoryActor): string {
  if (actor.kind === 'system') return 'Residency controller';
  if (actor.kind === 'service_account') return `Service account ${actor.id ?? ''}`.trim();
  return actor.displayName || actor.id || EM_DASH;
}

export type HistoryOutcomeTone = 'destructive' | 'secondary' | 'outline';

const OUTCOME: Record<string, { label: string; tone: HistoryOutcomeTone }> = {
  accepted: { label: 'Accepted', tone: 'outline' },
  succeeded: { label: 'Succeeded', tone: 'secondary' },
  failed: { label: 'Failed', tone: 'destructive' },
  unloaded: { label: 'Unloaded', tone: 'secondary' },
  not_loaded: { label: 'Was not loaded', tone: 'outline' },
  applied: { label: 'Applied', tone: 'secondary' },
  linked: { label: 'Linked', tone: 'secondary' },
  already_linked: { label: 'Already linked', tone: 'outline' },
  dismissed: { label: 'Dismissed', tone: 'outline' },
};

export function historyOutcomeLabel(outcome: string): { label: string; tone: HistoryOutcomeTone } {
  return OUTCOME[outcome] ?? { label: outcome, tone: 'outline' };
}

/**
 * Local time, relative while recent: within a day `primary` is "5 min ago" and `absolute` the local date and time
 * (shown beside it / as its tooltip); older than that `primary` is the local date, so a day-old entry never
 * reads as a vague "3 d ago".
 */
export function formatHistoryTime(iso: string, now: Date = new Date()): { primary: string; absolute: string } {
  const absolute = formatDateTime(iso);
  const age = now.getTime() - new Date(iso).getTime();
  if (age >= 0 && age < DAY_MS) return { primary: formatRelativeTime(iso, now), absolute };
  return { primary: formatDateTime(iso, 'date'), absolute };
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return EM_DASH;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${Math.round(seconds * 10) / 10} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds - minutes * 60);
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}
