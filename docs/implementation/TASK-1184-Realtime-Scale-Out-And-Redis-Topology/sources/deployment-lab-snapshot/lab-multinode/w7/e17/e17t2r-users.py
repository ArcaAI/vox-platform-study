#!/usr/bin/env python3
"""TASK-1184 E-17 T2-R (lab-srv-1): lab clinician test users for the batch backlog run (several owners, because
stt.batch.maxActiveJobsPerUser is 5 per owner). User's own word in the L-LAB session, 2026-11-29: "Create 5 test users
(Recommended)" (passwords only in /root/lab-secrets, soft-deleted after the run).
usage: e17t2r-users.py discover                 roles + departments of the lab tenant (names/ids only)
       e17t2r-users.py create <roleId> <deptId> [n=5]   creates e17u1..n, writes /root/lab-secrets/e17-users.env (0600)
       e17t2r-users.py verify                   logs each user in (prints status only)
       e17t2r-users.py delete                   DELETE admin/users/<id> (soft delete) for every user in the env file
Never prints a password or a token."""
import json, os, time, secrets, string, sys, http.client
HOST = 'api.hope.invalid'; TENANT = '50000000-0000-0000-0000-000000000001'; VIP = '10.10.1.65'
ENV = '/root/lab-secrets/e17-users.env'
V = {}
for l in open('/root/lab-secrets/values.env'):
    if '=' in l and not l.startswith('#'): k, v = l.strip().split('=', 1); V[k] = v.strip().strip('"').strip("'")


def req(method, path, body=None, h=None):
    c = http.client.HTTPConnection(VIP, 80, timeout=60)
    c.request(method, '/api/v1' + path, body=json.dumps(body) if body is not None else None,
              headers={'Host': HOST, 'Content-Type': 'application/json', **(h or {})})
    r = c.getresponse(); d = r.read(); c.close()
    try: return r.status, json.loads(d)
    except Exception: return r.status, {'raw': d[:200].decode(errors='replace')}


TKEY = None


def tenant_key():
    global TKEY
    if TKEY is None:
        s, j = req('GET', f'/admin/tenants/{TENANT}', h=admin())
        d = j.get('data', j) if isinstance(j, dict) else {}
        TKEY = d.get('tenantKey') or d.get('key') or d.get('slug')
        print('tenant key lookup', s, 'found' if TKEY else f'missing {sorted(d)[:20]}')
    return TKEY


def login(u, p, why=False, tk=None):
    s, j = req('POST', '/auth/login', {'username': u, 'password': p, **({'tenantKey': tk} if tk else {})})
    t = j.get('token') if isinstance(j, dict) else None
    if why and not t: return s, None, {k: j.get(k) for k in ('code', 'message', 'statusCode', 'error')} if isinstance(j, dict) else str(j)[:200]
    return (s, t, None) if why else (s, t)


def admin():
    for attempt in range(8):  # the login route is rate-limited (429): retry, never fail open
        s, t = login(V['BOOTSTRAP_SUPER_ADMIN_USERNAME'], V['BOOTSTRAP_SUPER_ADMIN_PASSWORD'])
        if t: break
        print(f'admin login {s}: retry in 25 s', flush=True); time.sleep(25)
    assert t, f'admin login {s}'
    return {'Authorization': 'Bearer ' + t, 'x-tenant-id': TENANT}


def items(j):
    if isinstance(j, list): return j
    for k in ('data', 'items', 'results'):
        if isinstance(j.get(k), list): return j[k]
    return []


def users():
    out = []
    for l in open(ENV):
        if l.startswith('E17U'):
            k, v = l.strip().split('=', 1); out.append(json.loads(v))
    return out


cmd = sys.argv[1]
if cmd == 'discover':
    A = admin()
    s, j = req('GET', '/admin/rbac/roles?limit=100', h=A); print('roles', s)
    for r in items(j): print('  role', r.get('id'), r.get('name'), r.get('tenantId'))
    s, j = req('GET', '/admin/departments?limit=100', h=A); print('departments', s)
    for d in items(j): print('  dept', d.get('id'), d.get('name'), d.get('tenantId'))
elif cmd == 'create':
    role, dept, n = sys.argv[2], sys.argv[3], int(sys.argv[4]) if len(sys.argv) > 4 else 5
    assert not os.path.exists(ENV), f'{ENV} exists: delete the old users first'
    A = admin(); fd = os.open(ENV, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write('# TASK-1184 E-17 T2-R lab test users (soft-delete with e17t2r-users.py delete)\n')
        for i in range(1, n + 1):
            u = f'e17u{i}-{secrets.token_hex(3)}'
            alphabet = string.ascii_letters + string.digits
            p = ''.join(secrets.choice(alphabet) for _ in range(20)) + 'aZ9!'
            s, j = req('POST', '/admin/users', {'username': u, 'password': p, 'email': f'{u}@lab.hope.invalid', 'roleId': role,
                                                 'departmentId': dept, 'isPrimaryDepartment': True}, A)
            uid = (j.get('id') or (j.get('data') or {}).get('id')) if isinstance(j, dict) else None
            print('create', u, s, uid or str(j)[:200])
            if uid: f.write(f'E17U{i}=' + json.dumps({'u': u, 'p': p, 'id': uid}) + '\n'); f.flush()
elif cmd == 'verify':
    for x in users():
        s, t, w = login(x['u'], x['p'], True, tenant_key()); print('login', x['u'], s, 'token' if t else f'no-token {w}'); time.sleep(5)
elif cmd == 'delete-ids':  # by user id only (run M-R: the first delete hit 429 after which the secrets file was already gone)
    A = admin()
    for uid in sys.argv[2:]:
        s, j = req('DELETE', f"/admin/users/{uid}", h=A); print('delete', uid, s, '' if s < 300 else str(j)[:200])
        s, j = req('GET', f"/admin/users/{uid}", h=A); print('  get after', s, (j.get('deletedAt') or (j.get('data') or {}).get('deletedAt') or j.get('code')) if isinstance(j, dict) else '')
elif cmd == 'delete':
    A = admin()
    for x in users():
        s, j = req('DELETE', f"/admin/users/{x['id']}", h=A); print('delete', x['u'], x['id'], s, '' if s < 300 else str(j)[:200])
