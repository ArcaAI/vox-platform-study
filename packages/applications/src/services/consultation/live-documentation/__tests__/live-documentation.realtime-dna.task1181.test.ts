/**
 * TASK-1181 OD-13…OD-19 — the REALTIME lane binds the clinician's DNA texts.
 *
 * Before this, `realtimeRunContext` published the nine pre-summary names and no DNA text, so an agent
 * whose instruction binds `{{context.dna_redaction_rules_text}}` with no `default("")` (BCMCH's eight
 * specialty agents) degraded with `prompt_variable_unresolved` on EVERY flush.
 *
 * The owner's decision:
 *  - the realtime lane resolves the texts through the SAME chain and gates the durable handoff uses;
 *  - ONLY the two text strings — no rule objects, no `dna_style_id` (OD-15);
 *  - once per consultation, memoised on the session (OD-16);
 *  - an absent text, a load error, or a first-flush load past the 2 s cap binds `''` (OD-14, OD-17);
 *  - and the handoff binds `''` for an absent text too, instead of omitting it (OD-14).
 */
import { Logger } from '@nestjs/common';
import { renderTemplate } from '@arcaai/workflow-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';
import {
  CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT,
  CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY,
  CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MAX,
  CONSULTATION_REALTIME_SETTINGS,
} from '../../../settings-registry/descriptors/consultation-realtime.descriptors';

const TENANT = 'tenant-1181';
const CID = 'consultation-1181';
const RULE = { id: 'r1', type: 'remove', match: 'literal', pattern: 'ward 7' };
const STYLE = 'Terse. Abbreviates freely.';
const ROW = {
  id: CID,
  tenantId: TENANT,
  patientId: 'patient-1181',
  doctorId: 'doctor-1181',
  departmentId: 'dept-1181',
  parentConsultationId: null,
  status: 'RECORDING',
  metadata: null,
  createdAt: new Date('2026-11-18T09:00:00.000Z'),
};

interface Style {
  styleText: string | null;
  rulesText: string | null;
}

function style({ styleText, rulesText }: Style) {
  return { resolvedFrom: 'doctor', profileKind: 'house', profileId: 'hs-1', styleText, rulesText, rulesOnly: false };
}

/** The production constructor, wired with just enough for the start path and the run context. */
function buildService(resolveWritingStyle: (...args: unknown[]) => Promise<unknown>) {
  const args: unknown[] = new Array(29).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = {
    get: vi.fn(async () => null),
    set: vi.fn(),
    setex: vi.fn(),
    publish: vi.fn(),
    del: vi.fn(),
    eval: vi.fn(),
    sadd: vi.fn(),
    srem: vi.fn(),
    smembers: vi.fn(async () => []),
    expire: vi.fn(),
  };
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[5] = {
    findByType: vi.fn(async () => []),
    findLatestByKindKey: vi.fn(async () => null),
    decryptContentFromEntity: vi.fn(),
  };
  args[15] = { findById: vi.fn(async (id: string) => (id === CID ? ROW : Promise.reject(new Error('DataNotFound')))) };
  args[28] = { findById: vi.fn(async () => ({ id: 'dept-1181', name: 'Rheumatology' })) };
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);

  const writingStyles = { resolveWritingStyle: vi.fn(resolveWritingStyle) };
  const logger = { warn: vi.fn(), log: vi.fn(), error: vi.fn(), debug: vi.fn(), verbose: vi.fn() };
  Object.assign(service as unknown as Record<string, unknown>, {
    logger,
    writingStyles,
    houseStyleRepository: { findByIdOrNull: vi.fn(async (id: string) => ({ id, tenantId: TENANT, redactionRules: { rules: [RULE] } })) },
    dnaReportRepository: { findByIdOrNull: vi.fn(async () => null), findLatestForDoctor: vi.fn(async () => null) },
    configResolver: {
      resolveEffectiveDnaStyleEnabled: vi.fn(async () => ({ effective: true })),
      resolveEffectiveDnaRedactionEnabled: vi.fn(async () => ({ effective: true })),
    },
  });
  return { service, writingStyles, logger };
}

type Internals = {
  ensureSubstrateResolved(session: Record<string, unknown>): Promise<boolean>;
  realtimeRunContext(session: Record<string, unknown>): Promise<{ trigger: Record<string, unknown> & { context: Record<string, unknown> } }>;
  resolveHandoffDnaContext(consultation: unknown): Promise<Record<string, unknown>>;
};
const internals = (service: LiveDocumentationService) => service as unknown as Internals;

async function started(service: LiveDocumentationService) {
  const session: Record<string, unknown> = { consultationId: CID, tenantId: TENANT };
  await internals(service).ensureSubstrateResolved(session);
  return session;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('TASK-1181 — the realtime lane binds the DNA texts', () => {
  it('T1 (AC-1): both texts are published, flat and nested, equal to the handoff; no rule objects or style id (OD-15)', async () => {
    const { service } = buildService(async () => style({ styleText: STYLE, rulesText: '- Remove "ward 7"' }));
    const session = await started(service);

    const { trigger } = await internals(service).realtimeRunContext(session);
    const handoff = await internals(service).resolveHandoffDnaContext(ROW);

    expect(trigger.context.dna_style_text).toBe(STYLE);
    expect(trigger.context.dna_redaction_rules_text).toEqual(expect.stringContaining('ward 7'));
    expect(trigger.context.dna_style_text).toBe(handoff.dna_style_text);
    expect(trigger.context.dna_redaction_rules_text).toBe(handoff.dna_redaction_rules_text);
    // BUG-1149 — flat AND nested.
    expect(trigger.dna_style_text).toBe(STYLE);
    expect(trigger.dna_redaction_rules_text).toBe(trigger.context.dna_redaction_rules_text);
    for (const key of ['dna_redaction_rules', 'dna_style_id']) {
      expect(trigger.context).not.toHaveProperty(key);
      expect(trigger).not.toHaveProperty(key);
    }
  });

  it("T2 (AC-2): the gates reach the chain per text, and a gated-off text binds '' while the other stays", async () => {
    const { service, writingStyles } = buildService(async () => style({ styleText: STYLE, rulesText: null }));
    Object.assign(service as unknown as Record<string, unknown>, {
      configResolver: {
        resolveEffectiveDnaStyleEnabled: vi.fn(async () => ({ effective: true })),
        resolveEffectiveDnaRedactionEnabled: vi.fn(async () => ({ effective: false })),
      },
    });
    const session = await started(service);

    const { trigger } = await internals(service).realtimeRunContext(session);

    expect(writingStyles.resolveWritingStyle).toHaveBeenCalledWith(expect.objectContaining({ doctorId: 'doctor-1181' }), {
      styleOn: true,
      redactionOn: false,
    });
    expect(trigger.context.dna_style_text).toBe(STYLE);
    expect(trigger.context.dna_redaction_rules_text).toBe('');
  });

  it("T2b (AC-2): style gated off, rules on ⇒ style '' and the rules text present", async () => {
    const { service } = buildService(async () => style({ styleText: null, rulesText: '- Remove "ward 7"' }));
    const session = await started(service);

    const { trigger } = await internals(service).realtimeRunContext(session);

    expect(trigger.context.dna_style_text).toBe('');
    expect(trigger.context.dna_redaction_rules_text).toEqual(expect.stringContaining('ward 7'));
  });

  it('T3 (AC-3, OD-16): resolved ONCE per consultation, however many flushes — racing ones included', async () => {
    const { service, writingStyles } = buildService(async () => style({ styleText: STYLE, rulesText: null }));
    const session = await started(service);

    await Promise.all([internals(service).realtimeRunContext(session), internals(service).realtimeRunContext(session)]);
    await internals(service).realtimeRunContext(session);

    expect(writingStyles.resolveWritingStyle).toHaveBeenCalledTimes(1);
  });

  it("T4 (AC-4, OD-17): a load error binds '' for both and logs ids only, never the text", async () => {
    const { service, logger } = buildService(async () => {
      throw new Error('decrypt failed for "SECRET-RULE-TEXT"');
    });
    const session = await started(service);

    const { trigger } = await internals(service).realtimeRunContext(session);

    expect(trigger.context.dna_style_text).toBe('');
    expect(trigger.context.dna_redaction_rules_text).toBe('');
    expect(logger.warn).toHaveBeenCalled();
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('SECRET-RULE-TEXT');
  });

  it("T4b (OD-17): with the setting absent the cap is the 2 s default; past it the flush binds '' and a LATER flush picks the value up", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let release: (value: unknown) => void = () => undefined;
    const { service, writingStyles } = buildService(() => new Promise((resolve) => (release = resolve)));
    const session = await started(service);

    const first = internals(service).realtimeRunContext(session);
    await vi.advanceTimersByTimeAsync(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT);
    const firstContext = (await first).trigger.context;

    expect(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT).toBe(2000);
    expect(firstContext.dna_style_text).toBe('');
    expect(firstContext.dna_redaction_rules_text).toBe('');

    release(style({ styleText: STYLE, rulesText: null }));
    const later = (await internals(service).realtimeRunContext(session)).trigger.context;

    expect(later.dna_style_text).toBe(STYLE);
    expect(writingStyles.resolveWritingStyle).toHaveBeenCalledTimes(1);
  });

  it('T4c (OD-17, governed): a configured cap is honoured, resolved for the session tenant ONCE per consultation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { service } = buildService(() => new Promise(() => undefined));
    const resolveEffective = vi.fn(async (key: string) =>
      key === CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY ? { value: 5_000, sourceScope: 'tenant' } : { value: undefined, sourceScope: 'code-default' },
    );
    Object.assign(service as unknown as Record<string, unknown>, { effectiveSettings: { resolveEffective } });
    const session = await started(service);

    let settled = false;
    const first = internals(service)
      .realtimeRunContext(session)
      .then((run) => {
        settled = true;
        return run;
      });
    // Past the 2 s DEFAULT the flush is still waiting: the configured 5 s governs.
    await vi.advanceTimersByTimeAsync(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT + 500);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000 - CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT - 500);
    expect((await first).trigger.context.dna_style_text).toBe('');

    const second = internals(service).realtimeRunContext(session);
    await vi.advanceTimersByTimeAsync(5_000);
    await second;

    const capReads = resolveEffective.mock.calls.filter(([key]) => key === CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY);
    expect(capReads).toEqual([[CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY, { tenantId: TENANT }]]);
  });

  it('T4d: a failing settings read falls back to the 2 s default and never fails the flush', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { service } = buildService(() => new Promise(() => undefined));
    const resolveEffective = vi.fn(async (key: string) => {
      if (key === CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY) throw new Error('settings down');
      return { value: undefined, sourceScope: 'code-default' };
    });
    Object.assign(service as unknown as Record<string, unknown>, { effectiveSettings: { resolveEffective } });
    const session = await started(service);

    const first = internals(service).realtimeRunContext(session);
    await vi.advanceTimersByTimeAsync(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_DEFAULT);

    expect((await first).trigger.context.dna_redaction_rules_text).toBe('');
  });

  it('T5 (AC-5): an undefaulted `{{context.dna_redaction_rules_text}}` renders with rules AND without them', async () => {
    const template = "Clinician's redaction guidance: {{context.dna_redaction_rules_text}}";
    const withRules = buildService(async () => style({ styleText: null, rulesText: '- Remove "ward 7"' }));
    const without = buildService(async () => style({ styleText: null, rulesText: null }));

    const scopeOf = async (built: ReturnType<typeof buildService>) => {
      const { trigger } = await internals(built.service).realtimeRunContext(await started(built.service));
      return { trigger, context: trigger.context };
    };

    expect(renderTemplate(template, await scopeOf(withRules))).toContain('ward 7');
    expect(renderTemplate(template, await scopeOf(without))).toBe("Clinician's redaction guidance: ");
  });

  it('T6 (PHI): the session stats snapshot written to Redis carries no DNA text', async () => {
    const { service } = buildService(async () => style({ styleText: STYLE, rulesText: '- Remove "ward 7"' }));
    const session = await started(service);
    await internals(service).realtimeRunContext(session);
    const cache = (service as unknown as { cacheService: { setex: ReturnType<typeof vi.fn> } }).cacheService;

    await (service as unknown as { publishStats(s: unknown, m: Record<string, unknown>): Promise<void> }).publishStats(
      { ...session, sessionId: 's-1', startedAt: Date.now(), flushCount: 1, staleDropCount: 0 },
      {
        generation: 1,
        textLatencyMs: 1,
        nlpLatencyMs: 1,
        textFailed: false,
        nlpFailed: false,
        entityCount: 0,
        sectionCount: 0,
        summaryChars: 0,
        noteChurnChars: 0,
        turnSectionsAppended: 0,
        turnSectionsRewritten: 0,
        turnRefusedRewrites: 0,
        turnDegraded: false,
        flushFailed: false,
      },
    );

    const written = JSON.stringify(cache.setex.mock.calls);
    expect(cache.setex).toHaveBeenCalled();
    expect(written).not.toContain(STYLE);
    expect(written).not.toContain('ward 7');
  });
});

describe('TASK-1181 OD-14 — the durable handoff binds an absent text as the empty string', () => {
  it("T8: nothing resolved ⇒ both texts '' (and still no rule objects or style id)", async () => {
    const { service } = buildService(async () => style({ styleText: null, rulesText: null }));

    const context = await internals(service).resolveHandoffDnaContext(ROW);

    expect(context).toEqual({ dna_style_text: '', dna_redaction_rules_text: '' });
  });

  it("T8b: a chain error ⇒ both texts '', the error logged without text", async () => {
    const { service, logger } = buildService(async () => {
      throw new Error('boom "SECRET-RULE-TEXT"');
    });

    const context = await internals(service).resolveHandoffDnaContext(ROW);

    expect(context).toEqual({ dna_style_text: '', dna_redaction_rules_text: '' });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('SECRET-RULE-TEXT');
  });
});

describe('consultation.realtime.dnaLoadCapMs descriptor', () => {
  const descriptor = CONSULTATION_REALTIME_SETTINGS.find((d) => d.key === CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY);

  it('is a tenant → SYSTEM open-to-default global-kv knob defaulting to 2 s', () => {
    expect(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_KEY).toBe('consultation.realtime.dnaLoadCapMs');
    expect(descriptor).toMatchObject({
      tier: 'global-kv',
      dataType: 'number',
      maxScope: 'tenant',
      globalOnly: false,
      failMode: 'open-to-default',
      default: 2_000,
    });
  });

  it('accepts a positive whole number of milliseconds up to the max and refuses the rest', () => {
    const validate = descriptor!.validate!;
    expect(CONSULTATION_REALTIME_DNA_LOAD_CAP_MS_MAX).toBe(10_000);
    expect(validate(1)).toBeUndefined();
    expect(validate(2_000)).toBeUndefined();
    expect(validate(10_000)).toBeUndefined();
    expect(validate(0)).toEqual(expect.any(String));
    expect(validate(10_001)).toEqual(expect.any(String));
    expect(validate(1_500.5)).toEqual(expect.any(String));
    expect(validate('2000')).toEqual(expect.any(String));
  });
});
