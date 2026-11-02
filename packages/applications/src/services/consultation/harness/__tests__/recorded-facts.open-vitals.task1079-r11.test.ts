/**
 * TASK-1079 round 11 (lane K) — the revisit's open vitals reach "Today's Recorded Facts".
 *
 * e2e r11, consultation 01a15306-…: encounter 2's `open` sent `{ bloodPressure: '142/90', heartRate: 78 }`.
 * The DB holds it as a STRUCTURED `vitals` item on encounter 2 (01a15308-5e13-…, encounterSeq 2), and the
 * composed plan cached in Redis carried it ("[R1] Measured vitals: BP 142/90 mmHg · HR 78 bpm" and the
 * Today line "Vitals measured for the current visit (Encounter 2, …)"). The model still wrote "Not
 * discussed" under Clinical Examination Updates, and the code-built block — read off the fact ledgers
 * only — showed just "Earlier today (Encounter 1): Vitals: BP 150/95 mmHg [S8 E1]": the visit's own
 * measured readings were in no part of the stored note.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../../guardrail-notice/__tests__/support/w0-domains')),
}));

import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';
import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { HarnessInternalService } from '../harness-internal.service';
import { loadOpenVitals, renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

type Segment = { id: string; seq: number; text: string };

function encounter(
  seq: number,
  segments: Segment[],
  facts: Array<Pick<LedgerFact, 'factId' | 'key' | 'kind' | 'statement' | 'citations'>>,
): RecordedFactsEncounter {
  return { ledger: ledger(seq, segments, facts), current: new Map(segments.map((s) => [s.id, { versionNumber: 1, text: s.text }])) };
}

function ledger(
  seq: number,
  segments: Segment[],
  facts: Array<Pick<LedgerFact, 'factId' | 'key' | 'kind' | 'statement' | 'citations'>>,
): FactLedgerV1 {
  return {
    schema: 'hope.fact_ledger.v1',
    consultationId: CID,
    encounterSeq: seq,
    inputDigest: `sha256:${seq}`,
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.seq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 1 },
    model: 'm',
    createdAt: '2026-10-19T07:19:40.319Z',
    facts: facts.map((fact) => ({ ...fact, numbers: [], critical: true, aliases: [] }) as LedgerFact),
    stats: {
      segmentCount: segments.length,
      attachmentCount: 0,
      factCount: facts.length,
      criticalCount: 0,
      droppedUncited: 0,
      droppedInvalid: 0,
      callCount: 1,
    },
  };
}

const CID = '01a15306-89ef-7fc1-bcc3-23be0cc70d19';
const TENANT = '50000000-0000-0000-0000-000000000001';

const E1_SEGMENTS: Segment[] = [
  { id: 's5', seq: 5, text: 'I am allergic to penicillin. It gives me a rash.' },
  { id: 's8', seq: 8, text: 'Your blood pressure today is 150/95' },
];
const E1_FACTS = [
  { factId: 'E1-F2', key: 'allergy:penicillin', kind: 'allergy', statement: 'Allergic to penicillin; reaction: gives me a rash.', citations: ['s5'] },
  { factId: 'E1-F4', key: 'vital:blood_pressure', kind: 'vital', statement: 'Blood pressure is 150/95.', citations: ['s8'] },
] as const;
const E2_SEGMENTS: Segment[] = [{ id: 's17', seq: 17, text: 'I am also starting amlodipine 5mg once daily for the blood pressure' }];
const E2_FACTS = [
  {
    factId: 'E2-F5',
    key: 'medication:amlodipine',
    kind: 'medication',
    statement: 'starting amlodipine 5mg once daily for the blood pressure',
    citations: ['s17'],
  },
] as const;

const E1 = encounter(1, E1_SEGMENTS, [...E1_FACTS]);
const E2 = encounter(2, E2_SEGMENTS, [...E2_FACTS]);
// What the open stored on encounter 2, rendered as every prompt renders it.
const OPEN_E2 = { encounterSeq: 2, text: 'BP 142/90 mmHg · HR 78 bpm' };
const CLINIC_LINE = "Vitals sent by the clinic at this visit's start: BP 142/90 mmHg · HR 78 bpm";

describe("Today's Recorded Facts — this visit's open vitals (e2e r11)", () => {
  it('lists the vitals the clinic sent at the current encounter as this visit’s, before encounter 1’s', () => {
    const block = renderRecordedFacts([E1, E2], 2, OPEN_E2)!;
    const lines = block.split('\n');
    const earlier = lines.indexOf('Earlier today (Encounter 1):');
    expect(lines.indexOf(CLINIC_LINE)).toBeGreaterThan(0);
    expect(lines.indexOf(CLINIC_LINE)).toBeLessThan(earlier);
    expect(lines.slice(earlier).join('\n')).toContain('Vitals: BP 150/95 mmHg [S8 E1]');
  });

  it('a set the clinic sent at an EARLIER encounter is not this visit’s', () => {
    expect(renderRecordedFacts([E1, E2], 2, { encounterSeq: 1, text: 'BP 142/90 mmHg' })).not.toContain('sent by the clinic');
  });

  // TASK-1119 AC-1 — this pinned the first-encounter rule TASK-1118 F-17(c) found wrong: a set sent at a
  // first encounter's open is this visit's. E1 states the BP, so only the pulse is left to list.
  it('a first encounter’s open set is this visit’s: a vital it does not state is listed', () => {
    expect(renderRecordedFacts([E1], 1, { encounterSeq: 1, text: 'BP 150/95 mmHg · HR 84 bpm' })).toContain(
      "Vitals sent by the clinic at this visit's start: HR 84 bpm",
    );
  });

  it('a vital the current encounter states supersedes the clinic’s; the others stay', () => {
    const spoken = encounter(
      2,
      [...E2_SEGMENTS, { id: 's18', seq: 18, text: 'Your blood pressure now is 138/86' }],
      [...E2_FACTS, { factId: 'E2-F6', key: 'vital:blood_pressure', kind: 'vital', statement: 'Blood pressure is 138/86.', citations: ['s18'] }],
    );
    const block = renderRecordedFacts([E1, spoken], 2, OPEN_E2)!;
    expect(block).toContain('Vitals: BP 138/86 mmHg [S18 E2]');
    expect(block).toContain("Vitals sent by the clinic at this visit's start: HR 78 bpm");
    expect(block).not.toContain('142/90');
  });

  it('the open vitals alone make a block when no ledger records a vital, allergy or medication', () => {
    const silent = encounter(2, E2_SEGMENTS, []);
    expect(renderRecordedFacts([encounter(1, E1_SEGMENTS, []), silent], 2, OPEN_E2)).toContain(CLINIC_LINE);
  });
});

describe('loadOpenVitals — the STRUCTURED vitals item as the DB stores it', () => {
  const item = (encounterSeq: number | null, payload: Record<string, unknown>) => ({
    id: '01a15308-5e13-75de-8d94-71f8f3d19c6a',
    type: ContextItemType.STRUCTURED,
    kindKey: 'vitals',
    encounterSeq,
    content: JSON.stringify(payload),
    createdAt: new Date('2026-10-19T07:20:19.731Z'),
  });
  const decrypt = async (entity: { content?: string | null }) => entity.content ?? null;

  it('reads the current encounter’s set, camelCase as the e2 open sent it', async () => {
    const repository = { findLatestByKindKey: vi.fn(async () => item(2, { bloodPressure: '142/90', heartRate: 78 })) };
    await expect(loadOpenVitals(repository as never, decrypt as never, CID)).resolves.toEqual(OPEN_E2);
    expect(repository.findLatestByKindKey).toHaveBeenCalledWith(CID, 'vitals');
  });

  it('a set recorded before the day it was sent is the clinic’s earlier record: none', async () => {
    const repository = { findLatestByKindKey: vi.fn(async () => item(2, { bloodPressure: '142/90', recordedAt: '2025-06-20' })) };
    await expect(loadOpenVitals(repository as never, decrypt as never, CID)).resolves.toBeNull();
  });

  it('no item, no encounter, an unreadable body, or no reading: none', async () => {
    for (const found of [null, item(null, { bloodPressure: '142/90' }), { ...item(2, {}), content: 'not json' }, item(2, { notes: 'x' })]) {
      const repository = { findLatestByKindKey: vi.fn(async () => found) };
      await expect(loadOpenVitals(repository as never, decrypt as never, CID)).resolves.toBeNull();
    }
  });
});

describe('persistDraft — the stored encounter-2 note carries its open vitals', () => {
  const NOTE = '## Clinical Examination Updates\nNot discussed\n\n## Plan of Care – Current\nAmlodipine 5mg once daily started [S17 E2].';

  function build() {
    const ledgers: Record<number, FactLedgerV1> = { 1: ledger(1, E1_SEGMENTS, [...E1_FACTS]), 2: ledger(2, E2_SEGMENTS, [...E2_FACTS]) };
    const segments: Record<number, Segment[]> = { 1: E1_SEGMENTS, 2: E2_SEGMENTS };
    const contextItemRepository = {
      findTranscripts: vi.fn(async () => []),
      findCaseNotes: vi.fn(async () => []),
      findWorknotes: vi.fn(async () => []),
      findAttachments: vi.fn(async () => []),
      findByType: vi.fn(async () => []),
      findEncounterArtifact: vi.fn(async (_cid: string, type: string, seq: number) =>
        type === ContextItemType.FACT_LEDGER && ledgers[seq]
          ? { id: `ledger-${seq}`, type, encounterSeq: seq, content: JSON.stringify(ledgers[seq]), currentVersionNumber: 1 }
          : null,
      ),
      findSegments: vi.fn(async (_cid: string, filters?: { encounterSeq?: number }) =>
        (segments[filters?.encounterSeq ?? 0] ?? []).map((s) => ({
          id: s.id,
          type: ContextItemType.TRANSCRIPT_SEGMENT,
          encounterSeq: filters?.encounterSeq,
          segmentSeq: s.seq,
          currentVersionNumber: 1,
          content: s.text,
        })),
      ),
      findLatestByKindKey: vi.fn(async (_cid: string, kindKey: string) =>
        kindKey === 'vitals'
          ? {
              id: '01a15308-5e13-75de-8d94-71f8f3d19c6a',
              type: ContextItemType.STRUCTURED,
              kindKey,
              encounterSeq: 2,
              content: JSON.stringify({ bloodPressure: '142/90', heartRate: 78 }),
              createdAt: new Date('2026-10-19T07:20:19.731Z'),
            }
          : null,
      ),
      findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
      create: vi.fn(async (entity: Record<string, unknown>) => entity),
      setGuardrailStatus: vi.fn(async () => undefined),
      updateWithVersion: vi.fn(async () => undefined),
      encryptContentIntoEntity: vi.fn(),
    };
    const consultation = new ConsultationEntity({
      id: CID,
      tenantId: TENANT,
      patientId: 'patient-1',
      doctorId: 'doctor-1',
      appointmentDate: new Date('2026-10-19'),
      metadata: { governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-1', workflowDefinitionSlug: 'wf' } },
      degradedReasons: [],
      status: ConsultationStatus.STOPPED,
      processing: ConsultationProcessing.SUMMARIZING,
      resourceStatus: ResourceStatusType.ENABLED,
      createdAt: new Date('2026-10-19'),
      updatedAt: new Date('2026-10-19'),
      createdBy: 'user-1',
      currentEncounterSeq: 2,
      version: 3,
    } as never);
    const store = new Map<string, unknown>();
    const cls = {
      run: vi.fn((...args: unknown[]) => ((args.length === 1 ? args[0] : args[1]) as () => unknown)()),
      set: vi.fn((key: string, value: unknown) => store.set(key, value)),
      get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
    };
    const positional: unknown[] = [
      contextItemRepository,
      { findById: vi.fn(async () => consultation) },
      { findByConsultation: vi.fn().mockResolvedValue([]), findByContextItem: vi.fn().mockResolvedValue([]) },
      { findByContextItem: vi.fn(), create: vi.fn(), updateWithVersion: vi.fn(), encryptFieldsIntoEntity: vi.fn() },
      { assemble: vi.fn(async () => ({ systemPrompt: 'S', userPrompt: 'U' })) },
      { findById: vi.fn() },
      { append: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
      cls,
      ...Array.from({ length: 16 }, () => undefined),
      { emit: vi.fn() },
      undefined,
      undefined,
      undefined,
      { assertContentWritable: vi.fn(), setProcessing: vi.fn() },
      undefined,
      { findAll: vi.fn(async () => []) },
    ];
    const service = new (HarnessInternalService as unknown as new (...args: unknown[]) => HarnessInternalService)(...positional);
    return { service, contextItemRepository };
  }

  it('the block lists BP 142/90 · HR 78 as this visit’s, encounter 1’s 150/95 apart', async () => {
    const { service, contextItemRepository } = build();
    await service.persistDraft(CID, { tenantId: TENANT, userId: 'harness', content: NOTE } as never).catch(() => undefined);

    expect(contextItemRepository.create).toHaveBeenCalledTimes(1);
    const [created] = contextItemRepository.create.mock.calls[0] as unknown as [{ content: string }];
    const block = created.content.slice(created.content.indexOf("## Today's Recorded Facts"));
    expect(block).toContain(CLINIC_LINE);
    expect(block.indexOf(CLINIC_LINE)).toBeLessThan(block.indexOf('Earlier today (Encounter 1):'));
    expect(block).toContain('Vitals: BP 150/95 mmHg [S8 E1]');
  });
});
