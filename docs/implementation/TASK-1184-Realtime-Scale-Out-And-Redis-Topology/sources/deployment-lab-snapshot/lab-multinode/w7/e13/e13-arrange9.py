#!/usr/bin/env python3
"""TASK-1184 E-13 r9 (§23, OD-W7-65), lab-srv-1: arrange a 3-primary x 2-replica Valkey Cluster (9 pods) with role changes only.
Goal (checked, then reached with the fewest moves):
  SPREAD  every shard's 3 pods are on 3 different nodes (no node holds two pods of one shard);
  TARGET  one ELIGIBLE node (not the api pod's, the PG primary's, the Vault leader's or a CNPG operator's) holds a primary P
          and a replica R of another shard (the VM-stop victim of r9 case a).
Moves: CLUSTER REPLICATE <master-id> on a replica (it serves another shard; a move is taken only while its old shard keeps
>= 1 other replica), then CLUSTER FAILOVER (graceful, on a replica) to put the chosen primary in place. Pods never move.
User's own word in the L-LAB session 2026-11-29: "Yes, change and run r9 (Recommended)".
usage: [AVOID_APP_NODES=1] e13-arrange9.py [--check]   (--check: report SPREAD / TARGET only, change nothing)
Prints layout-before / every action / layout-after, then `SPREAD ok|BAD ...` and `TARGET <node> <P> <R> <R's primary>`.
Exit 0 = SPREAD ok and TARGET found; 3 = no assignment can meet both on this placement; 4 = a move did not settle."""
import itertools, json, os, subprocess, sys, time
os.environ.setdefault('KUBECONFIG', '/etc/rancher/k3s/k3s.yaml')
NS = 'hope-v2'


def sh(args, timeout=60):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout).stdout


def kj(*a):
    return json.loads(sh(['kubectl', '-n', NS, *a, '-o', 'json']))


def vcli(pod, cmd, timeout=30):
    return sh(['kubectl', '-n', NS, 'exec', pod, '-c', 'valkey', '--', 'sh', '-c', f'valkey-cli --no-auth-warning {cmd}'], timeout)


def unsafe_nodes():
    un = set()
    pp = kj('get', 'cluster.postgresql.cnpg.io', 'hope-pg')['status']['currentPrimary']
    un.add(kj('get', 'pod', pp)['spec']['nodeName'])
    for v in range(3):
        try:
            st = json.loads(sh(['kubectl', '-n', NS, 'exec', f'hope-vault-{v}', '-c', 'vault', '--', 'vault', 'status', '-format=json']))
            if st.get('is_self'): un.add(kj('get', 'pod', f'hope-vault-{v}')['spec']['nodeName'])
        except Exception: pass
    op = json.loads(sh(['kubectl', 'get', 'pod', '-A', '-l', 'app.kubernetes.io/name=cloudnative-pg', '-o', 'json']))
    return un | {p['spec']['nodeName'] for p in op['items']}


def layout():
    pods = {p['metadata']['name']: p['spec']['nodeName'] for p in kj('get', 'pod', '-l', 'app=hope-valkey-cluster')['items']}
    view = next((p for p in sorted(pods) if 'cluster_state:ok' in vcli(p, 'cluster info')), None)
    assert view, 'no node reports cluster_state:ok'
    L = {}
    for l in vcli(view, 'cluster nodes').splitlines():
        f = l.split()
        if len(f) < 8: continue
        host = f[1].split(',')[1].split('.')[0] if ',' in f[1] else f[1]
        L[host] = dict(id=f[0], role='master' if 'master' in f[2] else 'replica', fail='fail' in f[2], master=f[3],
                       slots=' '.join(x for x in f[8:] if not x.startswith('[')), link=f[7], node=pods.get(host))
    return L


def shard_of(L, h):  # the primary (host) whose shard h belongs to
    n = L[h]
    return h if n['role'] == 'master' else next(k for k in L if L[k]['id'] == n['master'])


def show(tag, L):
    for h in sorted(L, key=lambda x: int(x.rsplit('-', 1)[1])):
        n = L[h]
        print(f"{tag}: {h} {n['role']}{' FAIL' if n['fail'] else ''} node={n['node']} shard={shard_of(L, h)} slots={n['slots'] or '-'} {n['link']}")


def check(L, eligible):
    """SPREAD problems and the first TARGET on the live layout."""
    groups = {}
    for h in L: groups.setdefault(shard_of(L, h), []).append(h)
    bad = [f'{m}: ' + ','.join(f'{h}@{L[h]["node"]}' for h in hs) for m, hs in groups.items() if len({L[h]['node'] for h in hs}) < len(hs)]
    tgt = None
    for p in sorted(L):
        if L[p]['role'] != 'master' or L[p]['node'] not in eligible: continue
        for r in sorted(L):
            if L[r]['role'] == 'replica' and L[r]['node'] == L[p]['node'] and shard_of(L, r) != p:
                tgt = (L[p]['node'], p, r, shard_of(L, r)); break
        if tgt: break
    return bad, tgt


def plan(L, eligible):
    """Fewest moves: assign the 6 non-primary-slot pods... search over every split of the 9 pods into the 3 shards (each
    shard keeps its slots, i.e. its current primary's group id) with one primary per shard chosen from its pods."""
    masters = sorted(h for h in L if L[h]['role'] == 'master')
    others = sorted(h for h in L if h not in masters)
    best = None
    # each non-master pod goes to one shard; every shard gets exactly 2 of them
    for combo in itertools.product(range(3), repeat=len(others)):
        if any(combo.count(i) != 2 for i in range(3)): continue
        grp = {m: [m] + [o for o, c in zip(others, combo) if c == i] for i, m in enumerate(masters)}
        if any(len({L[h]['node'] for h in g}) < 3 for g in grp.values()): continue
        moves = [(o, masters[c]) for o, c in zip(others, combo) if shard_of(L, o) != masters[c]]
        for prim in itertools.product(*[grp[m] for m in masters]):
            # new primary per shard; target: an eligible node with a new primary and a replica of another shard
            role = {h: 'master' if h in prim else 'replica' for g in grp.values() for h in g}
            sh_of = {h: m for m, g in grp.items() for h in g}
            tgt = None
            for p in prim:
                n = L[p]['node']
                if n not in eligible: continue
                r = next((h for h in role if role[h] == 'replica' and L[h]['node'] == n and sh_of[h] != sh_of[p]), None)
                if r: tgt = (n, p, r, sh_of[r]); break
            if not tgt: continue
            fo = [p for p in prim if L[p]['role'] != 'master']
            cost = len(moves) + len(fo)
            if best is None or cost < best[0]: best = (cost, moves, fo, tgt)
    return best


def settled(timeout=180):
    t = time.time()
    while time.time() - t < timeout:
        try:
            L = layout()
            reps = [h for h in L if L[h]['role'] == 'replica' and not L[h]['fail'] and L[h]['link'] == 'connected']
            ms = [h for h in L if L[h]['role'] == 'master' and not L[h]['fail'] and L[h]['slots']]
            up = all('master_link_status:up' in vcli(h, 'info replication') for h in reps)
            per = {m: sum(1 for r in reps if L[r]['master'] == L[m]['id']) for m in ms}
            if len(ms) == 3 and len(reps) == 6 and up and all(v >= 1 for v in per.values()): return L
        except Exception as e: print('settle-retry', e)
        time.sleep(3)
    return None


def main():
    api = kj('get', 'pod', '-l', 'app=hope-api')['items'][0]['spec']['nodeName']
    un = unsafe_nodes()
    L = layout(); show('layout-before', L)
    # r10 (D-15): with AVOID_APP_NODES=1 a node running any hope-api or hope-stt pod is not eligible either.
    app = set()
    if os.environ.get('AVOID_APP_NODES') == '1':
        for lab in ('app=hope-api', 'app=hope-stt'):
            app |= {p['spec'].get('nodeName') for p in kj('get', 'pod', '-l', lab)['items']}
    eligible = {n for n in {x['node'] for x in L.values()} if n and n.startswith('lab-cpu-') and n != api and n not in un and n not in app}
    print(f'api-node {api}; unsafe {sorted(un)}; api/stt nodes {sorted(x for x in app if x)}; eligible {sorted(eligible)}')
    bad, tgt = check(L, eligible)
    if '--check' in sys.argv or (not bad and tgt):
        print('SPREAD', 'ok' if not bad else 'BAD ' + '; '.join(bad))
        if tgt: print('TARGET', *tgt)
        return 0 if (not bad and tgt) else 3
    best = plan(L, eligible)
    if not best: print('SPREAD BAD and no assignment meets SPREAD + TARGET on this placement'); return 3
    cost, moves, fo, tgt = best
    print(f'plan: {cost} change(s): REPLICATE {moves}; FAILOVER {fo}; target {tgt}')
    pending = list(moves)
    while pending:  # take a move only while its source shard keeps >= 1 other replica
        L = layout()
        cnt = {}
        for h in L:
            if L[h]['role'] == 'replica': cnt[shard_of(L, h)] = cnt.get(shard_of(L, h), 0) + 1
        mv = next((m for m in pending if cnt.get(shard_of(L, m[0]), 0) >= 2), None)
        if not mv: print('no safe move left (a shard would lose its last replica)'); return 4
        o, dest = mv
        print(f'action: CLUSTER REPLICATE on {o} -> {dest} ({L[dest]["id"]})'); print(vcli(o, f'cluster replicate {L[dest]["id"]}').strip())
        pending.remove(mv)
        if not settled(): print('not settled after', mv); return 4
    for p in fo:
        print(f'action: CLUSTER FAILOVER on {p}'); print(vcli(p, 'cluster failover').strip())
        if not settled(): print('not settled after failover', p); return 4
    L = layout(); show('layout-after', L)
    bad, tgt = check(L, eligible)
    print('SPREAD', 'ok' if not bad else 'BAD ' + '; '.join(bad))
    if tgt: print('TARGET', *tgt)
    return 0 if (not bad and tgt) else 4


sys.exit(main())
