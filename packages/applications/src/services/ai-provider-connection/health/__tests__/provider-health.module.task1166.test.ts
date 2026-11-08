/**
 * TASK-1166 — the health job lives in its OWN module, so importing `AiProviderConnectionServiceModule`
 * (about twenty modules do, some in worker apps that also load `ScheduleModule`) never starts a sweep.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { AiProviderConnectionServiceModule } from '../../ai-provider-connection.service.module';
import { ProviderHealthScheduler, ProviderHealthService, ProviderHealthServiceModule } from '../index';

const providers = (module: object): unknown[] => Reflect.getMetadata('providers', module) ?? [];
// A `forwardRef` import is `{ forwardRef: () => Module }`; unwrap it so the test is order-independent.
const imports = (module: object): unknown[] =>
  ((Reflect.getMetadata('imports', module) ?? []) as unknown[]).map((entry) =>
    typeof (entry as { forwardRef?: unknown })?.forwardRef === 'function' ? (entry as { forwardRef: () => unknown }).forwardRef() : entry,
  );

describe('ProviderHealthServiceModule', () => {
  it('provides the service and the scheduler', () => {
    expect(providers(ProviderHealthServiceModule)).toEqual(expect.arrayContaining([ProviderHealthService, ProviderHealthScheduler]));
  });

  it('imports the connection module for the probe', () => {
    expect(imports(ProviderHealthServiceModule)).toContain(AiProviderConnectionServiceModule);
  });

  it('is the only place the scheduler is provided', () => {
    expect(providers(AiProviderConnectionServiceModule)).not.toContain(ProviderHealthScheduler);
    expect(providers(AiProviderConnectionServiceModule)).not.toContain(ProviderHealthService);
  });
});
