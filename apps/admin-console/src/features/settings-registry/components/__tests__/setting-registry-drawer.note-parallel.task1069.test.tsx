/**
 * TASK-1069 P-11 — the registry drawer shows the capacity-based suggestion beside a
 * `notePlan.parallel.*` value, and its Apply saves the suggested value through the drawer's own
 * write: same scope, same If-Match precondition from the prior read.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { SettingCatalogItem } from '../../api/types';
import { SettingRegistryDrawer } from '../setting-registry-drawer';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const KEY = 'notePlan.parallel.maxConcurrentNotes';
const ITEM: SettingCatalogItem = {
  key: KEY,
  tier: 'global-kv',
  dataType: 'number',
  sensitivity: 'internal',
  maxScope: 'system',
  editableBy: 'GlobalSetting',
  category: 'Consultation Note Composition',
  globalOnly: true,
  label: 'Notes generated at once per harness worker',
};

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function stubFetch(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const [path] = call.url.split('?');
      if (path === '/api/hope/admin/settings/note-plan/parallel/suggestion') {
        return Response.json({
          current: { enabled: false, maxGroups: 3, maxConcurrentNotes: 0 },
          recommended: { enabled: true, maxGroups: 3, maxConcurrentNotes: 1 },
          nodes: [],
        });
      }
      if (path === `/api/hope/admin/settings/registry/${encodeURIComponent(KEY)}` || path === `/api/hope/admin/settings/registry/${KEY}`) {
        if (call.method === 'PUT') return Response.json({ key: KEY, tier: 'global-kv', value: 1, scope: 'system', version: 3 });
        return Response.json({ key: KEY, tier: 'global-kv', value: 0, sourceScope: 'system', version: 2 }, { headers: { etag: '"2"' } });
      }
      throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SettingRegistryDrawer — note-parallel suggestion', () => {
  it('applies the suggested value at system scope with If-Match from the prior read', async () => {
    const calls = stubFetch();
    renderWithProviders(<SettingRegistryDrawer item={ITEM} open onOpenChange={() => {}} isElevated workingTenantName={null} />);

    const apply = await screen.findByRole('button', { name: /apply suggestion/i });
    fireEvent.click(apply);

    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.headers.get('if-match')).toBe('"2"');
    expect(put.body).toEqual({ value: 1, scope: 'system' });
  });

  it('is not shown to a tenant admin (the read is platform-admin only)', async () => {
    const calls = stubFetch();
    renderWithProviders(<SettingRegistryDrawer item={ITEM} open onOpenChange={() => {}} isElevated={false} />);
    await screen.findByText('New value');
    expect(screen.queryByRole('button', { name: /apply suggestion/i })).toBeNull();
    expect(calls.some((c) => c.url.includes('note-plan/parallel/suggestion'))).toBe(false);
  });
});
