#!/usr/bin/env python3
"""TASK-1184 E-13 key cleanup on the Valkey CLUSTER (r2, 2026-11-27: replaces the piped `valkey-cli -c` version, which returned
too few replies when keys lived on other primaries, so its qualify step failed and nothing was deleted). Same rule as
e2d-keyclean.sh: a session qualifies only if stt:{id}:session says status=closed, closed_at set, consultation_id empty, created_at
inside a window; only that session's keys go (stt:{id}:*, stt:wo:{id}:epoch, stream-session-*:{id}). Every SCAN, HMGET, MEMORY
USAGE and UNLINK runs on the primary that returned the key from SCAN (`valkey-cli -h <announced host>`), so no redirect is needed.
usage (lab-srv-1): e13-keyclean.py <start>-<end>[,<start>-<end>...] [--delete]"""
import datetime, os, re, subprocess, sys
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
W = [tuple(float(x) for x in w.split('-')) for w in sys.argv[1].split(',')]; DEL = '--delete' in sys.argv[2:]
def ex(pod, cmd, inp=None, t=600):
    return subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', '-i', pod, '-c', 'valkey', '--', 'sh', '-c', cmd], input=inp or '', capture_output=True, text=True, timeout=t).stdout
vp = next(f'hope-valkey-cluster-{i}' for i in range(9) if ex(f'hope-valkey-cluster-{i}', 'valkey-cli --no-auth-warning ping', t=20).strip() == 'PONG')
prim = [l.split()[1].split(',')[1] for l in ex(vp, 'valkey-cli --no-auth-warning cluster nodes').splitlines() if 'master' in l.split()[2] and 'fail' not in l.split()[2]]
def vh(h, lines, per=1): return ex(vp, f'valkey-cli -h {h} --no-auth-warning', ''.join(l + '\n' for l in lines)).split('\n')[:per * len(lines)]
def q(k): return '"' + k.replace('"', '\\"') + '"'
UID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
def ts(v):
    try: d = datetime.datetime.fromisoformat(v.replace('Z', '+00:00')); return (d if d.tzinfo else d.replace(tzinfo=datetime.timezone.utc)).timestamp()
    except Exception: return None
nk = tot_q = tot_skip = tot_b = tot_u = 0; pat = {}
for h in prim:
    keys = [k for k in ex(vp, f'valkey-cli -h {h} --no-auth-warning --scan --count 1000').splitlines() if k]; nk += len(keys)
    ids = sorted({m.group(1) for k in keys if (m := re.fullmatch(r'stt:\{([0-9a-f-]{36})\}:session', k))})
    raw = vh(h, [f'HMGET {q("stt:{%s}:session" % s)} status closed_at created_at consultation_id' for s in ids], 4) if ids else []
    assert len(raw) == 4 * len(ids), (h, len(raw), len(ids))
    test = set()
    for i, s in enumerate(ids):
        st, cl, cr, co = raw[4 * i:4 * i + 4]; t = ts(cr)
        if t and any(a <= t <= b for a, b in W):
            if st == 'closed' and cl and not co: test.add(s)
            else: tot_skip += 1
    tot_q += len(test)
    tk = [k for k in keys if (m := UID.search(k)) and m.group(0) in test and k.startswith(('stt:{', 'stt:wo:{', 'stream-session-'))]
    if not tk: continue
    mem = vh(h, [f'MEMORY USAGE {q(k)} SAMPLES 0' for k in tk])
    for k, b in zip(tk, mem):
        p = UID.sub('<id>', k); n, bb = pat.get(p, (0, 0)); bi = int(b) if b.strip().isdigit() else 0; pat[p] = (n + 1, bb + bi); tot_b += bi
    if DEL: tot_u += sum(int(x) for x in vh(h, [f'UNLINK {q(k)}' for k in tk]) if x.strip().isdigit())
print(f'   primaries scanned: {len(prim)}, keys {nk}')
print(f'sessions in window: qualifying {tot_q}, not closed / consultation-bound (kept) {tot_skip}; keys {sum(n for n, _ in pat.values())}')
for p, (n, b) in sorted(pat.items(), key=lambda x: -x[1][1]): print(f'   {n:6d} {b/1e6:8.2f} MB {p}')
print(f'   total {tot_b/1e6:.1f} MB')
if DEL: print(f'   unlinked {tot_u}')
for h in prim:
    mi = ex(vp, f'valkey-cli -h {h} --no-auth-warning info memory'); um = re.search(r'used_memory_human:(\S+)', mi)
    print(f'   primary {h.split(".")[0]} used_memory {um.group(1) if um else "?"} dbsize {ex(vp, f"valkey-cli -h {h} --no-auth-warning dbsize").strip()}')
