# bootstrap/pve — lab build and operator helpers that run on pve-node1

## Summary
- Scripts run as root on the Proxmox host `pve-node1`: they clone template 902 into the lab VMs, prep and link them up, install k3s, join nodes, and give the operator the guest-agent access path (`gx.sh`, `push.sh`, `relay.sh`) used by every lab experiment.
- Build order and the procedure are in `docs/lab-multinode.md` §3 (build from scratch) and §9, §10 (moving a server between datastores, W7 additions); this README is the per-file index.
- Copy `bootstrap/pve/*.sh` to `/root/` on pve-node1 first; `guest/prep.sh` goes to `/root/lab-prep.sh`.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `gx.sh` | Runs a bash script read from stdin inside a guest through the QEMU guest agent (script travels base64-encoded; prints stdout, stderr, `[exit N]`) | `echo "<script>" \| /root/gx.sh <vmid> [timeout=120]` | pve-node1 |
| `push.sh` | Copies stdin (any size) to a file in a guest in 90 KB base64 chunks; prints the sha256 at both ends. Never run two at once | `/root/push.sh <vmid> <dest-path> < file` | pve-node1 |
| `relay.sh` | Copies a secret file guest to guest through the host (0600 at the destination); prints only the byte count | `relay.sh <src-vmid> <src-path> <dst-vmid> <dst-path>` | pve-node1 |
| `clone.sh` | Step 1: full-clones template 902 into 610-612 (servers), 620-623 (CPU workers), 624-625 (GPU, on `medisk`) and 630 (lab-load, `medisk`); sizes cores/memory/data disk; sets net0 with `link_down=1`. Skips existing VMIDs | none; the VM list is a heredoc in the script (vmid name storage cores memMiB datadisk). Needs `pvesm status` < 90 % beforehand | pve-node1 |
| `bootprep.sh` | Step 2: starts a clone with its link down, waits for the agent, runs `guest/prep.sh` (as `/root/lab-prep.sh`) with `HN IP DATA` prepended, then `linkup.sh`. Refuses if the link is not down | `bootprep.sh <vmid> <hostname> <octet> <data yes\|no>`; calls `gx.sh`, `linkup.sh` | pve-node1 |
| `linkup.sh` | Removes `link_down` from net0 (bridge `vmbr1`) and applies the guest netplan; refuses if the IP already answers ping | `linkup.sh <vmid> <ip>` | pve-node1 |
| `k3s-server1.sh` | Step 3: installs the first k3s server (`--cluster-init`, v1.34.5+k3s1, embedded etcd) on VM 610 with kube-vip manifests in the k3s auto-deploy folder; the join token is generated on the server (`/etc/rancher/k3s/lab-token`, 0600) | none; reads `../../kube-vip/{rbac,daemonset}.yaml` (run from a copy of the overlay) | pve-node1 (script runs in VM 610 via `gx.sh`) |
| `k3sjoin.sh` | Step 4: joins a server or agent through the VIP 10.10.1.60 with the token read from VM 610; agents get the kubelet image GC 60/50 %, GPU agents the taint `nvidia.com/gpu=present:NoSchedule`, and the registry mirror file | `k3sjoin.sh <vmid> <server\|agent> <octet> [label...]`, e.g. `k3sjoin.sh 611 server 62 lab.hope/role=server` | pve-node1 |
| `mirror-roll.sh` | Installs `guest/registries.yaml` (stdin) as `/etc/rancher/k3s/registries.yaml` on all 7 nodes and restarts k3s one node at a time (agents first, servers last), waiting for Ready | `bootstrap/pve/mirror-roll.sh < ../guest/registries.yaml` | pve-node1 |
| `kubelet-gc-roll.sh` | Adds `kubelet-arg` image GC 60/50 % to `/etc/rancher/k3s/config.yaml` on 620-623 (if absent) and restarts `k3s-agent` one at a time | none | pve-node1 |
| `movesrv.sh` | Moves a server's disks (`virtio0`, `efidisk0`) from `medisk` to `local-lvm` while it runs, one server at a time; refuses unless all 3 etcd members report a leader; trims the guest | `movesrv.sh <610\|611\|612>` | pve-node1 |
| `cycletrim.sh` | Graceful power cycle of a server so QEMU reopens the disk with `discard=on`, waits for Ready, then `fstrim -av` | `cycletrim.sh <610\|611\|612>` | pve-node1 |

## How to run
In build order (`docs/lab-multinode.md` §3 steps 1-6, then §10, §9):
1. Pre-check: `qm list; pvesm status; for i in $(seq 60 99); do ping -c1 -W1 10.10.1.$i >/dev/null && echo used $i; done`. Stop if `local-lvm` would pass 90 %.
2. `bash /root/clone.sh`, then `bash -c '/root/bootprep.sh 610 lab-srv-1 61 no'` and the other VMs (`611 lab-srv-2 62 no`, `612 lab-srv-3 63 no`, `620 lab-cpu-1 71 yes`, `621 lab-cpu-2 72 yes`, `630 lab-load 80 no`; W7 adds `622 lab-cpu-3 73 yes`, `623 lab-cpu-4 74 yes`, `624 lab-gpu-1 75 no`, `625 lab-gpu-2 76 no`).
3. `bash /root/k3s-server1.sh`; check `ping 10.10.1.60`.
4. Join through the VIP in this order: `k3sjoin.sh 611 server 62 ...`, `612 server 63 ...`, then agents (`620`, `621`, later `622`, `623`, and `624`/`625` with `lab.hope/role=gpu`). Do not stop a server while only 2 etcd members exist.
5. Registry mirror and GC on nodes joined before those existed: `mirror-roll.sh`, `kubelet-gc-roll.sh`.
6. Datastore move (done 2026-11-20 for D-E0-1): `bash -c '/root/movesrv.sh 610 && /root/cycletrim.sh 610 && /root/gx.sh 610 90 < /root/lab-vgtrim.sh'`, repeat for 611 and 612.
7. Operator access during experiments: `gx.sh`, `push.sh`, `relay.sh`.
Approvals: VM clones beyond 610-630 and GPU hostpci changes on VM 200 needed the user's word in the lab session (OD-W7-9a, "until the end"); everything else in this folder operates only on VMs 610-630.

## Used by
- Build: `docs/lab-multinode.md` §3, §9, §10. Every experiment in `w7/*/` calls `gx.sh` and `push.sh`; `relay.sh` moves secret files between guests (`guest/lab-loadgen-key.sh`, `guest/seal-vault.sh`, `guest/lab-e11-clinician.sh`).
