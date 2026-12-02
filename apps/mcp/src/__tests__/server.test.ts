import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';

import type { HopeAction } from '../catalog/types.js';
import type { Runtime } from '../runtime.js';
import { createHopeServer } from '../server.js';

const action: HopeAction = {
  id: 'get_admin_departments_id',
  method: 'GET',
  path: '/api/v1/admin/departments/{id}',
  controller: 'DepartmentController',
  handler: 'get',
  area: 'department',
  tier: 'tenant',
  credential: 'service-account',
  svcScopes: ['svc:admin:department:manage'],
  apiKeyScopes: [],
  requiresIfMatch: false,
  permissions: ['manage:Department'],
  permissionMode: 'AND',
};

function textOf(result: unknown): string {
  if (!result || typeof result !== 'object' || !('content' in result) || !Array.isArray(result.content)) {
    throw new Error('tool result has no content');
  }
  const first = result.content[0] as { text?: string };
  return first.text ?? '';
}

function runtime(overrides: Partial<Runtime> = {}): Runtime {
  return {
    readOnly: false,
    audit: () => undefined,
    actor: { tier: 'tenant-admin', credential: 'service-account', scopes: ['svc:admin:department:manage'], tenantId: 'tenant-1' },
    actions: [action],
    gateway: {
      async request(input) {
        return { status: 200, body: { path: input.path }, truncated: false, requestId: input.requestId ?? 'r' };
      },
    },
    ...overrides,
  };
}

async function connectedClient(serverRuntime: Runtime, log?: (line: string) => void): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createHopeServer(serverRuntime, log ? { log } : {});
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  return client;
}

describe('MCP tools', () => {
  it('lists only the actions the actor may call and invokes one', async () => {
    const client = await connectedClient(runtime());
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual(['hope_list_actions', 'hope_read', 'hope_whoami', 'hope_write']);

    const who = await client.callTool({ name: 'hope_whoami', arguments: {} });
    expect(JSON.parse(textOf(who)).actionCount).toBe(1);

    const page = await client.callTool({ name: 'hope_list_actions', arguments: { area: 'department' } });
    const parsed = JSON.parse(textOf(page)) as { total: number; actions: { id: string }[] };
    expect(parsed.total).toBe(1);

    const invoked = await client.callTool({
      name: 'hope_read',
      arguments: { actionId: action.id, pathParams: { id: 'dept-1' } },
    });
    expect(JSON.parse(textOf(invoked)).body).toEqual({ path: '/api/v1/admin/departments/dept-1' });
    await client.close();
  });

  it('returns a tool error when the action is outside the actor tier', async () => {
    const client = await connectedClient({
      ...runtime(),
      actions: [{ ...action, id: 'post_admin_queues', tier: 'platform', area: 'queue' }],
    });
    const result = await client.callTool({ name: 'hope_write', arguments: { actionId: 'post_admin_queues' } });
    expect(result.isError).toBe(true);
    await client.close();
  });
});

describe('tool contract', () => {
  it('AC-6: annotates the read tool read-only and the write tool destructive, non-idempotent', async () => {
    const client = await connectedClient(runtime());
    const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
    expect(tools.get('hope_read')?.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.get('hope_write')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false });
    expect(tools.has('hope_invoke')).toBe(false);
    await client.close();
  });

  it('AC-5: does not register the write tool in read-only mode', async () => {
    const client = await connectedClient(runtime({ readOnly: true }));
    const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
    expect(names).toEqual(['hope_list_actions', 'hope_read', 'hope_whoami']);
    await client.close();
  });

  it('AC-15: puts the request id in the tool result', async () => {
    const client = await connectedClient(runtime());
    const invoked = await client.callTool({ name: 'hope_read', arguments: { actionId: action.id, pathParams: { id: 'd' } } });
    expect(JSON.parse(textOf(invoked)).requestId).toEqual(expect.any(String));
    await client.close();
  });
});

describe('unexpected tool errors', () => {
  it('logs an unexpected error and returns a generic tool error', async () => {
    const lines: string[] = [];
    const client = await connectedClient(
      runtime({
        gateway: {
          request: async () => {
            throw new TypeError('kaboom internal');
          },
        },
      }),
      (line) => lines.push(line),
    );
    const result = await client.callTool({ name: 'hope_read', arguments: { actionId: action.id, pathParams: { id: 'd' } } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).not.toContain('kaboom');
    expect(lines.join('\n')).toContain('kaboom internal');
    await client.close();
  });
});
