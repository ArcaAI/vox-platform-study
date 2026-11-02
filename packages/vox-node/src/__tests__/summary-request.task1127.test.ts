/**
 * TASK-1127 AC-6 — `GenerateSummaryRequest` no longer declares `transcription`: the gateway refuses it
 * (400 `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED`), so the encounter text goes in as a TRANSCRIPT context item.
 * The `@ts-expect-error` line is the type-level assertion (`pnpm typecheck` fails if the field comes back).
 */
import { describe, expect, it, vi } from 'vitest';

import { Transport } from '../core/transport';
import type { GenerateSummaryRequest } from '../index';
import { ConsultationSummariesResource } from '../resources/consultation-summaries';

describe('GenerateSummaryRequest (TASK-1127)', () => {
  it('does not declare `transcription`', () => {
    // @ts-expect-error `transcription` is not a field of GenerateSummaryRequest any more
    const request: GenerateSummaryRequest = { transcription: 'text' };
    expect(request).toBeDefined();
  });

  it('still declares the fields the gateway reads', () => {
    const request: GenerateSummaryRequest = { sectionKeys: ['plan'], documentTemplateSlug: null, idempotencyKey: 'k' };
    expect(Object.keys(request)).toEqual(['sectionKeys', 'documentTemplateSlug', 'idempotencyKey']);
  });

  it('an untyped caller that sends it anyway gets the gateway’s 400 back, not a silent drop', async () => {
    const body = { code: 'SUMMARY_TRANSCRIPTION_NOT_ACCEPTED', message: 'summary/async does not read `transcription`.' };
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status: 400, headers: { 'content-type': 'application/json' } }));
    const transport = new Transport({ baseUrl: 'http://localhost:8868', apiKey: 'k', fetch: fetchImpl, sleep: async () => undefined, random: () => 0.5, maxRetries: 0 });
    const summaries = new ConsultationSummariesResource(transport);

    await expect(summaries.generateAsync('c1', { transcription: 'text' } as never)).rejects.toMatchObject({ status: 400, code: 'SUMMARY_TRANSCRIPTION_NOT_ACCEPTED' });
    const sent = JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body)) as Record<string, unknown>;
    expect(sent.transcription).toBe('text');
  });
});
