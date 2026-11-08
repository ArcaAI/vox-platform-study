/**
 * TASK-1166 AC-A6 — the engine provider list lives in ONE TS module (`@arcaai/types`
 * `ai-provider-types.ts`). Every file below used to declare its own literal copy; each now derives
 * from the module, and this test fails when a second literal list comes back.
 *
 * "A literal list" = one `const` whose initializer spells two or more engine provider ids as string
 * literals. A single literal (`stt: ['vllm']`, a one-off comparison) is not a list. The console files
 * named in AC-A6 (`provider-meta.ts`, `engine-meta.ts`, `reasoning-support.ts`, `nav-config.ts`,
 * `inference-engines/api/types.ts`) belong to lane W5, which adds them to `SCANNED_FILES`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DISCOVERABLE_ENGINE_PROVIDER_IDS, LEGACY_ENGINE_PROVIDER_IDS } from '@arcaai/types';
import { ENGINE_SERVED_PROVIDERS } from '../constants';
import { AI_MODEL_PROVIDERS, DISCOVERABLE_AI_MODEL_PROVIDERS } from '../../ai-model/constants';

const REPO_ROOT = resolve(__dirname, '../../../../../..');

const SCANNED_FILES = [
  'packages/applications/src/services/ai-provider-connection/constants.ts',
  'packages/applications/src/services/ai-model/constants.ts',
  'apps/api/src/modules/ai-model/ai-model-discovery.service.ts',
] as const;

/**
 * Vocabularies whose values merely COINCIDE with engine ids. They name other things, so they are
 * not copies of the engine list and are allowed to spell their own values.
 */
const OTHER_VOCABULARIES: Readonly<Record<string, string>> = {
  AI_MODEL_LIBRARIES: 'the Hugging Face `library_name` facet (loader selection), not provider ids',
  AI_MODEL_SERVED_BY: 'the workload that executes a row (`AiModel.servedBy`), not provider ids',
};

const ENGINE_IDS = ['ollama', 'lm-studio', 'lmstudio', 'vllm', 'llama-cpp'];

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/** Each top-level `const NAME = …` with the text up to the next top-level declaration. */
function constDeclarations(source: string): Array<{ name: string; body: string }> {
  const code = stripComments(source);
  const starts = [...code.matchAll(/^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)/gm)];
  return starts.map((match, index) => {
    const from = match.index ?? 0;
    const rest = code.slice(from + match[0].length);
    const next = rest.search(/^(?:export\s+)?(?:const|let|function|class|type|interface|async\s+function)\s/m);
    return { name: match[1], body: next === -1 ? rest : rest.slice(0, next) };
  });
}

function engineLiteralsIn(body: string): string[] {
  return ENGINE_IDS.filter((id) => new RegExp(`['"\`]${id}['"\`]`).test(body));
}

export function findLiteralEngineLists(source: string): Array<{ name: string; ids: string[] }> {
  return constDeclarations(source)
    .filter(({ name }) => !(name in OTHER_VOCABULARIES))
    .map(({ name, body }) => ({ name, ids: engineLiteralsIn(body) }))
    .filter(({ ids }) => ids.length >= 2);
}

describe('TASK-1166 AC-A6 — one engine list', () => {
  it('the detector catches a literal list (guards the guard)', () => {
    const offending = "export const MY_ENGINES = new Set(['ollama', 'vllm']);\nconst ok = ['vllm'];";
    expect(findLiteralEngineLists(offending)).toEqual([{ name: 'MY_ENGINES', ids: ['ollama', 'vllm'] }]);
    expect(findLiteralEngineLists("// const X = ['ollama', 'vllm'];\nconst Y = 1;")).toEqual([]);
  });

  it.each(SCANNED_FILES)('%s declares no literal engine list of its own', (file) => {
    const source = readFileSync(resolve(REPO_ROOT, file), 'utf8');
    expect(findLiteralEngineLists(source)).toEqual([]);
  });

  it('the derived lists still say what they said before the derivation (AC-A7)', () => {
    expect(new Set(ENGINE_SERVED_PROVIDERS)).toEqual(new Set(['lm-studio', 'lmstudio', 'ollama', 'vllm', 'llama-cpp']));
    expect(new Set(ENGINE_SERVED_PROVIDERS)).toEqual(new Set(LEGACY_ENGINE_PROVIDER_IDS));
    expect([...DISCOVERABLE_AI_MODEL_PROVIDERS]).toEqual(['ollama', 'lm-studio', 'vllm', 'llama-cpp']);
    expect([...DISCOVERABLE_AI_MODEL_PROVIDERS]).toEqual([...DISCOVERABLE_ENGINE_PROVIDER_IDS]);
    for (const id of DISCOVERABLE_ENGINE_PROVIDER_IDS) expect(AI_MODEL_PROVIDERS).toContain(id);
  });
});
