/**
 * TASK-1166 AC-E4 (OD-9) — the in-app notification a tenant's admins receive when the platform acts
 * on one of the tenant's endpoints: addressed to each TENANT_ADMIN, deduped per action id, naming the
 * endpoint, the action, the reason and who acted. Best effort: a failure never reaches the caller.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiProviderConnectionActionFactory, NotificationCategory, NotificationType, ResourceStatusType } from '@arcaai/domains';
import { notificationCatalogueEntry } from '../../notification-catalogue';
import {
  AI_ENDPOINT_GOVERNANCE_NOTIFICATION_CATEGORY,
  AiEndpointGovernanceNotifier,
  aiEndpointGovernanceDedupeKey,
} from '../ai-endpoint-governance.notifier';

const TENANT = '11111111-1111-1111-1111-111111111111';
const REASON = 'Endpoint is leaking prompts to an unapproved region';

function makeAction() {
  return AiProviderConnectionActionFactory.CreateAiProviderConnectionAction({
    tenantId: TENANT,
    connectionId: 'conn-1',
    connectionSlug: 'hospital-gpu',
    service: 'llm',
    action: 'SUSPEND',
    reason: REASON,
    actorUserId: 'platform-1',
    actorName: 'Pat Operator',
  });
}

function makeNotifier(adminUserIds: string[] = ['admin-a', 'admin-b']) {
  const store = new Set<string>();
  const inbox = {
    createSystem: vi.fn(async (input: any) => {
      const key = `${input.tenantId}:${input.targetUserId}:${input.dedupeKey}`;
      const created = !store.has(key);
      store.add(key);
      return { id: `n-${key}`, created };
    }),
  };
  const assignments = {
    findAll: vi.fn(async () => adminUserIds.map((userId) => ({ userId }))),
  };
  const clsState = new Map<string, unknown>();
  const cls = {
    run: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    set: vi.fn((key: string, value: unknown) => clsState.set(key, value)),
    get: vi.fn((key: string) => clsState.get(key)),
  };
  const notifier = new AiEndpointGovernanceNotifier(assignments as any, inbox as any, cls as any);
  return { notifier, inbox, assignments, cls, clsState };
}

describe('TASK-1166 AC-E4 — AiEndpointGovernanceNotifier', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses the AI_PROVIDER category, which carries fixed catalogue copy (no operator text in the plaintext title)', () => {
    expect(AI_ENDPOINT_GOVERNANCE_NOTIFICATION_CATEGORY).toBe(NotificationCategory.AI_PROVIDER);
    expect(NotificationCategory.AI_PROVIDER).toBe('AI_PROVIDER');
    const copy = notificationCatalogueEntry(NotificationCategory.AI_PROVIDER);
    expect(copy).toMatchObject({ type: NotificationType.ACTION });
    expect(copy?.title).toMatch(/endpoint/i);
  });

  it('writes one notification per tenant admin, in a CLS session pinned to the endpoint tenant', async () => {
    const { notifier, inbox, assignments, clsState } = makeNotifier();
    const action = makeAction();

    const outcome = await notifier.notify(action);

    expect(outcome).toEqual({ created: 2, skipped: 0 });
    expect(clsState.get('tenantId')).toBe(TENANT);
    expect(assignments.findAll).toHaveBeenCalledWith({
      where: { tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED, Role: { name: 'TENANT_ADMIN' } },
    });
    expect(inbox.createSystem).toHaveBeenCalledTimes(2);
    const [input] = inbox.createSystem.mock.calls[0] as any[];
    expect(input).toMatchObject({
      tenantId: TENANT,
      targetUserId: 'admin-a',
      category: AI_ENDPOINT_GOVERNANCE_NOTIFICATION_CATEGORY,
      dedupeKey: aiEndpointGovernanceDedupeKey(action.id),
      subject: { type: 'AiProviderConnection', id: 'conn-1' },
    });
    // Names the endpoint, the action, the reason and who acted.
    expect(input.data).toEqual({
      actionId: action.id,
      connectionId: 'conn-1',
      connectionSlug: 'hospital-gpu',
      service: 'llm',
      action: 'SUSPEND',
      reason: REASON,
      actorName: 'Pat Operator',
    });
  });

  it('is deduped per action id: a re-delivery writes nothing new', async () => {
    const { notifier, inbox } = makeNotifier(['admin-a']);
    const action = makeAction();
    await expect(notifier.notify(action)).resolves.toEqual({ created: 1, skipped: 0 });
    await expect(notifier.notify(action)).resolves.toEqual({ created: 0, skipped: 1 });
    const keys = inbox.createSystem.mock.calls.map(([input]: any[]) => input.dedupeKey);
    expect(new Set(keys)).toEqual(new Set([`ai-endpoint-governance:${action.id}`]));
  });

  it('addresses an admin with two admin assignments once', async () => {
    const { notifier, inbox } = makeNotifier(['admin-a', 'admin-a']);
    await notifier.notify(makeAction());
    expect(inbox.createSystem).toHaveBeenCalledTimes(1);
  });

  it('never throws: a failing inbox is logged and swallowed', async () => {
    const { notifier, inbox } = makeNotifier(['admin-a', 'admin-b']);
    inbox.createSystem.mockRejectedValueOnce(new Error('boom'));
    await expect(notifier.notify(makeAction())).resolves.toEqual({ created: 1, skipped: 1 });
  });

  it('never throws when the admin lookup fails', async () => {
    const { notifier, assignments } = makeNotifier();
    assignments.findAll.mockRejectedValueOnce(new Error('db down'));
    await expect(notifier.notify(makeAction())).resolves.toEqual({ created: 0, skipped: 0 });
  });
});
