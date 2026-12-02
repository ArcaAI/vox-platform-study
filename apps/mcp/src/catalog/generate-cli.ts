import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildCatalog } from './classify.js';
import { serializeActionsModule } from './generate.js';
import type { ManifestRoute } from './types.js';

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = join(here, '../../../../apps/api/route-manifest.json');
const outputPath = join(here, 'actions.ts');

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { routes: ManifestRoute[] };
const source = serializeActionsModule(buildCatalog(manifest.routes));
const check = process.argv.includes('--check');

if (check) {
  const current = readFileSync(outputPath, 'utf8');
  if (current !== source) {
    process.stderr.write('apps/mcp/src/catalog/actions.ts is stale. Run pnpm --filter @arcaai/mcp catalog:generate\n');
    process.exit(1);
  }
  process.stdout.write('catalog matches route-manifest.json\n');
} else {
  writeFileSync(outputPath, source);
  process.stdout.write(`wrote ${outputPath}\n`);
}
