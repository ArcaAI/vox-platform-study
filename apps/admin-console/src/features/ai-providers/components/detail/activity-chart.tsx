import { formatNumber } from '@/shared/format';
import type { ActivityBucket } from '../../api/provider-plane';

function hourLabel(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:00`;
}

/**
 * Attempts per bucket as bars. The figure carries a text summary for assistive technology, and the
 * figures behind the bars are in a visually hidden table.
 */
export function ActivityChart({ title, buckets }: { title: string; buckets: readonly ActivityBucket[] }) {
  const max = Math.max(1, ...buckets.map((bucket) => bucket.attempts));
  const total = buckets.reduce((sum, bucket) => sum + bucket.attempts, 0);
  return (
    <figure className="flex flex-col gap-2" data-slot="activity-chart">
      <figcaption className="flex items-center justify-between text-sm font-medium">
        <span>{title}</span>
        <span className="text-muted-foreground text-xs font-normal">{formatNumber(total)} attempts</span>
      </figcaption>
      {buckets.length === 0 || total === 0 ? (
        <p className="text-muted-foreground py-6 text-center text-sm">No attempts in this window.</p>
      ) : (
        <>
          <div aria-hidden className="flex h-32 items-end gap-0.5">
            {buckets.map((bucket) => (
              <div key={bucket.bucketStart} className="bg-primary/80 min-h-px flex-1 rounded-t-sm" style={{ height: `${(bucket.attempts / max) * 100}%` }} title={`${hourLabel(bucket.bucketStart)}: ${bucket.attempts}`} />
            ))}
          </div>
          <div aria-hidden className="text-muted-foreground flex justify-between text-xs">
            <span>{hourLabel(buckets[0]!.bucketStart)}</span>
            <span>{hourLabel(buckets[buckets.length - 1]!.bucketStart)}</span>
          </div>
          <table className="sr-only">
            <caption>{title}</caption>
            <thead>
              <tr>
                <th scope="col">Starting</th>
                <th scope="col">Attempts</th>
                <th scope="col">Failed requests</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((bucket) => (
                <tr key={bucket.bucketStart}>
                  <td>{hourLabel(bucket.bucketStart)}</td>
                  <td>{bucket.attempts}</td>
                  <td>{bucket.failedRequests}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </figure>
  );
}
