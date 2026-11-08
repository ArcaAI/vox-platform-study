/**
 * TASK-1165 lane C (AC-1, console half) — the GPU cards of the vLLM panel: per card its total and
 * free memory, a bar of the pool budgets placed there + other workloads + headroom, the replicas on
 * it, and the degraded states (no DCGM, a card only a heartbeat reports, no heartbeat).
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { VllmGpuCards } from '../vllm-gpu-cards';
import { makeCard, makeView, POD_A } from './vllm-test-data';

afterEach(cleanup);

function card(name: RegExp | string) {
  return screen.getByRole('article', { name });
}

describe('VllmGpuCards', () => {
  it('shows each card with its total, free memory, reservations and replicas', () => {
    render(<VllmGpuCards view={makeView({ cards: [makeCard()] })} />);
    const gpu = card('GPU 0 · NVIDIA RTX 2000 Ada');
    expect(within(gpu).getByText('16 GiB total · 8 GiB free')).toBeDefined();

    const reserved = within(gpu).getByRole('list', { name: 'Reserved on GPU 0' });
    expect(reserved.textContent).toContain('Pool asr: 1 replica × 6 GiB = 6 GiB');
    expect(reserved.textContent).toContain('Other workloads: 2 GiB now, 3 GiB 24 h peak');
    expect(reserved.textContent).toContain('Headroom: 1 GiB');
    expect(reserved.textContent).toContain('Unreserved: 6 GiB');

    const bar = within(gpu).getByRole('img');
    expect(bar.getAttribute('aria-label')).toBe('GPU 0: pools 6 GiB, other workloads 3 GiB (24 h peak), headroom 1 GiB, 6 GiB unreserved of 16 GiB');

    const replicas = within(gpu).getByRole('list', { name: 'Replicas on GPU 0' });
    expect(replicas.textContent).toContain(POD_A);
    expect(replicas.textContent).toContain('pool asr · 5 GiB resident');
  });

  it('flags a card whose reservations exceed its total', () => {
    render(<VllmGpuCards view={makeView({ cards: [makeCard({ pools: [{ pool: 'asr', replicas: 2, vramBudgetGiB: 7 }] })] })} />);
    const gpu = card(/GPU 0/);
    expect(within(gpu).getByText('Over capacity')).toBeDefined();
    expect(within(gpu).getByRole('list', { name: 'Reserved on GPU 0' }).textContent).toContain('Over by 2 GiB');
  });

  it('says so when DCGM is unavailable: other workloads unknown, capacity changes need force', () => {
    const view = makeView({
      dcgm: 'unavailable',
      cards: [makeCard({ source: 'heartbeat', otherWorkloadsMiB: null, otherWorkloadsPeakMiB24h: null })],
    });
    render(<VllmGpuCards view={view} />);
    const notice = screen.getByTestId('vllm-dcgm-unavailable');
    expect(notice.textContent).toContain('DCGM readings are unavailable');
    expect(notice.textContent).toContain('GPU_INVENTORY_UNAVAILABLE');
    const gpu = card(/GPU 0/);
    expect(within(gpu).getByText('Only a replica heartbeat reports this card; other workloads on it are unknown.')).toBeDefined();
    expect(within(gpu).getByRole('list', { name: 'Reserved on GPU 0' }).textContent).toContain('Other workloads: unknown (no DCGM reading)');
  });

  it('says a placed card with no live replica has no heartbeat', () => {
    render(<VllmGpuCards view={makeView({ cards: [makeCard({ replicas: [] })] })} />);
    expect(within(card(/GPU 0/)).getByText('No replica heartbeat from this card.')).toBeDefined();
  });

  it('says replica state is unknown while heartbeats are unavailable', () => {
    render(<VllmGpuCards view={makeView({ heartbeat: 'unavailable', cards: [makeCard({ replicas: [] })] })} />);
    expect(within(card(/GPU 0/)).getByText('Replica state unknown: heartbeats could not be read.')).toBeDefined();
  });

  it('shows an empty state when no card is reported', () => {
    render(<VllmGpuCards view={makeView({ dcgm: 'unavailable', cards: [] })} />);
    expect(screen.getByText('No GPU reported')).toBeDefined();
  });

  it('has no axe violations', async () => {
    const { container } = render(<VllmGpuCards view={makeView({ cards: [makeCard(), makeCard({ index: 1, uuid: 'GPU-2', replicas: [], pools: [] })] })} />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
