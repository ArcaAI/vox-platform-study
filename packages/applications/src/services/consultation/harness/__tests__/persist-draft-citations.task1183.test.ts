/**
 * TASK-1183 B-1, B-3, B-4 (issue #104) — `persistDraft`, every harness delivery, stores the note
 * without inline citations when the consultation's citation policy is off. The harness's checks
 * already ran on the cited draft; the citations map it sent is kept as sent. On (or no policy
 * wired, or a policy that fails) ⇒ the note byte for byte as today.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../guardrail-notice/__tests__/support/w0-domains')),
}));

import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';
import { HarnessInternalService } from '../harness-internal.service';

const TENANT = '50000000-0000-0000-0000-000000000050';
const CID = '0199a000-0000-7000-8000-0000000000f1';
const NOTE = '## Assessment\nSuspected stable angina [S2 E1].\n\n## Plan\nECG and troponin [S18 E1].';

const createMockCls = () => {
  const store = new Map<string, unknown>();
  return {
    run: vi.fn((...args: unknown[]) => ((args.length === 1 ? args[0] : args[1]) as () => unknown)()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
};

function consultation(): ConsultationEntity {
  return new ConsultationEntity({
    id: CID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-10-13'),
    metadata: { governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-1', workflowDefinitionSlug: 'wf' } },
    degradedReasons: [],
    status: ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.SUMMARIZING,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-13'),
    updatedAt: new Date('2026-10-13'),
    createdBy: 'user-1',
    currentEncounterSeq: 1,
    version: 3,
  } as never);
}


function build(citationPolicy: unknown) {
  const contextItemRepository = {
    findTranscripts: vi.fn(async () => []),
    findCaseNotes: vi.fn(async () => []),
    findWorknotes: vi.fn(async () => []),
    findAttachments: vi.fn(async () => []),
    findByType: vi.fn(async () => []),
    findEncounterArtifact: vi.fn(async () => null),
    findSegments: vi.fn(async () => []),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    create: vi.fn(async (entity: Record<string, unknown>) => entity),
    setGuardrailStatus: vi.fn(async () => undefined),
    updateWithVersion: vi.fn(async () => undefined),
    encryptContentIntoEntity: vi.fn(),
  };
  const positional: unknown[] = [
    contextItemRepository,
    { findById: vi.fn(async () => consultation()) },
    { findByConsultation: vi.fn().mockResolvedValue([]), findByContextItem: vi.fn().mockResolvedValue([]) },
    { findByContextItem: vi.fn(), create: vi.fn(), updateWithVersion: vi.fn(), encryptFieldsIntoEntity: vi.fn() },
    { assemble: vi.fn(async () => ({ systemPrompt: 'S', userPrompt: 'U' })) },
    { findById: vi.fn() },
    { append: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
    createMockCls(),
    ...Array.from({ length: 16 }, () => undefined), // jobService … progressService
    { emit: vi.fn() }, // eventEmitter
    undefined, // routingPolicies
    undefined, // effectiveSettings
    undefined, // dnaReportRepository
    { assertContentWritable: vi.fn(), setProcessing: vi.fn() },
    undefined, // noteComposer
    { findAll: vi.fn(async () => []) },
    undefined, // transcriptionJobs
    NO_ADDONS, // expectedNoteTemplates
    undefined, // userRepository
    undefined, // writingStyles
    undefined, // summaryTrigger
    undefined, // liveEvents
    citationPolicy, // citationPolicy (TASK-1183)
  ];
  const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
  return { service, contextItemRepository };
}

/** The recorded-facts add-on off, so the stored note is exactly what the policy made of the draft. */
const NO_ADDONS = { forConsultation: vi.fn(async () => null), noteAddonsForConsultation: vi.fn(async () => ({ recordedFacts: false })) };
const policy = (answer: unknown) => ({ resolve: vi.fn(async () => (answer instanceof Error ? Promise.reject(answer) : answer)) });

async function stored(citationPolicy: unknown) {
  const built = build(citationPolicy);
  await built.service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: NOTE } as never).catch(() => undefined);
  const [created] = built.contextItemRepository.create.mock.calls[0] as unknown as [{ content: string }];
  return created.content;
}

describe('persistDraft — inline citations (TASK-1183)', () => {
  it('B-1 — off: the stored note has no citation labels', async () => {
    const off = policy({ enabled: false, source: 'agent' });
    expect(await stored(off)).toBe('## Assessment\nSuspected stable angina.\n\n## Plan\nECG and troponin.');
    expect(off.resolve).toHaveBeenCalledWith({ tenantId: TENANT, consultationId: CID });
  });

  it('B-4 — on: the note byte for byte', async () => {
    expect(await stored(policy({ enabled: true, source: 'default' }))).toBe(NOTE);
  });

  it('no policy wired, or a policy that fails: the note byte for byte', async () => {
    expect(await stored(undefined)).toBe(NOTE);
    expect(await stored(policy(new Error('db')))).toBe(NOTE);
  });
});
