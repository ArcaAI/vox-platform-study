import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';
import { ListWorkflowRunsQuery } from '../dto/list-workflow-runs.query';

describe('ListWorkflowRunsQuery.includeSandbox', () => {
  it.each([
    ['true', true],
    ['false', false],
  ])('parses the query string %s as %s', (raw, expected) => {
    const q = plainToInstance(ListWorkflowRunsQuery, { includeSandbox: raw });
    expect(q.includeSandbox).toBe(expected);
  });
});
