import json, sys, re, datetime as dt
d = sys.argv[1]
J = [json.loads(l) for l in open(f'{d}/jobs.txt') if l.startswith('{')]
ts = lambda x: dt.datetime.fromisoformat(x.replace('Z', '+00:00')).timestamp()
c = sorted(ts(j['completed']) for j in J if j.get('completed')); st = sorted(ts(j['started']) for j in J if j.get('started'))
cr = sorted(ts(j['created']) for j in J)
print(f'{len(J)} jobs; created span {cr[-1]-cr[0]:.0f} s; first start -> last complete {c[-1]-st[0]:.0f} s; {len(c)/(c[-1]-st[0])*60:.2f} jobs/min overall')
w = [(j['proc_s'], ts(j['completed']) - ts(j['started'])) for j in J if j.get('started')]
print('per job proc_s p50 %.1f, started->completed p50 %.1f s' % (sorted(x[0] for x in w)[len(w)//2], sorted(x[1] for x in w)[len(w)//2]))
# stale gauge: describe 0 vs prometheus after the last non-zero describe
cur = None; tq = []
for l in open(f'{d}/tq.txt'):
    if l.startswith('== '): cur = float(l.split()[1]); continue
    m = re.search(r'"taskQueueType": "activity",\s*"approximateBacklogCount": "?(\d+)', l)
    if cur and m: tq.append((cur, int(m.group(1))))
last_nz = max(t for t, v in tq if v > 0); z = min(t for t, v in tq if t > last_nz)
pr = [(float(a), b) for a, b in (l.split()[:2] for l in open(f'{d}/prom.txt'))]
nz = [t for t, v in pr if t > z and v not in ('0', 'none', 'err')]
print(f'describe -> 0 at +{z-st[0]:.0f} s; prometheus non-zero after that until +{(max(nz)-z) if nz else 0:.0f} s; sampling ran {pr[-1][0]-z:.0f} s past it; last prom values {[v for t,v in pr[-4:]]}')
