import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { HOPE_ACTIONS } from './catalog/actions.js';
import { loadConfig } from './config.js';
import { listenHttp } from './http.js';
import { openRuntime } from './runtime.js';
import { createHopeServer } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const runtime = await openRuntime(config, HOPE_ACTIONS);

  if (config.transport === 'stdio') {
    const server = createHopeServer(runtime);
    await server.connect(new StdioServerTransport());
    process.stderr.write(`hope-platform MCP on stdio as ${runtime.actor.tier} ${runtime.actor.credential}\n`);
    return;
  }

  await listenHttp(config, runtime);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'hope-platform MCP failed to start';
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
