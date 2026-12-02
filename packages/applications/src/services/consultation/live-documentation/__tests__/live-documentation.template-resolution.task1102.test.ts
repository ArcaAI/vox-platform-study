/**
 * TASK-1102 T3 (L-RES) — the live lane freezes the template the ONE resolver chooses (AC-5).
 *
 * `ensureTemplateResolved` keeps deciding the workflow's visit-branch template off the frozen lane
 * (TASK-946 D2) and hands it to `IDocumentTemplateResolutionService` as the workflow tier, so the
 * explicit choice and the doctor / department / tenant bindings apply to the live note too. The
 * answer is frozen ONCE per session (the live freeze): a binding written mid-consultation never
 * changes the shape of a note already being produced.
 *
 * The workflow fixture is the seeded BREN visit split the TASK-946 suite uses.
 */
import { describe, expect, it, vi } from 'vitest';
import { LiveDocumentationService } from '../live-documentation.service';
import { CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY } from '../../consultation-gates.constants';
import { DEFAULT_LIVE_TOOL_PLAN, type FrozenLiveAgentSnapshot } from '../live-agent.port';
import type { ResolvedWorkflowAssignment } from '../../../workflow-assignment/IWorkflowAssignmentService';
import type { ResolvedConsultationTemplate } from '../../../personalization/contracts';

const TENANT = 'tenant-1102-template';
const CID = 'consultation-1102-template';
const WORKFLOW_SLUG = 'arcaai-bren-consultation';
const NEW_VISIT_SLUG = 'arcaai-bren-soap-new-visit';
const REVISIT_SLUG = 'arcaai-bren-soap-revisit';

const REALTIME = { lane: 'realtime', cadence: 'perTurn' };

/** The seeded ArcaAI split, with the new-visit node FIRST — `seed/28-workflow-library.ts`. */
const SPLIT_CONFIG = {
  slug: WORKFLOW_SLUG,
  versionNumber: 3,
  stages: [
    {
      stageIndex: 0,
      nodes: [
        {
          nodeId: 'n_asr',
          type: 'core.agent',
          config: { agentRef: { task: 'SPEECH_TO_TEXT' }, execution: REALTIME },
          inputs: [],
          onError: 'fail',
        },
      ],
    },
    {
      stageIndex: 1,
      nodes: [
        {
          nodeId: 'n_visit',
          type: 'core.condition',
          config: {
            branches: [
              { key: 'new_visit', when: "trigger.context.visit_type == 'new-visit'" },
              { key: 'revisit', when: "trigger.context.visit_type == 'revisit'" },
            ],
          },
          inputs: [],
          onError: 'degrade',
        },
      ],
    },
    {
      stageIndex: 2,
      nodes: [
        {
          nodeId: 'n_summary_new',
          type: 'core.agent',
          config: { agentRef: { task: 'TEXT_GENERATION' }, execution: REALTIME, documentTemplateSlug: NEW_VISIT_SLUG },
          inputs: [{ fromNodeId: 'n_asr', fromPort: 'transcript', toPort: 'in' }],
          onError: 'degrade',
          branchGuards: [
            { fromNodeId: 'n_visit', handle: 'new_visit' },
            { fromNodeId: 'n_visit', handle: 'else' },
          ],
        },
        {
          nodeId: 'n_summary_revisit',
          type: 'core.agent',
          config: { agentRef: { task: 'TEXT_GENERATION' }, execution: REALTIME, documentTemplateSlug: REVISIT_SLUG },
          inputs: [{ fromNodeId: 'n_asr', fromPort: 'transcript', toPort: 'in' }],
          onError: 'degrade',
          branchGuards: [{ fromNodeId: 'n_visit', handle: 'revisit' }],
        },
      ],
    },
  ],
};

const snapshot = (): FrozenLiveAgentSnapshot => ({
  resolvedFrom: 'agent',
  agentId: 'agent-1',
  agentName: 'Agent',
  promptTemplateId: 'tmpl-1',
  promptVersionNumber: 1,
  stableUserPrefix: 'PREFIX.',
  systemPrompt: 'SYSTEM.',
  toolPlan: DEFAULT_LIVE_TOOL_PLAN,
  frozenAt: '2026-09-07T00:00:00.000Z',
});

function cacheMock() {
  return {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
    eval: vi.fn().mockResolvedValue(1),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn().mockResolvedValue(true),
  };
}

const PLATFORM_RESOLVED = {
  templateId: null,
  slug: 'soap_note',
  versionNumber: null,
  documentTemplateVersionId: null,
  compiled: {
    compilerVersion: '1',
    title: 'SOAP note',
    sectionKeys: ['subjective'],
    responseFormat: undefined,
    checklist: [{ key: 'subjective', title: 'Subjective', form: 'PROSE', required: true }],
    sectionStates: { sections: [], transitions: [] },
    promptInstruction: '',
  },
};

const CHOSEN: ResolvedConsultationTemplate = {
  templateId: 'tpl-chosen',
  slug: 'doctor-pick',
  versionNumber: 2,
  documentTemplateVersionId: 'ver-chosen-2',
  compiled: { ...PLATFORM_RESOLVED.compiled, title: 'Doctor pick' } as never,
  resolvedFrom: 'explicit',
  resolvedVia: 'choice',
  matchedVisitTypeKey: null,
  visitTypeKey: 'revisit',
  name: 'Doctor pick',
  overrideSlug: 'doctor-pick',
  enforced: true,
};

function buildService(
  options: {
    wired?: boolean;
    resolution?: () => Promise<ResolvedConsultationTemplate>;
    metadata?: Record<string, unknown>;
    source?: 'department' | 'tenant';
  } = {},
) {
  const post = vi.fn(async () => ({ data: {} }));
  const env: Record<string, unknown> = { LIVE_DOC_MIN_INTERVAL_MS: '0' };
  const configService = { get: vi.fn().mockImplementation((k: string) => env[k]) };
  const documentTemplateService = { resolveForGeneration: vi.fn(async () => PLATFORM_RESOLVED) };
  const templateResolution = { resolveForConsultation: vi.fn(options.resolution ?? (async () => CHOSEN)) };
  const consultationRow = {
    id: CID,
    tenantId: TENANT,
    doctorId: 'doctor-1102',
    departmentId: 'dept-surgery',
    metadata: options.metadata ?? { visitType: 'revisit', documentTemplateOverride: { slug: 'doctor-pick' } },
    parentConsultationId: null,
  };
  const consultationRepository = { findById: vi.fn(async () => consultationRow) };
  const workflowAssignments = {
    resolve: vi.fn(async (): Promise<ResolvedWorkflowAssignment> => ({
      workflowDefinitionSlug: WORKFLOW_SLUG,
      source: options.source ?? 'tenant',
      selector: [],
    })),
  };

  const positional: unknown[] = [
    { axiosRef: { post }, post },
    configService,
    cacheMock(),
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() },
    undefined, // audioBridge
    undefined, // contextItemRepository
    undefined, // harnessPolicyService
    { encrypt: vi.fn(), decrypt: vi.fn(), getSecretOptional: vi.fn().mockResolvedValue('svc-token') },
    undefined, // trajectoryService
    {
      resolveEffective: vi.fn(async (key: string) =>
        key === CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY ? { value: true, sourceScope: 'tenant' } : { value: undefined, sourceScope: 'code-default' },
      ),
    },
    undefined, // routingPolicies
    { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() },
    { resolveForSession: vi.fn().mockResolvedValue(snapshot()) },
    undefined, // textRequestEnrichment
    documentTemplateService,
    consultationRepository,
    workflowAssignments,
    { findPublishedBySlug: vi.fn(async () => ({ slug: WORKFLOW_SLUG, paletteKey: 'core', compiledConfig: SPLIT_CONFIG })) },
  ];
  // TASK-1102 — the template resolver, then (W4) the writing-style resolver and the house-style table;
  // TASK-1101 appended the summary-trigger resolver after them, and TASK-1182 the pinned-version
  // resolver after that (both left unwired here). TASK-1183 OD-9 appended the citation policy after
  // that: one further from the end.
  while (positional.length < LiveDocumentationService.length - 6) positional.push(undefined);
  positional.push(options.wired === false ? undefined : templateResolution, undefined, undefined);
  const service = new (LiveDocumentationService as unknown as new (...args: unknown[]) => LiveDocumentationService)(...positional);
  return { service, documentTemplateService, templateResolution, consultationRepository, workflowAssignments };
}

type Internals = {
  sessions: Map<string, { templateSnapshot?: unknown; templatePromise?: Promise<unknown> }>;
  ensureTemplateResolved(s: unknown): Promise<unknown>;
};

async function startAndSettle(service: LiveDocumentationService) {
  service.start({ consultationId: CID, tenantId: TENANT });
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe('TASK-1102 T3 — the live lane freezes the resolver`s template', () => {
  it('hands the resolver the consultation subject and the branch template, and freezes its answer', async () => {
    const { service, templateResolution, documentTemplateService } = buildService();
    await startAndSettle(service);

    expect(templateResolution.resolveForConsultation).toHaveBeenCalledWith(
      expect.objectContaining({
        consultationId: CID,
        tenantId: TENANT,
        doctorId: 'doctor-1102',
        departmentId: 'dept-surgery',
        visitTypeKey: 'revisit',
        // W4 A8 — no marker on this row: the tier of the cascade row the lane came from.
        workflowTier: 'tenant',
        metadata: expect.objectContaining({ documentTemplateOverride: { slug: 'doctor-pick' } }),
      }),
      { laneSlug: REVISIT_SLUG },
    );
    // The catalog is reached THROUGH the resolver, never beside it.
    expect(documentTemplateService.resolveForGeneration).not.toHaveBeenCalled();
    const session = (service as unknown as Internals).sessions.get(CID);
    expect(session?.templateSnapshot).toMatchObject({ slug: 'doctor-pick', resolvedFrom: 'explicit', documentTemplateVersionId: 'ver-chosen-2' });

    await service.stop(CID, { persistSnapshot: false });
  });

  it("W4 A8 — the lane's cascade is resolved WITH the consultation's department", async () => {
    const { service, workflowAssignments } = buildService();
    await startAndSettle(service);

    expect(workflowAssignments.resolve).toHaveBeenCalledWith(TENANT, expect.any(String), 'dept-surgery');
    await service.stop(CID, { persistSnapshot: false });
  });

  it('W4 A8 — the workflowTier marker stamped at open is the subject tier', async () => {
    const { service, templateResolution } = buildService({
      metadata: { visitType: 'revisit', workflowTier: 'explicit-department' },
      source: 'department',
    });
    await startAndSettle(service);

    expect(templateResolution.resolveForConsultation).toHaveBeenCalledWith(expect.objectContaining({ workflowTier: 'explicit-department' }), {
      laneSlug: REVISIT_SLUG,
    });
    await service.stop(CID, { persistSnapshot: false });
  });

  it('W4 A8 — no marker ⇒ the tier of the department cascade row the lane came from', async () => {
    const { service, templateResolution } = buildService({ metadata: { visitType: 'revisit' }, source: 'department' });
    await startAndSettle(service);

    expect(templateResolution.resolveForConsultation).toHaveBeenCalledWith(expect.objectContaining({ workflowTier: 'department' }), {
      laneSlug: REVISIT_SLUG,
    });
    await service.stop(CID, { persistSnapshot: false });
  });

  it('resolves ONCE per session (the live freeze)', async () => {
    const { service, templateResolution } = buildService();
    await startAndSettle(service);
    const internals = service as unknown as Internals;
    const session = internals.sessions.get(CID)!;
    await session.templatePromise;
    expect(templateResolution.resolveForConsultation).toHaveBeenCalledTimes(1);
    await service.stop(CID, { persistSnapshot: false });
  });

  it('a resolver that throws falls open to the platform shape', async () => {
    const { service } = buildService({ resolution: async () => Promise.reject(new Error('boom')) });
    await startAndSettle(service);
    const session = (service as unknown as Internals).sessions.get(CID);
    expect(session?.templateSnapshot).toMatchObject({ templateId: null, slug: 'soap_note' });
    await service.stop(CID, { persistSnapshot: false });
  });

  it('unwired ⇒ the pre-1102 call, unchanged', async () => {
    const { service, documentTemplateService } = buildService({ wired: false });
    await startAndSettle(service);
    expect(documentTemplateService.resolveForGeneration).toHaveBeenCalledWith(TENANT, REVISIT_SLUG);
    await service.stop(CID, { persistSnapshot: false });
  });
});
