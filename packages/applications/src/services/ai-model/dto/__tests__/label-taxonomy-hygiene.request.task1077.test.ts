/**
 * TASK-1077 — the round-6 NER hygiene keys are writable on the admin PATCH (`labelTaxonomy`):
 * `dropLabels` / `allergyFrom` (labels), `allergyLabel` (a label), `allergyCues` /
 * `valueContextCues` (terms). Validated like the TASK-1075 keys; an unknown key stays refused by the
 * global `forbidNonWhitelisted` pipe (exercised here with the same options).
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { NerLabelTaxonomyHygieneRequest } from '../label-taxonomy-hygiene.request';

const errorsOf = async (body: Record<string, unknown>) =>
  (await validate(plainToInstance(NerLabelTaxonomyHygieneRequest, body), { whitelist: true, forbidNonWhitelisted: true })).map((e) => e.property);

describe('NerLabelTaxonomyHygieneRequest — TASK-1077 keys', () => {
  it('accepts the round-6 keys', async () => {
    expect(
      await errorsOf({
        dropLabels: ['DETAILED_DESCRIPTION', 'HISTORY'],
        allergyLabel: 'ALLERGY',
        allergyCues: ['allergic to', 'allergy to', 'allergies', 'allergy'],
        allergyFrom: ['MEDICATION', 'DISEASE_DISORDER', 'OTHER_ENTITY'],
        valueContextCues: ['bp', 'blood pressure'],
      }),
    ).toEqual([]);
  });

  it.each([
    ['dropLabels', ['not a label']],
    ['dropLabels', ['HISTORY', 'HISTORY']],
    ['allergyLabel', 'has space'],
    ['allergyLabel', ['ALLERGY']],
    ['allergyCues', ['']],
    ['allergyCues', 'allergic to'],
    ['allergyFrom', ['bad-label']],
    ['valueContextCues', ['x'.repeat(101)]],
  ])('refuses %s = %j', async (key, value) => {
    expect(await errorsOf({ [key]: value })).toEqual([key]);
  });

  it('still refuses an undeclared key', async () => {
    expect(await errorsOf({ threshold: 0.5 })).toEqual(['threshold']);
  });
});
