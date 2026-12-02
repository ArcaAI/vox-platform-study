import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod/v4';

import { describeActor, invokeAction, listActions, InvokeError, type InvokeResult, type Runtime } from './runtime.js';
import { GatewayError } from './hope/client.js';

function text(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export interface ServerOptions {
  /** Where unexpected tool errors go. Default: stderr. */
  log?: (line: string) => void;
}

const stderrLog = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

/** An expected refusal goes back to the agent; anything else is logged and returned as a generic error. */
function failure(error: unknown, log: (line: string) => void) {
  if (error instanceof InvokeError || error instanceof GatewayError) return text({ message: error.message }, true);
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  log(`hope-platform MCP tool call failed unexpectedly: ${detail}`);
  return text({ message: 'The HOPE call failed' }, true);
}

const invokeSchema = {
  actionId: z.string().describe('id from hope_list_actions'),
  pathParams: z
    .record(z.string(), z.string())
    .optional()
    .describe('Values for {placeholders} in the path. Each value fills one segment: no ".", "..", "/" or "\\".'),
  query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
};

/**
 * Four tools cover the whole scoped catalog. Registering one tool per route
 * would put several hundred tools in the agent's context; `hope_list_actions`
 * then `hope_read` / `hope_write` keeps every route reachable without that.
 * Reads and writes are separate tools so a client can gate writes on its own
 * (TASK-1187 OD-2a). In read-only mode the write tool is not registered.
 */
export function createHopeServer(runtime: Runtime, options: ServerOptions = {}): McpServer {
  const log = options.log ?? stderrLog;
  const server = new McpServer({ name: 'hope-platform', version: '0.1.0' });

  server.registerTool(
    'hope_whoami',
    {
      title: 'Who am I',
      description:
        'Report the credential class (service-account or api-key), the actor tier (platform-admin or tenant-admin), the bound tenant, the scopes, whether the server is read-only, and how many HOPE actions this session may call. Platform-admin sees platform-only actions and tenant actions. Tenant-admin sees tenant actions only. An API key never sees the admin plane; a service account is the machine path to /api/v1/admin.',
      annotations: { readOnlyHint: true },
    },
    async () => text(describeActor(runtime)),
  );

  server.registerTool(
    'hope_list_actions',
    {
      title: 'List HOPE actions',
      description:
        'List the HOPE routes this session may call. Filter by area (the scope segment, such as department or consultation), HTTP method, or a search string matched against the action id, path, and area. Call a GET action with hope_read and any other method with hope_write. Results are paged.',
      inputSchema: {
        area: z.string().optional().describe('Scope area, for example department, user, consultation'),
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
        search: z.string().optional().describe('Substring of the action id, path, or area'),
        limit: z.number().int().min(1).max(100).optional().describe('Page size. Default 40.'),
        offset: z.number().int().min(0).optional().describe('Number of matches to skip. Default 0.'),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => text(listActions(runtime, input)),
  );

  server.registerTool(
    'hope_read',
    {
      title: 'Read from HOPE',
      description:
        'Call one GET action from hope_list_actions. pathParams fills {placeholders} in the path and query is the URL query string. The gateway still enforces the credential. A 4xx result is returned in the tool result so you can correct the call. Secret-named fields in the response are replaced with "[redacted]". The result carries requestId for tracing. This server does not proxy SSE or WebSocket streams.',
      inputSchema: invokeSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (input, extra) => run(() => invokeAction(runtime, input, { kind: 'read', signal: extra.signal }), log),
  );

  if (!runtime.readOnly) {
    server.registerTool(
      'hope_write',
      {
        title: 'Change HOPE',
        description:
          'Call one POST, PUT, PATCH or DELETE action from hope_list_actions. This changes platform or tenant state. pathParams fills {placeholders} in the path, query is the URL query string, and body is the JSON request body. ifMatch is required when the action sets requiresIfMatch: send the row _version, which the gateway compares as If-Match. The gateway still enforces the credential. A 4xx result is returned in the tool result so you can correct the call. Secret-named fields in the response are replaced with "[redacted]". The result carries requestId for tracing.',
        inputSchema: {
          ...invokeSchema,
          body: z.unknown().optional().describe('JSON request body'),
          ifMatch: z.string().optional().describe('Row _version. Required when the action sets requiresIfMatch.'),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      },
      async (input, extra) => run(() => invokeAction(runtime, input, { kind: 'write', signal: extra.signal }), log),
    );
  }

  return server;
}

async function run(call: () => Promise<InvokeResult>, log: (line: string) => void) {
  try {
    const result = await call();
    return text(result, !result.ok);
  } catch (error) {
    return failure(error, log);
  }
}
