/**
 * `TelemetryController` — the browser OTLP ingest routes.
 *
 * The controller only maps the request onto the service; every rule (size, type, attribute
 * stamping, drop-on-failure) is the service's and is pinned in `telemetry-ingest.service.test.ts`.
 * What is pinned HERE is the route declaration: path, status, and the authorization shape every
 * credential class depends on — plus the boot audits that would refuse startup over it.
 */
import { HttpStatus, RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ModulesContainer } from '@nestjs/core/injector/modules-container';
import { API_KEY_FORBIDDEN, API_KEY_REQUIRED_SCOPES, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { auditEveryApiKeyReachableRouteDeclaresScopes } from '../../../bootstrap/api-key-surface-audit';
import { auditBusinessPlaneApiKeyExemptions } from '../../../bootstrap/business-plane-apikey-exemptions-audit';
import { auditServiceAccountReachableRoutesAreDeclared } from '../../../bootstrap/service-account-surface-audit';
import { API_TAGS_BY_NAME } from '../../../openapi/tags';
import { TelemetryController } from '../telemetry.controller';

// `@nestjs/swagger` does not export its constants barrel; these are its metadata keys verbatim.
const DECORATORS = { API_TAGS: 'swagger/apiUseTags', API_OPERATION: 'swagger/apiOperation', API_RESPONSE: 'swagger/apiResponse' } as const;

const service = { ingest: vi.fn() };
const make = () => new TelemetryController(service as never);

const body = { resourceSpans: [] };
const raw = Buffer.from(JSON.stringify(body));

beforeEach(() => {
  vi.clearAllMocks();
  service.ingest.mockResolvedValue({ outcome: 'forwarded' });
});

describe('delegation', () => {
  it('hands the traces body, its content type and its RAW byte length to the service, and answers {}', async () => {
    const req = { headers: { 'content-type': 'application/json' }, body, rawBody: raw } as never;

    await expect(make().traces(req)).resolves.toEqual({});
    expect(service.ingest).toHaveBeenCalledWith('traces', { contentType: 'application/json', byteLength: raw.length, body });
  });

  it('routes logs to the logs signal, falling back to Content-Length when no raw body was captured', async () => {
    const req = { headers: { 'content-type': 'application/json', 'content-length': '42' }, body } as never;

    await make().logs(req);
    expect(service.ingest).toHaveBeenCalledWith('logs', { contentType: 'application/json', byteLength: 42, body });
  });

  it('answers {} on a drop too — telemetry never fails the client', async () => {
    service.ingest.mockResolvedValue({ outcome: 'dropped', reason: 'collector-unset' });
    const req = { headers: { 'content-type': 'application/json' }, body, rawBody: raw } as never;

    await expect(make().traces(req)).resolves.toEqual({});
  });
});

describe('route declarations', () => {
  const proto = TelemetryController.prototype;

  it('mounts POST telemetry/v1/traces and telemetry/v1/logs, both 202', () => {
    expect(Reflect.getMetadata(PATH_METADATA, TelemetryController)).toBe('telemetry');
    expect(Reflect.getMetadata(PATH_METADATA, proto.traces)).toBe('v1/traces');
    expect(Reflect.getMetadata(PATH_METADATA, proto.logs)).toBe('v1/logs');
    for (const handler of [proto.traces, proto.logs]) {
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(HttpStatus.ACCEPTED);
    }
  });

  it('is reachable by every credential class: bare @Authorize(), telemetry:write, svc:telemetry:write', () => {
    const reflector = new Reflector();
    // `[]` is a bare `@Authorize()` — authenticated, no subject — and is NOT the same as no metadata.
    expect(reflector.get(REQUIRED_PERMISSIONS_KEY, TelemetryController)).toEqual([]);
    expect(reflector.get(API_KEY_REQUIRED_SCOPES, TelemetryController)).toEqual(['telemetry:write']);
    expect(reflector.get(SERVICE_ACCOUNT_REQUIRED_SCOPES, TelemetryController)).toEqual(['svc:telemetry:write']);
    expect(reflector.get(API_KEY_FORBIDDEN, TelemetryController)).toBeFalsy();
  });

  it('is documented: a declared business-plane tag, a summary + description, and 4xx responses on each route', () => {
    const tags = Reflect.getMetadata(DECORATORS.API_TAGS, TelemetryController) as string[];
    expect(tags).toEqual(['telemetry']);
    expect(API_TAGS_BY_NAME.get('telemetry')?.plane).toBe('business');

    for (const handler of [proto.traces, proto.logs]) {
      const op = Reflect.getMetadata(DECORATORS.API_OPERATION, handler) as { summary?: string; description?: string };
      expect(op.summary?.length).toBeGreaterThan(0);
      expect(op.description?.length).toBeGreaterThan(0);
      const responses = Reflect.getMetadata(DECORATORS.API_RESPONSE, handler) as Record<string, unknown>;
      for (const status of ['202', '400', '401', '413', '415']) expect(Object.keys(responses)).toContain(status);
    }
  });

  describe('the boot audits that can refuse startup', () => {
    function fakeApp(controllers: Array<new (...args: never[]) => unknown>) {
      const wrappers = controllers.map((ControllerClass) => ({ metatype: ControllerClass, instance: Object.create(ControllerClass.prototype) }));
      const modulesContainer = new Map([['synthetic', { controllers: new Map(wrappers.map((w, i) => [String(i), w])) }]]);
      const reflector = new Reflector();
      return {
        get(token: unknown) {
          if (token === ModulesContainer) return modulesContainer;
          if (token === Reflector) return reflector;
          throw new Error('unexpected token');
        },
      } as never;
    }

    it('passes the API-key surface, business-plane exemption and service-account declaration audits', () => {
      const app = fakeApp([TelemetryController]);
      expect(() => auditEveryApiKeyReachableRouteDeclaresScopes(app)).not.toThrow();
      expect(() => auditBusinessPlaneApiKeyExemptions(app)).not.toThrow();
      expect(() => auditServiceAccountReachableRoutesAreDeclared(app)).not.toThrow();
    });
  });
});
