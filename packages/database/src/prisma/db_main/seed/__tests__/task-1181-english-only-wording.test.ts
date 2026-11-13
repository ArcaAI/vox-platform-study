/**
 * TASK-1181 F1 — the shared wording module: the OLD bodies a tenant clone holds are rebuilt from the
 * NEW seeded ones, and pinned by sha256 of the text as it stood before this change (git
 * `ef6332dca`), so the clone-migration script can never match the wrong bytes.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { GM_CARRY_FORWARD_NEW, POLICY_ADDITION, toOldGeneralMedicineContent, toOldPolicyContent } from '../1181-english-only-wording';
import { GENERAL_MEDICINE_SUMMARY_CONTENT } from '../07-prompt-template';
import { ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT } from '../07b-arcaai-clinical-templates';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

describe('TASK-1181 english-only wording', () => {
  it('rebuilds the pre-change General Medicine body byte for byte', () => {
    expect(sha256(toOldGeneralMedicineContent(GENERAL_MEDICINE_SUMMARY_CONTENT))).toBe(
      '2be08f67534ca5970ea5e6904dba313899f6f0663c2a338d2c45ad908016a68b',
    );
    expect(GENERAL_MEDICINE_SUMMARY_CONTENT).toContain(GM_CARRY_FORWARD_NEW);
  });

  it('rebuilds the pre-change output-language policy byte for byte', () => {
    expect(sha256(toOldPolicyContent(ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT))).toBe(
      'd6b6705b4545c98ab7377f316b1d08eba3481cb72ec27955cea31ee11f5cecdc',
    );
    expect(ARCAAI_OUTPUT_LANGUAGE_POLICY_CONTENT).toContain(POLICY_ADDITION);
  });

  it('refuses a body that does not carry the new wording', () => {
    expect(() => toOldGeneralMedicineContent('nothing')).toThrow();
    expect(() => toOldPolicyContent('nothing')).toThrow();
  });
});
