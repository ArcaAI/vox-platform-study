/**
 * BUG-101 — the console image must run in any environment, so no environment host may reach the
 * browser bundle. The Dockerfile enforces it on `.next/static` after `next build`
 * (`grep -rlE 'taphuynh\.dev|localhost:8868'`); this test catches the same mistake minutes
 * earlier, at unit-test time, over the client UI source (features and shared). A host the
 * UI needs comes from runtime config (CONSOLE_GATEWAY_ORIGIN) or from an admin-entered value;
 * a placeholder uses a neutral example such as `https://gitlab.example.com`.
 *
 * Added after TASK-1165: a GitLab card placeholder `https://git.taphuynh.dev` failed the
 * image build in CI.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const CLIENT_DIRS = ['features', 'shared'];
const ENVIRONMENT_HOST = /taphuynh\.dev|localhost:8868/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('client UI source (BUG-101)', () => {
  it('names no environment host', () => {
    const offenders = CLIENT_DIRS.flatMap((d) => sourceFiles(join(ROOT, d)))
      .filter((file) => ENVIRONMENT_HOST.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));
    expect(offenders).toEqual([]);
  });
});
