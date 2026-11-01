/**
 * TASK-1104 AC-5 / AC-6 / AC-7 — the NOTE_READY / NOTE_FAILED producer.
 *
 * Driven by `processing_changed` lifecycle events, classified by `isNoteReady` (one definition across
 * the SDKs, OD-6): a guardrail hold and a transcript-only stop (TASK-1101) are NOT a ready note.
 * Addressed to `consultation.doctorId`, idempotent on the lifecycle EVENT (version + seq + at), best-effort, and the
 * optional patient name comes from the schema-marked context item into the encrypted body only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARDRAIL_HOLD_REASON, NOTE_READY_REASON, type LifecycleEvent } from '@arcaai/types';
import { NotificationCategory } from '@arcaai/domains';

import { ConsultationNoteNotifier } from '../producers/consultation-note.notifier';
import { NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY } from '../../settings-registry/descriptors/notifications.descriptors';

const TENANT = 'tenant-1';
const CONSULTATION = 'consult-1';

const SCRIBE_DEFINITION = {
  schemaVersion: '1.0',
  kinds: [
    {
      key: 'encounter',
      label: 'Encounter',
      primitive: 'STRUCTURED',
      phiClass: 'PHI',
      cardinality: 'ONE',
      lifecycle: 'PRE',
      producedBy: ['CLIENT'],
      fields: { type: 'object', properties: { doctor_id: { type: 'string' }, patient_name: { type: 'string' } } },
      patientDisplay: { field: 'patient_name' },
    },
  ],
};

function event(overrides: Partial<LifecycleEvent> = {}): LifecycleEvent {
  return {
    type: 'processing_changed',
    consultationId: CONSULTATION,
    status: 'STOPPED',
    processing: 'IDLE',
    processingReason: NOTE_READY_REASON,
    encounterSeq: 2,
    version: 14,
    at: '2026-10-26T09:14:03.000Z',
    seq: 7,
    ...overrides,
  } as LifecycleEvent;
}

function payload(e: LifecycleEvent = event()) {
  return { consultationId: CONSULTATION, tenantId: TENANT, userId: 'doctor-1', timestamp: e.at, event: e };
}

function build(options: { enabled?: unknown; consultation?: Record<string, unknown> | null; definition?: unknown; itemBody?: string | null } = {}) {
  const consultation =
    options.consultation === null
      ? null
      : { id: CONSULTATION, tenantId: TENANT, doctorId: 'doctor-1', patientId: 'MRN-0042', currentEncounterSeq: 3, ...(options.consultation ?? {}) };
  const consultationRepository = { findByIdOrNull: vi.fn(async () => consultation) };
  const contextItemRepository = {
    findLatestContextSchemaVersionId: vi.fn(async () => 'schema-version-1'),
    findLatestByKindKey: vi.fn(async () =>
      options.itemBody === null
        ? null
        : {
            id: 'item-1',
            consultationId: CONSULTATION,
            tenantId: TENANT,
            content: options.itemBody ?? '{"doctor_id":"D-1","patient_name":"  Jane Roe  "}',
          },
    ),
    decryptContentFromEntity: vi.fn(),
  };
  const schemaVersionRepository = {
    findByIdOrNull: vi.fn(async () => ({ id: 'schema-version-1', tenantId: TENANT, definition: options.definition ?? SCRIBE_DEFINITION })),
  };
  const inbox = {
    createSystem: vi.fn(async () => ({ id: 'ready-1', created: true })),
    supersedeNoteFailures: vi.fn(async () => 0),
  };
  const settings = { resolve: vi.fn(() => ({ value: options.enabled ?? true, source: 'code-default' })) };
  const store = new Map<string, unknown>();
  const cls = {
    run: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key: string) => store.get(key)),
  };
  const notifier = new ConsultationNoteNotifier(
    consultationRepository as never,
    contextItemRepository as never,
    schemaVersionRepository as never,
    inbox as never,
    cls as never,
    settings as never,
    undefined,
  );
  const logger = { error: vi.fn(), warn: vi.fn(), log: vi.fn() };
  (notifier as unknown as { logger: typeof logger }).logger = logger;
  return { notifier, consultationRepository, contextItemRepository, schemaVersionRepository, inbox, settings, cls, store, logger };
}

describe('ConsultationNoteNotifier — what counts', () => {
  it('a ready note (STOPPED + IDLE + NOTE_READY) writes exactly one NOTE_READY for consultation.doctorId', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload() as never);

    expect(inbox.createSystem).toHaveBeenCalledTimes(1);
    expect(inbox.createSystem).toHaveBeenCalledWith({
      tenantId: TENANT,
      targetUserId: 'doctor-1',
      category: NotificationCategory.NOTE_READY,
      dedupeKey: `note:${CONSULTATION}:v14:s7:2026-10-26T09:14:03.000Z:NOTE_READY`,
      subject: { type: 'Consultation', id: CONSULTATION },
      data: { consultationId: CONSULTATION, encounterSeq: 2, patientId: 'MRN-0042', lifecycleVersion: 14, processingReason: NOTE_READY_REASON },
      patientDisplayName: 'Jane Roe',
    });
  });

  it('AWAITING_REVIEW outside a guardrail hold is a ready note too (OD-6)', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload(event({ processing: 'AWAITING_REVIEW', processingReason: 'gate_sla_breached' } as never)) as never);

    expect(inbox.createSystem).toHaveBeenCalledWith(expect.objectContaining({ category: NotificationCategory.NOTE_READY }));
  });

  it('a guardrail hold writes nothing', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload(event({ processing: 'AWAITING_REVIEW', processingReason: GUARDRAIL_HOLD_REASON } as never)) as never);

    expect(inbox.createSystem).not.toHaveBeenCalled();
  });

  it('TRANSCRIPT_READY (a stop with no note, TASK-1101) writes nothing', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload(event({ processing: 'IDLE', processingReason: 'TRANSCRIPT_READY' } as never)) as never);

    expect(inbox.createSystem).not.toHaveBeenCalled();
  });

  it('processing FAILED writes one NOTE_FAILED with its own dedupe key', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload(event({ processing: 'FAILED', processingReason: 'SUMMARY_FAILED' } as never)) as never);

    expect(inbox.createSystem).toHaveBeenCalledWith(
      expect.objectContaining({
        category: NotificationCategory.NOTE_FAILED,
        dedupeKey: `note:${CONSULTATION}:v14:s7:2026-10-26T09:14:03.000Z:NOTE_FAILED`,
      }),
    );
    expect(inbox.supersedeNoteFailures).not.toHaveBeenCalled();
  });

  it('only `processing_changed` counts', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload(event({ type: 'stopped' })) as never);
    await notifier.onLifecycleChanged(payload(event({ type: 'approved' })) as never);

    expect(inbox.createSystem).not.toHaveBeenCalled();
  });

  it('a payload with no tenant or no event is ignored', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged({ ...payload(), tenantId: '' } as never);
    await notifier.onLifecycleChanged({ ...payload(), event: undefined } as never);

    expect(inbox.createSystem).not.toHaveBeenCalled();
  });
});

describe('ConsultationNoteNotifier — idempotency and supersede (AC-5, AC-6)', () => {
  it('a re-delivered event carries the same dedupe key (the repository makes it a no-op)', async () => {
    const { notifier, inbox } = build();
    inbox.createSystem.mockResolvedValueOnce({ id: 'ready-1', created: true }).mockResolvedValueOnce({ id: 'ready-1', created: false });

    await notifier.onLifecycleChanged(payload() as never);
    await notifier.onLifecycleChanged(payload() as never);

    const keys = inbox.createSystem.mock.calls.map((c: unknown[]) => (c[0] as { dedupeKey: string }).dedupeKey);
    const key = `note:${CONSULTATION}:v14:s7:2026-10-26T09:14:03.000Z:NOTE_READY`;
    expect(keys).toEqual([key, key]);
  });

  it('a regenerated note at the SAME consultation version is a new write and a new key (setProcessing does not bump the version)', async () => {
    const { notifier, inbox } = build();

    // IDLE + NOTE_READY (v14) → SUMMARIZING → IDLE + NOTE_READY (v14): two lifecycle publishes.
    await notifier.onLifecycleChanged(payload() as never);
    await notifier.onLifecycleChanged(payload(event({ seq: 9, at: '2026-10-26T09:20:41.512Z' })) as never);

    const keys = inbox.createSystem.mock.calls.map((c: unknown[]) => (c[0] as { dedupeKey: string }).dedupeKey);
    expect(new Set(keys).size).toBe(2);
  });

  it('a regenerated note is a new key even when the lifecycle seq is unavailable (Redis down ⇒ seq 0)', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload(event({ seq: 0 })) as never);
    await notifier.onLifecycleChanged(payload(event({ seq: 0, at: '2026-10-26T09:20:41.512Z' })) as never);

    const keys = inbox.createSystem.mock.calls.map((c: unknown[]) => (c[0] as { dedupeKey: string }).dedupeKey);
    expect(new Set(keys).size).toBe(2);
  });

  it('NOTE_READY supersedes the unread NOTE_FAILED of the same consultation + encounter', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload() as never);

    expect(inbox.supersedeNoteFailures).toHaveBeenCalledWith({
      tenantId: TENANT,
      targetUserId: 'doctor-1',
      consultationId: CONSULTATION,
      encounterSeq: 2,
      supersededBy: 'ready-1',
    });
  });

  it('encounterSeq falls back to consultation.currentEncounterSeq', async () => {
    const { notifier, inbox } = build();

    await notifier.onLifecycleChanged(payload(event({ encounterSeq: undefined })) as never);

    expect(inbox.createSystem).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ encounterSeq: 3 }) }));
  });
});

describe('ConsultationNoteNotifier — tenancy and the worker session', () => {
  it('runs under a worker session pinned to the EVENT tenant', async () => {
    const { notifier, store, inbox } = build();
    inbox.createSystem.mockImplementationOnce(async () => {
      expect(store.get('tenantId')).toBe(TENANT);
      expect(store.get('user')).toEqual(expect.objectContaining({ tenantId: TENANT }));
      return { id: 'ready-1', created: true };
    });

    await notifier.onLifecycleChanged(payload() as never);

    expect(inbox.createSystem).toHaveBeenCalled();
  });

  it('a consultation of another tenant, or none, writes nothing', async () => {
    const foreign = build({ consultation: { tenantId: 'tenant-2' } });
    await foreign.notifier.onLifecycleChanged(payload() as never);
    expect(foreign.inbox.createSystem).not.toHaveBeenCalled();

    const missing = build({ consultation: null });
    await missing.notifier.onLifecycleChanged(payload() as never);
    expect(missing.inbox.createSystem).not.toHaveBeenCalled();
  });

  it('a consultation with no doctor writes nothing', async () => {
    const { notifier, inbox } = build({ consultation: { doctorId: '' } });

    await notifier.onLifecycleChanged(payload() as never);

    expect(inbox.createSystem).not.toHaveBeenCalled();
  });
});

describe('ConsultationNoteNotifier — the setting and best-effort (AC-7, AC-12)', () => {
  it('reads the switch for the event tenant; off ⇒ nothing is written or read', async () => {
    const { notifier, inbox, settings, consultationRepository } = build({ enabled: false });

    await notifier.onLifecycleChanged(payload() as never);

    expect(settings.resolve).toHaveBeenCalledWith(NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY, TENANT);
    expect(inbox.createSystem).not.toHaveBeenCalled();
    expect(consultationRepository.findByIdOrNull).not.toHaveBeenCalled();
  });

  it('an unresolvable switch fails open to the default (on)', async () => {
    const { notifier, inbox, settings } = build();
    settings.resolve.mockImplementationOnce(() => {
      throw new Error('settings down');
    });

    await notifier.onLifecycleChanged(payload() as never);

    expect(inbox.createSystem).toHaveBeenCalled();
  });

  it('a write failure is logged and swallowed — never thrown into the lifecycle emitter', async () => {
    const { notifier, inbox, logger } = build();
    inbox.createSystem.mockRejectedValueOnce(new Error('db down: patient Jane Roe'));

    await expect(notifier.onLifecycleChanged(payload() as never)).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ message: 'notification.producer_failed', consultationId: CONSULTATION }));
    // PHI-safe: the error's message is not logged.
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('Jane Roe');
  });
});

describe('ConsultationNoteNotifier — the optional patient name (OD-2 revised)', () => {
  it('reads the marked field of the newest item of the marked kind, under the consultation’s schema version', async () => {
    const { notifier, contextItemRepository, schemaVersionRepository } = build();

    await notifier.onLifecycleChanged(payload() as never);

    expect(contextItemRepository.findLatestContextSchemaVersionId).toHaveBeenCalledWith(CONSULTATION, TENANT);
    expect(schemaVersionRepository.findByIdOrNull).toHaveBeenCalledWith('schema-version-1');
    expect(contextItemRepository.findLatestByKindKey).toHaveBeenCalledWith(CONSULTATION, 'encounter');
  });

  it.each([
    ['no marker in the schema', { definition: { schemaVersion: '1.0', kinds: [{ ...SCRIBE_DEFINITION.kinds[0], patientDisplay: undefined }] } }],
    ['no item of the marked kind', { itemBody: null }],
    ['no value for the field', { itemBody: '{"doctor_id":"D-1"}' }],
    ['a blank value', { itemBody: '{"patient_name":"   "}' }],
    ['a non-string value', { itemBody: '{"patient_name":42}' }],
    ['a body that is not JSON', { itemBody: 'not json' }],
  ])('%s ⇒ no name and no error', async (_label, options) => {
    const { notifier, inbox } = build(options as never);

    await notifier.onLifecycleChanged(payload() as never);

    expect(inbox.createSystem).toHaveBeenCalledWith(expect.objectContaining({ patientDisplayName: null }));
  });

  it('a schema version of another tenant is never read from', async () => {
    const { notifier, inbox, schemaVersionRepository, contextItemRepository } = build();
    schemaVersionRepository.findByIdOrNull.mockResolvedValueOnce({ id: 'schema-version-1', tenantId: 'tenant-2', definition: SCRIBE_DEFINITION });

    await notifier.onLifecycleChanged(payload() as never);

    expect(contextItemRepository.findLatestByKindKey).not.toHaveBeenCalled();
    expect(inbox.createSystem).toHaveBeenCalledWith(expect.objectContaining({ patientDisplayName: null }));
  });

  it('a lookup failure (e.g. decrypt) ⇒ no name, the notification is still written', async () => {
    const { notifier, inbox, contextItemRepository } = build();
    contextItemRepository.findLatestByKindKey.mockRejectedValueOnce(new Error('vault down'));

    await notifier.onLifecycleChanged(payload() as never);

    expect(inbox.createSystem).toHaveBeenCalledWith(expect.objectContaining({ patientDisplayName: null }));
  });

  it('bounds the name to 200 characters', async () => {
    const { notifier, inbox } = build({ itemBody: JSON.stringify({ patient_name: 'x'.repeat(250) }) });

    await notifier.onLifecycleChanged(payload() as never);

    expect((inbox.createSystem.mock.calls[0][0] as { patientDisplayName: string }).patientDisplayName).toHaveLength(200);
  });
});

beforeEach(() => vi.clearAllMocks());
