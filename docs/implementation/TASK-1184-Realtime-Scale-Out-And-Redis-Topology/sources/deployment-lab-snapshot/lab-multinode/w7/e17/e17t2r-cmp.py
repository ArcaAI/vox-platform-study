import re, sys, bisect, collections
d = sys.argv[1]
tq = []; cur = None
for l in open(f'{d}/tq.txt'):
    if l.startswith('== '): cur = float(l.split()[1]); continue
    m = re.search(r'"taskQueueType": "activity",\s*"approximateBacklogCount": "?(\d+)', l)
    if cur and m: tq.append((cur, int(m.group(1))))
    elif cur and '"stats"' not in l and l.strip(): pass
match = collections.defaultdict(float)
for l in open(f'{d}/match.txt'):
    p = l.split(' ', 2)
    if 'task_type="Activity"' in p[2]: match[float(p[0])] += float(p[2].rsplit(' ', 1)[1])
mt = sorted(match.items())
prom = [(float(a), float(b)) for a, b in (l.split()[:2] for l in open(f'{d}/prom.txt')) if b not in ('none', 'err')]
def near(series, t):
    ts = [x[0] for x in series]; i = bisect.bisect_left(ts, t)
    c = [series[j] for j in (i - 1, i) if 0 <= j < len(series)]
    return min(c, key=lambda x: abs(x[0] - t)) if c else None
print(f'samples: describe {len(tq)}, matching {len(mt)}, prometheus {len(prom)}')
if not tq: sys.exit()
t0 = tq[0][0]; rows = []
for t, v in tq:
    m = near(mt, t); p = near(prom, t)
    rows.append((t, v, m[1] if m else None, p[1] if p else None))
dm = collections.Counter(int(r[2] - r[1]) for r in rows if r[2] is not None)
dp = collections.Counter(int(r[3] - r[1]) for r in rows if r[3] is not None)
print('matching - describe:', sorted(dm.items())); print('prometheus - describe:', sorted(dp.items()))
print('within 1: matching %.1f %%, prometheus %.1f %%' % (100 * sum(n for k, n in dm.items() if abs(k) <= 1) / max(1, sum(dm.values())), 100 * sum(n for k, n in dp.items() if abs(k) <= 1) / max(1, sum(dp.values()))))
# lag: for each change of the describe value, seconds until prometheus first shows the same value
lags = []; prev = None
for t, v in tq:
    if prev is not None and v != prev:
        hit = next((pt for pt, pv in prom if pt >= t - 1 and int(pv) == v), None)
        if hit is not None and hit - t < 120: lags.append(round(hit - t, 1))
    prev = v
if lags: lags.sort(); print(f'prometheus catch-up after a describe change: n={len(lags)} p50 {lags[len(lags)//2]} s max {lags[-1]} s')
step = max(1, len(rows) // 25)
for r in rows[::step]: print(f'  t+{r[0]-t0:6.0f}s describe {r[1]:3d} matching {r[2]} prometheus {r[3]}')
