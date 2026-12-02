"""E-17 503 re-check (51402c40e): status/code/Retry-After tallies of q3.jsonl, overall and in the error window."""
import json, sys, collections, time
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
print('ops', len(rows), 'by (op,status):', dict(collections.Counter((r['op'], r['status']) for r in rows)))
bad = [r for r in rows if r['status'] >= 500 or r['status'] == 0]
print('non-429 errors by (status, code, retry-after):', dict(collections.Counter((r['status'], r.get('code'), r.get('ra')) for r in bad)))
print('429 by (code, retry-after):', dict(collections.Counter((r.get('code'), r.get('ra')) for r in rows if r['status'] == 429)))
if bad:
    t0, t1 = min(r['t0'] for r in bad), max(r['t1'] for r in bad)
    print('error window', time.strftime('%H:%M:%S', time.gmtime(t0)), '->', time.strftime('%H:%M:%S', time.gmtime(t1)), round(t1 - t0, 1), 's')
    w = [r for r in rows if t0 - 1 <= r['t0'] <= t1 + 1]
    print('all ops in window by (op,status,code):', dict(collections.Counter((r['op'], r['status'], r.get('code')) for r in w)))
    per_s = collections.Counter((int(r['t0']), r['status']) for r in w)
    for s in sorted({k[0] for k in per_s}): print(' ', time.strftime('%H:%M:%S', time.gmtime(s)), {k[1]: v for k, v in per_s.items() if k[0] == s})
