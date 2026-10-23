/**
 * TASK-1094 R2-D — the "Needs attention" list does not jump under the operator.
 *
 * Seen live (TASK-1093 round 2): ~30 s after load two CRITICAL "Host memory is past its headroom"
 * rows (one per host-memory agent, identical titles, different GB) were inserted at the TOP of the
 * list and pushed the Load / Unload buttons down 134 px mid-click. Host memory is ONE resource, so
 * its over-headroom state is ONE row; and a row that appears later goes BELOW the rows already on
 * screen instead of above them.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttentionStrip } from '../attention-strip';
import { deriveAttentionItems } from '../residency-display';
import { GiB, LMS, makeCatalogue, makeDevice, STT } from './residency-test-data';

afterEach(cleanup);

const hostDevice = (agent: string, freeGiB: number) =>
  makeDevice({
    id: `cpu:${agent}`,
    kind: 'cpu',
    label: `Host memory — ${agent}`,
    totalBytes: 64 * GiB,
    freeBytes: freeGiB * GiB,
    headroomBytes: 6.4 * GiB,
    overHeadroom: true,
    unattributedBytes: 0,
    models: [],
  });

describe('host memory is one attention row', () => {
  it('merges every over-headroom host-memory device into a single critical item', () => {
    const items = deriveAttentionItems(makeCatalogue({ devices: [hostDevice('nlp', 3.2), hostDevice('stt', 1.1)], services: [] }));
    const host = items.filter((item) => item.title.startsWith('Host memory'));
    expect(host).toHaveLength(1);
    expect(host[0]!.severity).toBe('critical');
    // The tightest reading is the one that matters.
    expect(host[0]!.title).toContain('1.1 GB free');
  });

  it('still lists each GPU on its own', () => {
    const gpu0 = makeDevice({ overHeadroom: true });
    const gpu1 = makeDevice({ id: 'gpu1', label: 'GPU 1 — NVIDIA RTX 2000 Ada Generation', overHeadroom: true });
    const items = deriveAttentionItems(makeCatalogue({ devices: [gpu0, gpu1, hostDevice('nlp', 2), hostDevice('stt', 2)], services: [] }));
    expect(items.map((item) => item.title.split(' is past')[0])).toEqual(['GPU 0', 'GPU 1', 'Host memory']);
  });

  it('links the host row to the host-memory panel', () => {
    const items = deriveAttentionItems(makeCatalogue({ devices: [hostDevice('nlp', 2)], services: [] }));
    render(<AttentionStrip items={items} onLink={vi.fn()} onLoad={vi.fn()} />);
    const link = screen.getByRole('link', { name: /host memory/i });
    expect(link.getAttribute('href')).toBe('#residency-cpu-node');
  });
});

describe('a late row goes below the rows already shown', () => {
  it('keeps the existing rows in place and appends the newcomer, even when it is more critical', () => {
    const early = deriveAttentionItems(makeCatalogue({ devices: [makeDevice({ overHeadroom: true })], services: [STT, LMS] }));
    const { rerender } = render(<AttentionStrip items={early} onLink={vi.fn()} onLoad={vi.fn()} />);
    const titlesOf = () => within(screen.getByRole('region', { name: /Needs attention/ })).getAllByRole('listitem').map((row) => row.querySelector('p')!.textContent);
    const before = titlesOf();

    const later = deriveAttentionItems(makeCatalogue({ devices: [hostDevice('nlp', 2), makeDevice({ overHeadroom: true })], services: [STT, LMS] }));
    rerender(<AttentionStrip items={later} onLink={vi.fn()} onLoad={vi.fn()} />);
    const after = titlesOf();

    expect(after.slice(0, before.length)).toEqual(before);
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatch(/^Host memory is past its headroom/);
  });

  it('says how it refreshes', () => {
    const items = deriveAttentionItems(makeCatalogue({ devices: [makeDevice({ overHeadroom: true })], services: [] }));
    render(<AttentionStrip items={items} onLink={vi.fn()} onLoad={vi.fn()} />);
    expect(screen.getByText(/refreshes every 10 s/i)).toBeDefined();
    expect(screen.getByText(/new alerts are added at the bottom/i)).toBeDefined();
  });
});
