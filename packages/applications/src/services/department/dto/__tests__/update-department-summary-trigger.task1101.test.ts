/** TASK-1101 e2e-fix — `If-Match` drives OCC; the body `expectedVersion` is optional. */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateDepartmentSummaryTriggerRequest } from '../update-department-summary-trigger.request';

const errorsOf = async (body: object) => (await validate(plainToInstance(UpdateDepartmentSummaryTriggerRequest, body))).map((e) => e.property);

describe('UpdateDepartmentSummaryTriggerRequest', () => {
  it('accepts a body with no expectedVersion (header-driven)', async () => {
    expect(await errorsOf({ summaryTrigger: 'MANUAL' })).toEqual([]);
    expect(await errorsOf({ summaryTrigger: null })).toEqual([]);
  });
  it('still validates expectedVersion when present', async () => {
    expect(await errorsOf({ summaryTrigger: 'MANUAL', expectedVersion: 0 })).toEqual(['expectedVersion']);
    expect(await errorsOf({ summaryTrigger: 'MANUAL', expectedVersion: 3 })).toEqual([]);
  });
});
