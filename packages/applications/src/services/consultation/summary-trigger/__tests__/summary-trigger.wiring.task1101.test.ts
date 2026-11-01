/**
 * TASK-1101 — every consumer injects `ISummaryTriggerService` optional + trailing, and an UNWIRED
 * consumer keeps its pre-1101 (auto_on_stop) behaviour. With the platform default flipped to
 * `manual` (OD-1), a module that forgot the import would silently keep writing notes on stop. This
 * pins that every module providing a consumer imports `SummaryTriggerModule` (which provides and
 * exports the token).
 */
import { describe, expect, it } from 'vitest';
import { MODULE_METADATA } from '@nestjs/common/constants';
// Through the PACKAGE ENTRY, the order production evaluates these files in. The barrels form an
// import cycle (`interfaces` → `services`), so a module imported in a different order can see a
// sibling module as `undefined` at decoration time — which Nest refuses at boot. The undefined-import
// assertion below pins that the entry order resolves every import of these modules.
import * as applications from '../../../../index';

const pkg = applications as unknown as Record<string, object>;
const imports = (module: object): unknown[] => (Reflect.getMetadata(MODULE_METADATA.IMPORTS, module) as unknown[] | undefined) ?? [];

describe('TASK-1101 — SummaryTriggerModule is wired wherever a consumer is provided', () => {
  it('provides and exports the ISummaryTriggerService token', () => {
    const exported = (Reflect.getMetadata(MODULE_METADATA.EXPORTS, pkg.SummaryTriggerModule) as unknown[]) ?? [];
    expect(exported).toContain(pkg.ISummaryTriggerService);
  });

  it.each([
    ['ConsultationLifecycleModule', 'stop'],
    ['TranscriptRecordServiceModule', 'pending stop'],
    ['ConsultationJobServiceModule', 'auto pipeline handler'],
    ['HarnessInternalServiceModule', 're-finalise, governed settle'],
    ['LiveDocumentationServiceModule', 'live handoff'],
    ['NoteGenerationServiceModule', 'MANUAL_REQUEST'],
    ['ConsultationServiceModule', 'stamp at open'],
  ])('%s (%s) imports SummaryTriggerModule, and no import resolves to undefined', (name) => {
    const module = pkg[name];
    expect(module).toBeDefined();
    expect(imports(module)).toContain(pkg.SummaryTriggerModule);
    expect(imports(module).filter((entry) => entry === undefined)).toEqual([]);
  });
});
