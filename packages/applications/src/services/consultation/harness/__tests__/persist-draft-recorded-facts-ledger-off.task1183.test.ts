/**
 * TASK-1183 OD-8 (owner decision 2026-11-24) — with the fact ledger OFF for the consultation, the
 * clinician sees nothing the ledger produced: `persistDraft` appends no "Today's Recorded Facts"
 * block (and keeps none the model wrote), even when the add-on is on and a ledger exists — e.g. one
 * the note composer built on demand only to make an oversized note fit (TASK-1177 OD-7). Ledger on,
 * or a policy that is unwired or fails ⇒ the block exactly as before.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../guardrail-notice/__tests__/support/w0-domains')),
}));

import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';
import { HarnessInternalService } from '../harness-internal.service';
import { RECORDED_FACTS_HEADING } from '../recorded-facts';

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

const SEGMENTS = [
  { id: 'seg-7', segmentSeq: 7, text: 'Yes, I am allergic to penicillin. It gave me a bad rash and swelling of the lips' },
  { id: 'seg-9', segmentSeq: 9, text: 'I take Metformin 500 milligrams twice daily for diabetes' },
  { id: 'seg-17', segmentSeq: 17, text: 'Your blood pressure today is 152/94 and your pulse is 88' },
];

const LEDGER = {
  schema: 'hope.fact_ledger.v1',
  consultationId: CID,
  encounterSeq: 1,
  inputDigest: 'sha256:x',
  sources: SEGMENTS.map((s) => ({ segmentId: s.id, versionNumber: 1, label: `S${s.segmentSeq}` })),
  attachmentSources: [],
  agent: { slug: 'fact-ledger-extraction', version: 2 },
  model: 'm',
  createdAt: '2026-10-13T06:14:13.271Z',
  facts: [
    {
      factId: 'E1-F1',
      kind: 'allergy',
      key: 'allergy:penicillin',
      statement: 'Allergic to penicillin (rash, lip swelling).',
      critical: true,
      numbers: [],
      aliases: [],
      citations: ['seg-7'],
    },
    {
      factId: 'E1-F2',
      kind: 'medication',
      key: 'medication:metformin',
      statement: 'Metformin 500 mg twice daily.',
      critical: true,
      numbers: [],
      aliases: [],
      citations: ['seg-9'],
    },
    {
      factId: 'E1-F6',
      kind: 'vital',
      key: 'vital:blood_pressure',
      statement: 'Blood pressure is 152/94.',
      critical: false,
      numbers: [],
      aliases: [],
      citations: ['seg-17'],
    },
  ],
  stats: { segmentCount: 3, attachmentCount: 0, factCount: 3, criticalCount: 2, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
};

const EXPECTED_BLOCK = [
  `## ${RECORDED_FACTS_HEADING}`,
  "Listed by code from a model's extraction of this visit's transcript — verify before signing.",
  'Vitals: BP 152/94 mmHg [S17 E1] · HR 88 bpm [S17 E1]',
  'Allergies:',
  '- Allergic to penicillin (rash, lip swelling). [S7 E1]',
  'Medications:',
  '- Metformin 500 mg twice daily. [S9 E1]',
].join('\n');

function build(options: { drafts?: Array<Record<string, unknown>>; ledgerFails?: boolean; resolver?: unknown; ledgerPolicy?: unknown } = {}) {
  const drafts = options.drafts ?? [];
  const contextItemRepository = {
    findTranscripts: vi.fn(async () => []),
    findCaseNotes: vi.fn(async () => []),
    findWorknotes: vi.fn(async () => []),
    findAttachments: vi.fn(async () => []),
    findByType: vi.fn(async (_cid: string, type: string) => (type === ContextItemType.RAW_SUMMARY ? drafts : [])),
    findEncounterArtifact: vi.fn(async (_cid: string, type: string, seq: number) => {
      if (options.ledgerFails) throw new Error('vault unavailable');
      return type === ContextItemType.FACT_LEDGER && seq === 1
        ? { id: 'ledger-1', type, encounterSeq: 1, content: JSON.stringify(LEDGER), currentVersionNumber: 1 }
        : null;
    }),
    findSegments: vi.fn(async (_cid: string, filters?: { encounterSeq?: number }) =>
      filters?.encounterSeq === 1
        ? SEGMENTS.map((s) => ({
            id: s.id,
            type: ContextItemType.TRANSCRIPT_SEGMENT,
            encounterSeq: 1,
            segmentSeq: s.segmentSeq,
            currentVersionNumber: 1,
            content: s.text,
          }))
        : [],
    ),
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
    options.resolver, // expectedNoteTemplates
    undefined, // userRepository
    undefined, // writingStyles
    undefined, // summaryTrigger
    undefined, // liveEvents
    undefined, // citationPolicy (TASK-1183)
    undefined, // modelGates (TASK-1188)
    options.ledgerPolicy, // ledgerPolicy (TASK-1183 OD-8)
  ];
  const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
  return { service, contextItemRepository };
}

const ADDON_ON = { forConsultation: vi.fn(async () => null), noteAddonsForConsultation: vi.fn(async () => ({ recordedFacts: true })) };
const ledgerPolicy = (answer: unknown) => ({ resolve: vi.fn(async () => (answer instanceof Error ? Promise.reject(answer) : answer)) });

async function stored(policy: unknown, content = NOTE) {
  const built = build({ resolver: ADDON_ON, ledgerPolicy: policy });
  await built.service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content } as never).catch(() => undefined);
  const [created] = built.contextItemRepository.create.mock.calls[0] as unknown as [{ content: string }];
  return { content: created.content, repo: built.contextItemRepository };
}

describe('persistDraft — Recorded Facts follow the fact-ledger policy (TASK-1183 OD-8)', () => {
  it('ledger OFF (a rescue ledger exists): no block, and the ledger is not read for it', async () => {
    const off = ledgerPolicy({ enabled: false, source: 'agent', extractorAgentSlug: 'fact-ledger-extraction', workflowDefinitionSlug: 'wf' });
    const { content, repo } = await stored(off);
    expect(content).toBe(NOTE);
    expect(repo.findEncounterArtifact).not.toHaveBeenCalled();
    expect(off.resolve).toHaveBeenCalledWith({ tenantId: TENANT, consultationId: CID });
  });

  it('ledger OFF: a recorded-facts section the model wrote itself is not kept either', async () => {
    const off = ledgerPolicy({ enabled: false, source: 'tenant', extractorAgentSlug: 'fact-ledger-extraction', workflowDefinitionSlug: null });
    expect((await stored(off, `${NOTE}\n\n${EXPECTED_BLOCK}`)).content).toBe(NOTE);
  });

  it('ledger ON: the block exactly as before', async () => {
    const on = ledgerPolicy({ enabled: true, source: 'default', extractorAgentSlug: 'fact-ledger-extraction', workflowDefinitionSlug: null });
    expect((await stored(on)).content).toBe(`${NOTE}\n\n${EXPECTED_BLOCK}`);
  });

  it('no policy wired, or a policy that fails: the block exactly as before', async () => {
    expect((await stored(undefined)).content).toBe(`${NOTE}\n\n${EXPECTED_BLOCK}`);
    expect((await stored(ledgerPolicy(new Error('db')))).content).toBe(`${NOTE}\n\n${EXPECTED_BLOCK}`);
  });
});
