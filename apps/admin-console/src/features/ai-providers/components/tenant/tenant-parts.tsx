'use client';

import { IconShieldExclamation, IconShieldLock } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import { formatNumber } from '@/shared/format';
import type { ProviderActivity } from '../../api/provider-plane';
import { capabilityLabel, PROVIDER_STATUS, type ProviderGroup, type ProviderKind, type ProviderStatusKey } from '../../model/provider-catalogue';

/**
 * TASK-1166 W5-C1-T — pieces the three tenant screens share: the status badge, the patient-data
 * badge and notice (contract: a tenant's self-hosted endpoint receives raw patient data), and the
 * split of a tenant's list read into Built-in and Your endpoints.
 */

export function ProviderStatusBadge({ status }: { status: ProviderStatusKey }) {
  const { label, role } = PROVIDER_STATUS[status];
  return <StatusBadge label={label} colorRole={role} />;
}

/** One line under a status badge, in the tenant's words. Nothing for a healthy provider. */
export function statusDetail(status: ProviderStatusKey, builtIn: boolean): string | null {
  switch (status) {
    case 'degraded':
      return 'Slower than usual';
    case 'unreachable':
      return builtIn ? 'Not answering. HOPE is on it.' : 'Not answering';
    case 'not-tested':
      return builtIn ? 'HOPE hasn’t tested it yet' : 'Run Test connection';
    case 'suspended':
      return 'Suspended by HOPE';
    default:
      return null;
  }
}

export function capabilitiesText(group: Pick<ProviderGroup, 'capabilities'>): string {
  return group.capabilities.map(capabilityLabel).join(', ');
}

/** Raw for a self-hosted endpoint, Pseudonymized for a cloud one — always with text. */
export function PatientDataBadge({ kind }: { kind: ProviderKind }) {
  return kind === 'self-hosted' ? (
    <span className="flex flex-col gap-0.5">
      <StatusBadge label="Raw" colorRole="warning" />
      <span className="text-muted-foreground text-xs">not pseudonymized</span>
    </span>
  ) : (
    <StatusBadge label="Pseudonymized" colorRole="success" />
  );
}

/**
 * The contract's raw-patient-data notice. `list` speaks of self-hosted endpoints in general; `form` and
 * `detail` speak of the endpoint at hand.
 */
export function RawPatientDataNotice({ variant }: { variant: 'list' | 'form' | 'detail' }) {
  const copy = {
    list: {
      title: 'Self-hosted endpoints receive raw patient data',
      body: 'HOPE sends them transcripts and notes as recorded, with names and record numbers. Nothing is pseudonymized. Cloud endpoints receive pseudonymized text.',
    },
    form: {
      title: 'This endpoint will receive raw patient data',
      body: 'HOPE sends transcripts, notes and consultation context to your server exactly as recorded, including names, record numbers and other identifiers. Nothing is pseudonymized. Connect only a server your hospital controls and has approved for patient data.',
    },
    detail: {
      title: 'This endpoint receives raw patient data',
      body: 'When active, HOPE sends it transcripts and notes as recorded, with names and record numbers. Nothing is pseudonymized.',
    },
  }[variant];
  return (
    <Alert role="note" className="border-warning/40 bg-warning/5">
      <IconShieldExclamation aria-hidden className="text-warning" />
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>{copy.body}</AlertDescription>
    </Alert>
  );
}

/** What a cloud endpoint receives, for the detail page. */
export function PseudonymizedNotice() {
  return (
    <Alert role="note">
      <IconShieldLock aria-hidden />
      <AlertTitle>This endpoint receives pseudonymized text</AlertTitle>
      <AlertDescription>HOPE removes names and record numbers before a request reaches your cloud account.</AlertDescription>
    </Alert>
  );
}

/** Built-ins are the rows the gateway marks platform-managed; everything else is the tenant's own. */
export function splitTenantProviders(groups: readonly ProviderGroup[]): { builtIn: ProviderGroup[]; own: ProviderGroup[] } {
  return {
    builtIn: groups.filter((group) => group.managedBy === 'platform'),
    own: groups.filter((group) => group.managedBy !== 'platform'),
  };
}

export interface GroupActivity {
  attempts: number;
  errors: number;
}

/** The 24 h activity of one provider: the sum over its rows (one per capability). */
export function activityOf(group: ProviderGroup, activity: readonly ProviderActivity[] | undefined): GroupActivity | null {
  if (!activity) return null;
  const ids = new Set(group.rows.map((row) => row.id).filter((id): id is string => Boolean(id)));
  const mine = activity.filter((entry) => entry.connectionId !== null && ids.has(entry.connectionId));
  return mine.reduce<GroupActivity>((acc, entry) => ({ attempts: acc.attempts + entry.attempts, errors: acc.errors + entry.errors }), { attempts: 0, errors: 0 });
}

export function failedPct(activity: GroupActivity): string {
  if (activity.attempts === 0) return '0% failed';
  return `${Math.round((activity.errors / activity.attempts) * 1000) / 10}% failed`;
}

export function attemptsText(attempts: number): string {
  return `${formatNumber(attempts)} ${attempts === 1 ? 'attempt' : 'attempts'}`;
}
