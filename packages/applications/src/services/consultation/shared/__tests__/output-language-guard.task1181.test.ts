/**
 * TASK-1181 (§5.2, OD-3) — the gateway's read of `stats.output_language.status` and the WARNED marker.
 */
import { describe, expect, it, vi } from 'vitest';
import { GuardrailItemStatus } from '@arcaai/domains';
import {
  markGeneratedItemFromOutputLanguage,
  noteOutputLanguageField,
  textOutputLanguageStatus,
} from '../output-language-guard';

describe('noteOutputLanguageField', () => {
  it('is the frozen request field, enforce on', () => {
    expect(noteOutputLanguageField('en')).toEqual({ tag: 'en', enforce: true });
  });
});

describe('textOutputLanguageStatus', () => {
  it.each(['clean', 'repaired', 'unresolved', 'skipped'] as const)('reads %s', (status) => {
    expect(textOutputLanguageStatus({ stats: { output_language: { status, indic_chars_before: 3, indic_chars_after: 0 } } })).toBe(status);
  });

  it.each([
    ['no body', undefined],
    ['no stats', { content: 'x' }],
    ['null stats (cache hit)', { stats: null }],
    ['no output_language block', { stats: { stop_reason: 'stop' } }],
    ['an unknown status', { stats: { output_language: { status: 'weird' } } }],
  ])('%s → null', (_label, data) => {
    expect(textOutputLanguageStatus(data)).toBeNull();
  });
});

describe('markGeneratedItemFromOutputLanguage', () => {
  const repo = () => ({ setGuardrailStatus: vi.fn(async () => undefined) });

  it('unresolved → WARNED, written once', async () => {
    const contextItems = repo();
    const item = { id: 'item-1', guardrailStatus: null };
    await expect(markGeneratedItemFromOutputLanguage({ contextItems }, item, 'unresolved')).resolves.toBe(true);
    expect(contextItems.setGuardrailStatus).toHaveBeenCalledWith('item-1', GuardrailItemStatus.WARNED, undefined);
    expect(item.guardrailStatus).toBe(GuardrailItemStatus.WARNED);
  });

  it.each(['clean', 'repaired', 'skipped', null, undefined] as const)('%s → no marker', async (status) => {
    const contextItems = repo();
    await expect(markGeneratedItemFromOutputLanguage({ contextItems }, { id: 'item-1' }, status)).resolves.toBe(false);
    expect(contextItems.setGuardrailStatus).not.toHaveBeenCalled();
  });

  it.each([GuardrailItemStatus.WARNED, GuardrailItemStatus.WITHHELD, GuardrailItemStatus.BLOCKED])(
    'never downgrades %s',
    async (existing) => {
      const contextItems = repo();
      const item = { id: 'item-1', guardrailStatus: existing };
      await expect(markGeneratedItemFromOutputLanguage({ contextItems }, item, 'unresolved')).resolves.toBe(false);
      expect(contextItems.setGuardrailStatus).not.toHaveBeenCalled();
      expect(item.guardrailStatus).toBe(existing);
    },
  );
});
