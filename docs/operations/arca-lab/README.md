# Arca-lab — access runbook

> **Summary.** Arca-lab is ArcaAI's own on-prem server estate (`192.168.112.0/24`), reached over a
> FortiGate SSL-VPN. It is NOT the deployed dev cluster (`hope-v2-dev` on VM 200, which we use as
> our staging environment) and NOT the TASK-1184 simulated lab (VMIDs 610–630, `10.10.1.6x`).
> Access set up and verified 2026-11-24. No credentials live in this file — ever.

## The three environments — do not confuse them

| Name | What it is | Network | Reached via |
|---|---|---|---|
| **Arca-lab** (this doc) | ArcaAI-owned servers: 1 k8s master, 1 AI/ML GPU worker, 5 workers | `192.168.112.0/24` | FortiGate SSL-VPN → SSH |
| **hope-v2-dev** ("staging") | The deployed HOPE cluster (GitLab CI → Argo CD → k3s), namespace `hope-v2-dev` | `10.10.1.10` (Proxmox VM 200) | Rancher / Argo / Cloudflare tunnel — see `.claude/rules/09-infrastructure-devops.md` |
| **TASK-1184 lab** | Simulated multi-node k3s lab on the Proxmox estate | `10.10.1.60–.6x` (VMIDs 610–630) | Proxmox LAN |

Owner write grants for the Proxmox estate (`09-infrastructure-devops.md` §"Dev and lab
experiments") do **not** extend to Arca-lab. Arca-lab is administered by ArcaAI's admin; treat any
change on it (packages, sshd, k8s objects, data) as needing the owner's word first.

## Servers

| SSH alias | IP | Server hostname | Role |
|---|---|---|---|
| `ai-ml-worker-1` | 192.168.112.2 | `ai-ml-worker-1` | AI/ML (GPU) worker |
| `master-node-1` | 192.168.112.6 | `master-node-1` | Kubernetes master |
| `worker-node-7` | 192.168.112.7 | `worker-node-1` | worker |
| `worker-node-8` | 192.168.112.8 | `worker-node-2` | worker |
| `worker-node-9` | 192.168.112.9 | `worker-node-3` | worker |
| `worker-node-10` | 192.168.112.10 | `worker-node-4` | worker |
| `worker-node-11` | 192.168.112.11 | `worker-node-5` | worker |

Worker aliases follow the IP's last octet; the servers' own hostnames (and `kubectl get nodes`)
number 1–5. So `kubectl`'s `worker-node-1` is `ssh worker-node-7`.

Each person gets a personal Linux user (sudo, `/bin/bash`) created by the ArcaAI admin.

## 1. VPN — `openfortivpn` (no FortiClient needed)

```bash
brew install openfortivpn
```

Homebrew reads the config from **`/opt/homebrew/etc/openfortivpn/openfortivpn/config`** (note the
nested folder — the outer `…/openfortivpn/config` is ignored). `chmod 600` it.

```
host = 103.64.129.250
port = 1194
username = <vpn user from the admin>
set-dns = 0
pppd-use-peerdns = 0
trusted-cert = 5aadc94ca8ea7fe5d15e87707d910180cce082bafa53d4dada9a3d9c3e7876ee
```

- Leave `password` out; openfortivpn prompts for it.
- `trusted-cert` pins the gateway's certificate. The gateway serves the FortiGate factory cert
  (`CN=FGT40FTK25009240`, issuer `fortinet-subca2001`). If the digest ever changes (device reset,
  firmware update, new cert), **stop and confirm with the admin** before re-pinning.
- Connect: `sudo openfortivpn` (keep the tab open; closing it drops the tunnel).
- Check: `ping -c 2 192.168.112.6` (~230 ms RTT is normal).

## 2. SSH

```bash
ssh-keygen -t ed25519 -C "<you>@arca-lab" -f ~/.ssh/arca_lab
ssh-add --apple-use-keychain ~/.ssh/arca_lab
```

`~/.ssh/config` (put it ABOVE any `Host *` block):

```
Host ai-ml-worker-1
    HostName 192.168.112.2
Host master-node-1
    HostName 192.168.112.6
Host worker-node-7
    HostName 192.168.112.7
Host worker-node-8
    HostName 192.168.112.8
Host worker-node-9
    HostName 192.168.112.9
Host worker-node-10
    HostName 192.168.112.10
Host worker-node-11
    HostName 192.168.112.11
Host ai-ml-worker-1 master-node-1 worker-node-*
    User <your linux user>
    IdentityFile ~/.ssh/arca_lab
    IdentitiesOnly yes
    StrictHostKeyChecking ask
```

First-time setup (each step asks for the account password):

```bash
for h in ai-ml-worker-1 master-node-1 worker-node-7 worker-node-8 worker-node-9 worker-node-10 worker-node-11; do ssh-copy-id -i ~/.ssh/arca_lab.pub $h; done
for h in ai-ml-worker-1 master-node-1 worker-node-7 worker-node-8 worker-node-9 worker-node-10 worker-node-11; do echo "== $h"; ssh -t $h passwd; done
```

Verify key-only login:

```bash
for h in ai-ml-worker-1 master-node-1 worker-node-7 worker-node-8 worker-node-9 worker-node-10 worker-node-11; do ssh -o BatchMode=yes $h hostname; done
```

## Security rules

- Credentials are issued by email: treat them as exposed — change the Linux password on every host
  at first login; store passwords in a password manager (still needed for `sudo`).
- Never `sshpass`, never a password in a config file, script, ticket, or this repo.
- Accept each host key once, ideally checked against the admin's fingerprint; each host must have a
  distinct key.
- Open asks to the admin (as of 2026-11-24): key-only SSH (`PasswordAuthentication no` for our
  users), a personal VPN account with MFA instead of the shared one, rotation of the emailed VPN
  password, and a proper TLS cert on the SSL-VPN.
- For cluster work prefer a scoped kubeconfig over an SSH tunnel
  (`ssh -L 6443:localhost:6443 master-node-1`) to running `kubectl` as root on the master.
