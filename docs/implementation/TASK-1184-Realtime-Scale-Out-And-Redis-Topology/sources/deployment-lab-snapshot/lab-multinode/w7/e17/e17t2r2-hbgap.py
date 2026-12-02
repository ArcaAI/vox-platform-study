import sys, re, collections, datetime as dt
d = sys.argv[1]; hb = collections.defaultdict(list); att = collections.defaultdict(set)
for l in open(f'{d}/hb.txt'):
    p = l.split(' ', 2)
    if len(p) < 3: continue
    m = re.search(r'"lastHeartbeatTime":"?([0-9T:.\-]+)Z?', p[2]); a = re.search(r'"attempt":"?(\d+)', p[2])
    if a: att[p[1]].add(int(a.group(1)))
    if m:
        t = dt.datetime.fromisoformat(m.group(1)[:26]).timestamp()
        if not hb[p[1]] or hb[p[1]][-1] != t: hb[p[1]].append(t)
for w in sorted(set(hb) | set(att)):
    t = hb[w]; g = [round(b - a, 1) for a, b in zip(t, t[1:])]
    print(w, 'distinct heartbeats', len(t), 'max gap s', max(g) if g else None, 'gaps>10', sum(x > 10 for x in g), 'attempts', sorted(att[w]), 'gaps', g)
