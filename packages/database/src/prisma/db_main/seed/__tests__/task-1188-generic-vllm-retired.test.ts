/**
 * TASK-1188 P1-OD-1 (owner-approved 2026-11-23) — the generic `hope-vllm` service is RETIRED.
 *
 * The SYSTEM `llm/vllm` connection pointed at `http://hope-vllm:8000/v1`, a service the deployment no
 * longer runs. A fresh database must not get an ENABLED row that resolves to a dead endpoint, so the seed
 * creates it DISABLED: in this cascade a disabled SYSTEM row is a veto, so no tier serves it until LLM-on-
 * vLLM returns through C-1 engine registration. The row is kept (not dropped) so a platform admin can
 * still see and edit it, and so its deterministic id stays reserved.
 *
 * The pooled ASR vLLM (`stt/vllm`, `hope-vllm-asr`, TASK-1021) is a different service and is untouched.
 *
 * NOTE: the seed is create-only, so this governs FRESH databases only. An existing database keeps its
 * enabled row until a data change disables it (reported to the orchestrator; not authored by this lane).
 */
import { describe, expect, it } from 'vitest';

import { SYSTEM_AI_PROVIDER_CONNECTIONS } from '../17-ai-provider-connection';

const GENERIC_VLLM_ID = '87000000-0000-0000-0000-000000000007';

describe('TASK-1188 P1-OD-1 — the generic hope-vllm LLM connection is retired', () => {
  it('seeds the SYSTEM llm/vllm row DISABLED', () => {
    const row = SYSTEM_AI_PROVIDER_CONNECTIONS.find((c) => c.id === GENERIC_VLLM_ID);
    expect(row).toMatchObject({ service: 'llm', provider: 'vllm' });
    expect(row!.enabled).toBe(false);
  });

  it('no ENABLED row of any service points at the retired hope-vllm Service', () => {
    const live = SYSTEM_AI_PROVIDER_CONNECTIONS.filter((c) => c.enabled && /\/\/hope-vllm[:/]/.test(c.baseUrl ?? ''));
    expect(live.map((c) => `${c.service}:${c.provider}`)).toEqual([]);
  });

  it('leaves the pooled ASR vLLM (stt/vllm → hope-vllm-asr) enabled', () => {
    const asr = SYSTEM_AI_PROVIDER_CONNECTIONS.find((c) => c.service === 'stt' && c.provider === 'vllm');
    expect(asr!.enabled).toBe(true);
    expect(asr!.baseUrl).toMatch(/hope-vllm-asr|SEED_VLLM_ASR|localhost|127\.0\.0\.1/);
  });
});
