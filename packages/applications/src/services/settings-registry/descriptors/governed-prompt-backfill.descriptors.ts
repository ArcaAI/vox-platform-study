// TASK-1079 r17 (lane G, owner decision D3b) — how the governed-prompt backfill warms the screened-prompt
// store after a reseed / boot, and how gently it does so.
//
// Rule R1 stands (a never-screened published prompt is NOT governed). These keys decide how QUICKLY the
// store fills and how hard the fill leans on guardrail / NLP: the pass starts at boot with no artificial
// delay (`governedPrompt.backfillInitialDelayMs`, 0 by default), screens the agents the LIVE consultation
// path uses first, and is throttled so a burst of published sources never saturates the safety plane.
// Platform tuning only: every key is SYSTEM-tier and super-admin-written, like the other
// `governedPrompt.*` keys in `platform-ops.descriptors.ts`.
//
// `open-to-default`: a control-plane miss serves the default below, exactly what the registry service
// falls back to, so cataloguing these changes nothing but discoverability.

import { SettingDescriptor } from '../registry.types';

const CATEGORY = 'Platform Operations';

export const GOVERNED_PROMPT_BACKFILL_SETTINGS: SettingDescriptor[] = [
  {
    key: 'governedPrompt.backfillConcurrency',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: CATEGORY,
    label: 'Governed-prompt backfill, sources in flight',
    description:
      'How many published agents / approved prompt versions the registry backfill screens at once. 1 keeps guardrail and NLP from being saturated right after a reseed (two parallel sources tripped the guardrail breaker in the TASK-1047 validation). Values below 1 serve the default.',
    default: 1,
  },
  {
    key: 'governedPrompt.backfillSpacingMs',
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: CATEGORY,
    label: 'Governed-prompt backfill, spacing between screens (ms)',
    description:
      'Pause between one source screened by the backfill and the next one that needs screening (a source whose pieces are already governed costs no pause). 0 screens back to back. Keeps the pass from saturating guardrail and NLP.',
    default: 1000,
  },
  {
    key: 'governedPrompt.backfillPriorityCapabilities',
    tier: 'global-kv',
    dataType: 'string[]',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: CATEGORY,
    label: 'Governed-prompt backfill, live-path capabilities',
    description:
      'Agent capabilities (the `capability:<name>` tags) the live consultation path depends on. The backfill screens published agents carrying one of these, and the prompt templates they pin, before every other source, in the order listed, so the warm-start pre-summary, the running note and the finalization are governed first after a reseed.',
    default: ['pre-summary', 'summarization', 'finalization', 'fact-ledger'],
  },
];
