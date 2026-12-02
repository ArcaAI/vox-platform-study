#!/usr/bin/env python3
"""TASK-1184 E-13 r8 (§21), lab-srv-1: arrange the Valkey Cluster roles so that ONE eligible lab-cpu node holds a primary P and the
ONLY replica R of another shard, and NOT P's own replica. Eligible = not the api pod's node, not the PG primary's, the Vault
leader's or a CNPG operator's node. Only role changes, never a pod move:
  CLUSTER FAILOVER (graceful, run on a replica: it becomes primary of its own shard), and
  CLUSTER REPLICATE <master-id> (run on a replica: it serves another shard; used in pairs to swap two replicas).
User's own word in the L-LAB session 2026-11-29: "Yes, run r8 (Recommended)".
Prints `layout-before`, every action, `layout-after`, then `TARGET <node> <P> <R> <R's primary>` and exits 0.
Exit 3 = no eligible node holds two Cluster pods (a new placement is needed); exit 4 = arrangement failed."""
import json, os, subprocess, sys, time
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
    un |= {p['spec']['nodeName'] for p in op['items']}
    return un


def layout():
    pods = {p['metadata']['name']: p['spec']['nodeName'] for p in kj('get', 'pod', '-l', 'app=hope-valkey-cluster')['items']}
    view = next((p for p in sorted(pods) if 'cluster_state:ok' in vcli(p, 'cluster info')), None)
    assert view, 'no node reports cluster_state:ok'
    nodes = {}
    for l in vcli(view, 'cluster nodes').splitlines():
        f = l.split()
        if len(f) < 8: continue
        host = f[1].split(',')[1].split('.')[0] if ',' in f[1] else f[1]
        nodes[host] = dict(id=f[0], role='master' if 'master' in f[2] else 'replica', fail='fail' in f[2], master=f[3],
                           slots=' '.join(x for x in f[8:] if not x.startswith('[')), link=f[7], node=pods.get(host))
    return nodes


def show(tag, L):
    for h in sorted(L):
        n = L[h]; m = next((k for k in L if L[k]['id'] == n['master']), '-')
        print(f"{tag}: {h} {n['role']}{' FAIL' if n['fail'] else ''} node={n['node']} of={m} slots={n['slots'] or '-'} {n['link']}")


def target(L, eligible):
    for p, n in L.items():
        if n['role'] != 'master' or n['node'] not in eligible: continue
        on = [h for h in L if L[h]['node'] == n['node'] and h != p]
        if any(L[h]['master'] == n['id'] for h in on): continue  # P's own replica on the node: no failover possible
        for r in on:
            if L[r]['role'] == 'replica' and L[r]['master'] != n['id']:
                rp = next(k for k in L if L[k]['id'] == L[r]['master'])
                if sum(1 for h in L if L[h]['master'] == L[rp]['id']) == 1:
                    return n['node'], p, r, rp
    return None


def settled(timeout=120):
    t = time.time()
    while time.time() - t < timeout:
        try:
            L = layout()
            reps = [h for h in L if L[h]['role'] == 'replica' and not L[h]['fail'] and L[h]['link'] == 'connected']
            ms = [h for h in L if L[h]['role'] == 'master' and not L[h]['fail'] and L[h]['slots']]
            up = all('master_link_status:up' in vcli(h, 'info replication') for h in reps)
            if len(reps) == 3 and len(ms) == 3 and up and len({L[h]['master'] for h in reps}) == 3: return L
        except Exception as e: print('settle-retry', e)
        time.sleep(3)
    return None


def main():
    api = kj('get', 'pod', '-l', 'app=hope-api')['items'][0]['spec']['nodeName']
    un = unsafe_nodes()
    L = layout(); show('layout-before', L)
    eligible = {n for n in {x['node'] for x in L.values()} if n and n.startswith('lab-cpu-') and n != api and n not in un}
    print(f'api-node {api}; unsafe {sorted(un)}; eligible {sorted(eligible)}')
    for step in range(4):
        t = target(L, eligible)
        if t:
            show('layout-after', L); print('TARGET', *t); return 0
        cand = [n for n in sorted(eligible) if sum(1 for h in L if L[h]['node'] == n) >= 2]
        if not cand: print('no eligible node holds two Cluster pods'); return 3
        x = cand[0]; on = sorted(h for h in L if L[h]['node'] == x)
        roles = [L[h]['role'] for h in on]
        if roles.count('master') >= 2:  # two primaries: fail one over to its replica elsewhere
            p = [h for h in on if L[h]['role'] == 'master'][0]
            r = next(h for h in L if L[h]['master'] == L[p]['id'])
            print(f'action {step}: {x} holds primaries {on}; CLUSTER FAILOVER on {r} (replica of {p})'); print(vcli(r, 'cluster failover').strip())
        elif roles.count('replica') >= 2:  # two replicas: promote one
            r = [h for h in on if L[h]['role'] == 'replica'][0]
            print(f'action {step}: {x} holds replicas {on}; CLUSTER FAILOVER on {r}'); print(vcli(r, 'cluster failover').strip())
        else:  # a primary and its own replica: swap that replica with another shard's replica
            p = next(h for h in on if L[h]['role'] == 'master'); r = next(h for h in on if L[h]['role'] == 'replica')
            r2 = next(h for h in sorted(L) if L[h]['role'] == 'replica' and L[h]['master'] != L[p]['id'] and L[h]['node'] != x)
            m2 = L[r2]['master']
            print(f'action {step}: {x} holds {p} and its own replica {r}; CLUSTER REPLICATE {r} -> {m2}, {r2} -> {L[p]["id"]}')
            print(vcli(r, f'cluster replicate {m2}').strip()); print(vcli(r2, f'cluster replicate {L[p]["id"]}').strip())
        L = settled()
        if not L: print('not settled after the action'); return 4
        show(f'layout-step{step}', L)
    print('no target after 4 actions'); return 4


sys.exit(main())
