import json, sys, datetime as dt
b0 = dt.datetime.fromisoformat(sys.argv[2]).replace(tzinfo=dt.timezone.utc).timestamp(); b1 = b0 + 25.0
rows = []
for l in open(sys.argv[1]):
    l = l.strip()
    if not l.startswith('{'):
        if 'ERR' in l or 'WRN' in l: print('LOG', l[:240])
        continue
    d = json.loads(l)
    if 'RequestHost' not in d: continue
    t = dt.datetime.fromisoformat(d['StartUTC'][:26].rstrip('Z')).replace(tzinfo=dt.timezone.utc).timestamp()
    rows.append((t - b0, d.get('ServiceAddr'), d.get('RetryAttempts'), d.get('OriginStatus'), d.get('DownstreamStatus'), d['Duration'] / 1e9))
print('requests', len(rows), ' block from 0.00 to +25.0 s')
for a in sorted(set(r[1] for r in rows)):
    rr = [r for r in rows if r[1] == a]
    inb = [r for r in rr if 0 <= r[0] < 25]
    print(a, 'n', len(rr), 'during block', len(inb))
print('retried (t, final server, attempts, status, duration s):')
for r in rows:
    if r[2] or r[5] > 1 or r[4] != 200: print('  %+.2f %s attempts=%s origin=%s down=%s %.2f s' % (r[0], r[1], r[2], r[3], r[4], r[5]))
