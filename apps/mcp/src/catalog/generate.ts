import type { HopeAction } from './types.js';

export function serializeActionsModule(actions: readonly HopeAction[]): string {
  return [
    '/** Generated from apps/api/route-manifest.json by `pnpm --filter @arcaai/mcp catalog:generate`. Do not edit. */',
    "import type { HopeAction } from './types.js';",
    '',
    `export const HOPE_ACTIONS: readonly HopeAction[] = ${JSON.stringify(actions, null, 2)};`,
    '',
  ].join('\n');
}
