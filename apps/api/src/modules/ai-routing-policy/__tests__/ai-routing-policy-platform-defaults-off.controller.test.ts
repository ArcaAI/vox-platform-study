/** TASK-1168 AC-10 — GET platform-defaults-off: platform-only, delegates to the service, ahead of `:id`. */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { AiRoutingPolicyAdminController } from '../ai-routing-policy-admin.controller';

const proto = AiRoutingPolicyAdminController.prototype as unknown as Record<string, (...args: never[]) => unknown>;

describe('platform-defaults-off route', () => {
  it('returns the service result unchanged', async () => {
    const shape = [{ taskKey: 'text.generation', count: 1, tenants: [{ id: 'a', name: 'Alpha' }] }];
    const service = { listPlatformDefaultsOff: vi.fn().mockResolvedValue(shape) };
    const controller = new AiRoutingPolicyAdminController(service as never, { get: vi.fn() } as never);
    await expect(controller.listPlatformDefaultsOff()).resolves.toEqual(shape);
    expect(service.listPlatformDefaultsOff).toHaveBeenCalledTimes(1);
  });

  it('is GET platform-defaults-off, before `:id`', () => {
    expect(Reflect.getMetadata(PATH_METADATA, proto.listPlatformDefaultsOff)).toBe('platform-defaults-off');
    expect(Reflect.getMetadata(METHOD_METADATA, proto.listPlatformDefaultsOff)).toBe(RequestMethod.GET);
    const order = Object.getOwnPropertyNames(AiRoutingPolicyAdminController.prototype);
    expect(order.indexOf('listPlatformDefaultsOff')).toBeLessThan(order.indexOf('getById'));
  });

  it('keeps the tenant-overrides guard: manage:AiRoutingPolicy, which no tenant admin holds', () => {
    const permissions = new Reflector().getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [proto.listPlatformDefaultsOff, AiRoutingPolicyAdminController]);
    expect(permissions).toEqual([expect.objectContaining({ subject: 'AiRoutingPolicy', action: 'manage' })]);
  });
});
