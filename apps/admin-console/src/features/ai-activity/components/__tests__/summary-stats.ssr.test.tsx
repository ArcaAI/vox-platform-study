// @vitest-environment node
/**
 * TASK-1166 local browser check: `/ai-activity` crashed during SERVER rendering with
 * "window is not defined" — `SummaryStats` read the browser global `window` (a leftover of a
 * removed `window` prop). The summary must render on the server.
 */
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SummaryStats } from '../requests-tab';

describe('SummaryStats on the server', () => {
  it('renders without touching browser globals', () => {
    const html = renderToString(
      <SummaryStats
        pending={false}
        summary={{ requests: 12, attempts: 15, failedRequests: 1, failurePct: 8.3, fallbackServedPct: 9.1, p95LatencyMs: 2800, buckets: [] } as never}
      />,
    );
    expect(html).toContain('In the chosen time range');
  });
});
