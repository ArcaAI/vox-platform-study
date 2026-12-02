'use client';

/**
 * TASK-1188 C-4 / H2 — a monthly cap on one tenant's PLATFORM-funded spend at a provider (or one platform
 * connection). A reached cap refuses that tier (`SPEND_CAP_REACHED`) and the chain falls through; the tenant's own
 * keys never count. Wire shape mirrors `provider-spend-cap.response.ts`. Money is integer micros, SELL side.
 */

import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';

export interface ProviderSpendCap {
  id: string;
  tenantId: string;
  service: string;
  provider: string;
  /** A SYSTEM connection capped on its own; null = every platform connection of the provider. */
  connectionId: string | null;
  monthlyCapMicros: number;
  notifyAtPct: number[];
  resourceStatus: 'ENABLED' | 'DISABLED' | 'DELETED' | string;
  /** `YYYY-MM` (UTC) the spend figures cover. */
  period: string;
  /** Month-to-date platform-funded spend; null while the cap is off. */
  spentMicros: number | null;
  /** Whole percent of the cap spent (may exceed 100); null while off. */
  spentPct: number | null;
  reached: boolean;
  lastNotifiedPct: number | null;
  lastNotifiedPeriod: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** The capabilities a cap may target (the other connection services carry no metered spend). */
export const SPEND_CAP_SERVICES = ['llm', 'stt', 'tts', 'embeddings'] as const;
export type SpendCapService = (typeof SPEND_CAP_SERVICES)[number];

export const DEFAULT_NOTIFY_AT_PCT = [80, 100];

export const spendCapKeys = {
  root: ['spend-caps'] as const,
  mine: () => [...spendCapKeys.root, 'me'] as const,
  tenant: (tenantId: string) => [...spendCapKeys.root, 'tenant', tenantId] as const,
};

/** The capped tenant's own caps (`GET tenants/me/spend-caps`). */
export function useMySpendCaps(enabled = true) {
  return useQuery({
    queryKey: spendCapKeys.mine(),
    queryFn: () => getJson<ProviderSpendCap[]>('tenants/me/spend-caps'),
    enabled,
    retry: false,
  });
}
