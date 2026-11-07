import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { API_KEY_FORBIDDEN, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { GuardrailModelSelectionController } from '../guardrail-model-selection.controller';

/** TASK-1161 — the four `admin/guardrail/model-selection` routes (AC-11). The real gate is the service's; see its tests and the e2e spec. */
type Proto = Record<string, (...args: unknown[]) => unknown>;
const proto = GuardrailModelSelectionController.prototype as unknown as Proto;
const reflector = new Reflector();

describe('GuardrailModelSelectionController (TASK-1161)', () => {
  it('mounts under admin/guardrail/model-selection and takes no tenant', () => {
    expect(Reflect.getMetadata(PATH_METADATA, GuardrailModelSelectionController)).toBe('admin/guardrail/model-selection');
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, GuardrailModelSelectionController)).toBe(true);
  });

  it.each([
    ['list', RequestMethod.GET, '/', 'read'],
    ['test', RequestMethod.POST, 'test', 'read'],
    ['apply', RequestMethod.PUT, '/', 'update'],
    ['restore', RequestMethod.POST, 'restore', 'update'],
  ] as const)('%s', (name, method, path, action) => {
    const handler = proto[name] as (...args: unknown[]) => unknown;
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
    expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [handler, GuardrailModelSelectionController])).toEqual([
      { action, subject: 'AiModel' },
    ]);
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_REQUIRED_SCOPES, handler)).toEqual(['svc:admin:guardrail:manage']);
  });

  it('delegates to the service', async () => {
    const service = { list: vi.fn(async () => 'l'), test: vi.fn(async () => 't'), apply: vi.fn(async () => 'a'), restore: vi.fn(async () => 'r') };
    const controller = new GuardrailModelSelectionController(service as never);
    await expect(controller.list()).resolves.toBe('l');
    await expect(controller.test({} as never)).resolves.toBe('t');
    await expect(controller.apply({} as never)).resolves.toBe('a');
    await expect(controller.restore({} as never)).resolves.toBe('r');
  });
});
