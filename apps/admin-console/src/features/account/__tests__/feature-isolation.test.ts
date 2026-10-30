import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(entry) ? [path] : [];
  });
}

describe('account feature isolation (rule 13: features never import each other)', () => {
  it('does not import the users feature', () => {
    const root = join(__dirname, '..');
    const offenders = sourceFiles(root).filter((file) => /from '@\/features\/users\//.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
