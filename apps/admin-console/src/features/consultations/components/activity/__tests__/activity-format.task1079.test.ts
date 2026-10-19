/**
 * TASK-1079 C1 (D-4 / OD-6) — version provenance reads as words: a change-source label instead of
 * the raw token (never "unknown"), and the author's display name ahead of the actor id.
 */
import { describe, expect, it } from 'vitest';
import { authorLabel, changeSourceLabel, isSynthesizedVersion } from '../activity-format';

describe('changeSourceLabel', () => {
  it('labels the known change sources', () => {
    expect(changeSourceLabel('ai_generated')).toBe('AI generated');
    expect(changeSourceLabel('ai')).toBe('AI generated');
    expect(changeSourceLabel('user_edit')).toBe('Edited by clinician');
    expect(changeSourceLabel('manual')).toBe('Edited by clinician');
    expect(changeSourceLabel('initial')).toBe('Created');
    expect(changeSourceLabel('transcription')).toBe('Transcribed');
  });

  it('humanises an unrecognised source and never shows the literal "unknown"', () => {
    expect(changeSourceLabel('ai_regenerated')).toBe('Ai regenerated');
    expect(changeSourceLabel('unknown')).toBe('Not recorded');
    expect(changeSourceLabel('')).toBe('Not recorded');
    expect(changeSourceLabel(null)).toBe('Not recorded');
  });
});

describe('authorLabel', () => {
  it('prefers the display name the gateway resolved', () => {
    expect(authorLabel({ changedBy: 'u-1', changedByName: 'Dr Asha Menon' })).toEqual({ name: 'Dr Asha Menon', id: 'u-1' });
  });

  it('falls back to the actor id, then to System', () => {
    expect(authorLabel({ changedBy: 'u-1' })).toEqual({ name: 'u-1', id: 'u-1' });
    expect(authorLabel({ changedBy: null })).toEqual({ name: 'System', id: null });
    expect(authorLabel({ changedBy: 'u-3', changedByName: null })).toEqual({ name: 'u-3', id: 'u-3' });
    expect(authorLabel({ changedBy: null, changedByName: '' })).toEqual({ name: 'System', id: null });
  });

  it('ignores a non-string display name', () => {
    expect(authorLabel({ changedBy: 'u-2', changedByName: 42 })).toEqual({ name: 'u-2', id: 'u-2' });
  });
});

describe('isSynthesizedVersion', () => {
  it('reads the gateway flag defensively', () => {
    expect(isSynthesizedVersion({ synthesized: true })).toBe(true);
    expect(isSynthesizedVersion({ synthesized: false })).toBe(false);
    expect(isSynthesizedVersion({})).toBe(false);
    expect(isSynthesizedVersion(undefined)).toBe(false);
  });
});

describe('round 9 (lane U) — AI authorship', () => {
  it('labels ai_model as AI generated', () => {
    expect(changeSourceLabel('ai_model')).toBe('AI generated');
  });
  it('attributes an AI-sourced version to "for <clinician>", not the clinician as author', () => {
    expect(authorLabel({ changedBy: 'u-1', changedByName: 'Sophia Lee', changeSource: 'ai_model' })).toEqual({ name: 'for Sophia Lee', id: 'u-1' });
    expect(authorLabel({ changedBy: null, changeSource: 'ai' })).toEqual({ name: 'System', id: null });
  });
});
