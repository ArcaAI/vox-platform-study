import type { ReactNode } from 'react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { cx } from '@/shared/cx';

export type StatusTone = 'ok' | 'warn' | 'bad' | 'neutral';

const TONE: Record<StatusTone, string> = {
  ok: 'border-success/40 bg-success/10 text-success',
  warn: 'border-warning/50 bg-warning/10 text-warning-strong',
  bad: 'border-destructive/40 bg-destructive/10 text-destructive',
  neutral: 'text-muted-foreground',
};

/** A status pill. It always carries text, never colour alone (rule 11 §11). */
export function StatusBadge({ tone, children, className }: { tone: StatusTone; children: ReactNode; className?: string }) {
  return (
    <Badge variant="outline" className={cx(TONE[tone], className)}>
      {children}
    </Badge>
  );
}

const HEALTH: Record<string, { tone: StatusTone; label: string }> = {
  HEALTHY: { tone: 'ok', label: 'Healthy' },
  DEGRADED: { tone: 'warn', label: 'Degraded' },
  UNREACHABLE: { tone: 'bad', label: 'Unreachable' },
  NOT_TESTED: { tone: 'neutral', label: 'Not tested' },
};

/** A provider's persisted health (`AiProviderConnection.healthStatus`), plus the two states that are not health. */
export function HealthBadge({ status, suspended = false, off = false }: { status: string | null | undefined; suspended?: boolean; off?: boolean }) {
  if (suspended) return <StatusBadge tone="bad">Suspended</StatusBadge>;
  if (off) return <StatusBadge tone="neutral">Off</StatusBadge>;
  const entry = (status ? HEALTH[status] : undefined) ?? HEALTH.NOT_TESTED!;
  return <StatusBadge tone={entry.tone}>{entry.label}</StatusBadge>;
}

export function healthRank(status: string | null | undefined, suspended = false): number {
  if (suspended) return 1;
  return { UNREACHABLE: 0, DEGRADED: 2, NOT_TESTED: 3, HEALTHY: 4 }[status ?? 'NOT_TESTED'] ?? 3;
}
