#!/usr/bin/env python3
"""TASK-1184 E-17 T2-R (lab-srv-1): delete THIS run's SILO objects only (user's word 2026-11-29: "Yes, run T2-R" covers the SILO
writes and their deletion after each run). An object is deleted only when its key contains one of the run's job ids
(raw uploads, job objects, decode checkpoints) in bucket hope-recordings-arcaai. Everything else is listed, never touched.
usage: e17t2r-clean.py <run.jsonl> [--dry]     prints counts and bytes before/after (keys of unmatched objects are not printed)
       e17t2r-clean.py --count <jobId>          number of decode-memo chunk objects of that job (for run R)"""
import json, os, subprocess, sys
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
POD = 'hope-silo-ha-0'; B = 'hope-recordings-arcaai'
PRE = 'mc alias set l https://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" --insecure >/dev/null && '


def m(cmd, timeout=300):
    return subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', POD, '--', 'sh', '-c', PRE + cmd], capture_output=True, text=True, timeout=timeout).stdout


def listing(prefix=''):
    out = []
    for l in m(f'mc ls --recursive --json --insecure l/{B}/{prefix}').splitlines():
        try: j = json.loads(l)
        except Exception: continue
        if j.get('type') == 'file': out.append((j['key'], int(j.get('size', 0))))
    return out


if sys.argv[1] == '--count':
    print(len([k for k, _ in listing(f'checkpoints/jobs/{sys.argv[2]}/')])); sys.exit(0)
if sys.argv[1] == '--wait':  # --wait <jobId> <K> <timeout_s>: ONE exec that lists the job's memo prefix every ~0.1 s inside
    # the pod (a fresh exec per count took 1-2 s, longer than most of a decode) and returns once it holds >= K chunk objects.
    # Prints "<epoch> <n>" per change; exit 0 = reached K, 1 = timeout.
    j, k, t = sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    loop = (f'end=$(( $(date +%s) + {t} )); last=-1; while [ $(date +%s) -lt $end ]; do '
            f'n=$(mc ls --recursive --insecure "l/{B}/checkpoints/jobs/{j}/" 2>/dev/null | wc -l); '
            f'[ "$n" != "$last" ] && echo "$(date +%s.%N | cut -c1-14) $n" && last=$n; [ "$n" -ge {k} ] && exit 0; sleep 0.1; done; exit 1')
    r = subprocess.run(['kubectl', '-n', 'hope-v2', 'exec', POD, '--', 'sh', '-c', PRE + loop], capture_output=True, text=True, timeout=t + 60)
    print(r.stdout, end=''); sys.exit(r.returncode)
if sys.argv[1] == '--sha':  # --sha <run.jsonl>: sha256 + size of every SILO object of the run's jobs, streamed (T2-R2 U1/U5)
    import hashlib
    ids = {json.loads(l)['id'] for l in open(sys.argv[2]) if l.strip() and json.loads(l).get('id')}
    for k, sz in sorted(x for x in listing() if any(i in x[0] for i in ids)):
        h = hashlib.sha256(); n = 0
        pr = subprocess.Popen(['kubectl', '-n', 'hope-v2', 'exec', POD, '--', 'sh', '-c', PRE + f'mc cat --insecure "l/{B}/{k}"'], stdout=subprocess.PIPE)
        for b in iter(lambda: pr.stdout.read(1 << 20), b''): h.update(b); n += len(b)
        pr.wait(); print(f'{h.hexdigest()} {n} listed={sz} {k}', flush=True)
    sys.exit(0)
ids = {json.loads(l)['id'] for l in open(sys.argv[1]) if l.strip() and json.loads(l).get('id')}
L = listing(); mine = [(k, s) for k, s in L if any(i in k for i in ids)]
print(f'bucket {B}: {len(L)} objects {sum(s for _, s in L)} B; run {sys.argv[1]}: {len(ids)} jobs, {len(mine)} matching objects {sum(s for _, s in mine)} B')
by = {}
for k, s in mine: p = k.split('/')[0] + ('/checkpoints' if k.startswith('checkpoints/') else ''); by[p] = by.get(p, 0) + 1
print('matching by top prefix:', by)
if '--dry' not in sys.argv:
    # delete per job prefix: the key cut right after the path segment that IS a run job id (so a prefix never spans
    # another job); keys whose id sits in a file name, not a folder, are removed one by one
    pre, single = set(), []
    for k, _ in mine:
        parts = k.split('/'); cut = next((n for n, p in enumerate(parts[:-1]) if p in ids), None)
        if cut is None: single.append(k)
        else: pre.add('/'.join(parts[:cut + 1]) + '/')
    print(f'deleting {len(pre)} job prefixes + {len(single)} single objects')
    for p in sorted(pre): m(f'mc rm --recursive --force --insecure "l/{B}/{p}" >/dev/null', 300)
    for k in single: m(f'mc rm --force --insecure "l/{B}/{k}" >/dev/null', 60)
    L2 = listing(); left = [(k, s) for k, s in L2 if any(i in k for i in ids)]
    print(f'after: {len(L2)} objects {sum(s for _, s in L2)} B; run objects left {len(left)}')
