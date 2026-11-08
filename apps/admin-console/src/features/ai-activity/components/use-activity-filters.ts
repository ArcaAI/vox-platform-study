'use client';

import { useCallback, useMemo, useState } from 'react';
import { parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs';
import { useAiScope } from '@/shared/ai-platform/use-ai-scope';
import type { RequestFilters } from '../api/types';
import { DEFAULT_WINDOW, WINDOW_OPTIONS, windowRange } from '../api/labels';

const TABS = ['requests', 'attempts', 'providers'] as const;
export type ActivityTab = (typeof TABS)[number];

const PARSERS = {
  tab: parseAsStringLiteral(TABS).withDefault('requests'),
  tenant: parseAsString.withDefault(''),
  provider: parseAsString.withDefault(''),
  model: parseAsString.withDefault(''),
  task: parseAsString.withDefault(''),
  agent: parseAsString.withDefault(''),
  tier: parseAsString.withDefault(''),
  status: parseAsString.withDefault(''),
  window: parseAsString.withDefault(DEFAULT_WINDOW),
  request: parseAsString.withDefault(''),
  requestTenant: parseAsString.withDefault(''),
};

/** The shareable state of the screen (URL) and the API filters it implies. */
export function useActivityFilters() {
  const scope = useAiScope();
  const [state, setState] = useQueryStates(PARSERS, { history: 'replace' });
  // The window is anchored on a minute so the query keys stay stable; Refresh moves the anchor.
  const [anchor, setAnchor] = useState(() => Date.now());

  const windowValue = WINDOW_OPTIONS.some((option) => option.value === state.window) ? state.window : DEFAULT_WINDOW;
  const range = useMemo(() => windowRange(windowValue, anchor), [windowValue, anchor]);

  const platform = scope.tier === 'platform';
  const filters = useMemo<RequestFilters>(() => {
    const out: RequestFilters = { ...range };
    const tenantId = platform ? state.tenant : scope.tenantId;
    if (tenantId) out.tenantId = tenantId;
    if (state.provider) out.provider = state.provider;
    if (state.model) out.model = state.model;
    if (state.task) out.service = state.task;
    if (state.tier) out.tier = state.tier;
    if (state.status) out.status = state.status;
    if (state.agent) out.agentSlug = state.agent;
    return out;
  }, [range, platform, state.tenant, scope.tenantId, state.provider, state.model, state.task, state.tier, state.status, state.agent]);

  const active = [platform && state.tenant, state.provider, state.model, state.task, state.agent, state.tier, state.status, windowValue !== DEFAULT_WINDOW && windowValue].filter(Boolean).length;

  const clear = useCallback(
    () => void setState({ tenant: null, provider: null, model: null, task: null, agent: null, tier: null, status: null, window: null }),
    [setState],
  );

  return {
    scope,
    state: { ...state, window: windowValue },
    set: (patch: Partial<Record<Exclude<keyof typeof PARSERS, 'tab'>, string | null>> & { tab?: ActivityTab }) => void setState(patch),
    filters,
    activeCount: active,
    clear,
    refresh: () => setAnchor(Date.now()),
    anchor,
  };
}
