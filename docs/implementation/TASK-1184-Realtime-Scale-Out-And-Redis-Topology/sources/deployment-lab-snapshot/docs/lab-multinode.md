# Lab: simulated multi-node HOPE cluster on pve-node1 (TASK-1184 W0)

## Summary

- A separate k3s cluster on `pve-node1` with Profile M's shape: 3 servers with embedded etcd, 2 CPU agents (GPU agents come later), kube-vip VIP `10.10.1.60`, Longhorn 1.12.2 (v1 engine), Chaos Mesh and kube-prometheus-stack. Built 2026-11-20 (lane L-LAB).
- **It is not dev.** It is never registered in dev's Argo CD and is not in `.gitlab-ci.yml` `OVERLAYS`. Manifests: `deployment/k8s/overlays/lab-multinode/`.
- E-0 baseline results live in hope-v2 `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-0-lab-baseline.md`.
- E-0 (2026-11-20) found the servers' first datastore, `medisk`, to be **exFAT on a USB SSD** (§2): etcd WAL fsync p99 was 16–26 ms against etcd's 10 ms guidance.
- **The servers were moved to `local-lvm` (NVMe) the same day** (owner decision D-E0-1, §9). This did **not** bring fsync under 10 ms: about 24 ms idle and 28 ms under load. The NVMe is shared with dev, GitLab and the runners. **D-E0-3 (owner, 2026-11-20): keep the servers here and record etcd WAL fsync p99 for each experiment's run window beside its results. Flag any run above 10 ms** (results §5).
- VIP failover: 3.8–4.8 s on a graceful shutdown, but 19.8 s on a hard `qm stop` at kube-vip lease 15/10/2. **OD-W7-8 (closed 2026-11-21, (a)): lease 5/3/1, in-cluster client.** Control-plane VIP RTO 7–15 s on a hard power-off (etcd leader loss stalls the survivors' API), 4–5 s graceful; Kubernetes API only (hope-v2 `results/W7-OD-W7-8-kube-vip-lease.md`).
- **W7 (2026-11-21):** 7 nodes (3 servers + `lab-cpu-1..4`). KEDA 2.21.0, cert-manager v1.21.3, CNPG 1.30.2 + Barman Cloud plugin v0.16.0, a lab-only CA, a stand-in Transit seal Vault on `lab-load`, namespace `hope-v2` with generated Secrets. The HOPE app overlays are `hope-s` / `hope-m` (§10).
- A server reaches Ready 25–30 s after `qm start`.
- Start at §3 to rebuild, §7 to tear down, §8 for an experiment window.

## 1. Inventory

| VM | VMID | IP | vCPU / RAM | Disks | Role |
|---|---|---|---|---|---|
| `lab-srv-1` | 610 | 10.10.1.61 | 4 / 8 GB | 64 GB root on `local-lvm` | k3s server, etcd, `--cluster-init` |
| `lab-srv-2` | 611 | 10.10.1.62 | 4 / 8 GB | 64 GB root on `local-lvm` | k3s server, etcd |
| `lab-srv-3` | 612 | 10.10.1.63 | 4 / 8 GB | 64 GB root on `local-lvm` | k3s server, etcd |
| `lab-cpu-1` | 620 | 10.10.1.71 | 12 / 24 GB | 64 GB root + 150 GB data (`/data`) on `local-lvm` | agent: Longhorn, workloads |
| `lab-cpu-2` | 621 | 10.10.1.72 | 12 / 24 GB | 64 GB root + 150 GB data on `local-lvm` | agent: Longhorn, workloads |
| `lab-load` | 630 | 10.10.1.80 | 4 / 8 GB | 64 GB root on `medisk` | load generator and outside probe, not in the cluster |
| `lab-cpu-3` | 622 | 10.10.1.73 | 8 / 12 GB | 64 GB root + 40 GB data on `local-lvm` | agent (OD-W7-3, 2026-11-21): 4th worker for Profile M's required anti-affinity |
| `lab-cpu-4` | 623 | 10.10.1.74 | 8 / 12 GB | 64 GB root + 40 GB data on `local-lvm` | agent (OD-W7-3) |
| `lab-gpu-1` | 624 | 10.10.1.75 | 12 / 24 GB | 64 GB root on **`medisk`** (local-lvm was at 86 %) | GPU agent: `hostpci0 0000:4f:00,pcie=1` (from VM 200), taint `nvidia.com/gpu=present:NoSchedule`, label `lab.hope/role=gpu` (OD-W7-9a, 2026-11-21) |
| `lab-gpu-2` | 625 | 10.10.1.76 | 12 / 24 GB | 64 GB root on `medisk` | GPU agent: `hostpci0 0000:d5:00,pcie=1` (from VM 200), same taint/label |

- **Addresses:** VIP `10.10.1.60` (API server, port 6443); LoadBalancer pool `10.10.1.65–69` (Traefik holds `.65`). All were free on 2026-11-20: no ping reply and not in any VM config.
- **All VMs:** cloned from template 902 (Ubuntu 24.04.4, q35/OVMF), CPU `host`, `balloon: 0`, `onboot: 0` (a host reboot brings dev back first, not the lab), tags `lab;task-1184`, bridge `vmbr1`.
- **Root disks are 64 GB, not the planned 40/30 GB.** Template 902's disk is 64 GB and Proxmox cannot shrink a disk. The guest root LV is 30 GB.
- **k3s:** `v1.34.5+k3s1`, the same as dev. Servers carry `CriticalAddonsOnly=true:NoExecute`, so workloads run on the agents. `servicelb` is disabled. `--etcd-expose-metrics` serves `:2381` over plain HTTP. etcd snapshots run every 12 h and keep 5.
- **Add-ons:**

  | Add-on | Version | How it is installed |
  |---|---|---|
  | kube-vip | v1.3.1 | ARP, leader election, control plane + Services. v1.3.2 has a GitHub release but no image on ghcr.io as of 2026-11-20 |
  | kube-vip-cloud-provider | v0.0.13 | LoadBalancer IPAM |
  | Longhorn | 1.12.2 | Helm, v1 engine |
  | Chaos Mesh | 2.8.8 | Helm, containerd socket `/run/k3s/containerd/containerd.sock` |
  | kube-prometheus-stack | 93.4.1 | Helm, release `monitoring` |

- **Storage classes (OD-23):**
  - `longhorn-replicated`: Longhorn, 2 replicas, `best-effort` locality, WaitForFirstConsumer.
  - `local-strict`: k3s local-path on `/data/local-path`, node-pinned. For stores that replicate themselves.
  - `local-path` (the k3s default) and `longhorn-static` (Longhorn's own) also exist. Lab workloads do not use them.

## 2. Host facts that shape the lab (checked 2026-11-20)

- **`local-lvm`** is a thin pool on a Samsung 990 PRO NVMe: a consumer drive without power-loss protection, shared with dev (VM 200), GitLab (410/411) and MinIO (402).
  - Its flush latency follows their load: etcd-style fio p99 was 6.5 ms at 06:00 and 16–19 ms at 07:45 UTC, while the host did about 300 flushes/s at 77–85 % utilisation.
  - It was at 74.9 % before the lab and 75.9 % after the clones plus `fstrim`.
  - With the servers on it as well: 78.1 % after all moves and trims. Worst case is the 3 server disks plus 2 × (64 + 150) GB fully written. **Keep it below 90 %:** check `pvesm status` before each phase.
  - Longhorn's `storage-over-provisioning-percentage` is 100 and `storage-minimal-available-percentage` is 25, so Longhorn itself cannot overcommit the data disks.
- **`medisk`** is `/dev/sda2`, **exFAT on a USB SSD**, mounted at `/mnt/medish`. Since D-E0-1 only `lab-load` lives there.
  - With only one writer it is fast: fio p99 6.3 ms at 07:46, against 16–17 ms on `local-lvm` at the same moment.
  - Its problems are that it is shared (3 etcd members queued gave 24 ms), has no journal and cannot hold sparse files.
  - exFAT has no sparse files. Each 64 GB clone is fully written and `fstrim` cannot give space back. With 4 lab VMs it went from 61.8 % to 88.6 %.
  - The USB link and exFAT drive etcd's fsync latency: see the E-0 results.
  - exFAT has no journal. A host power loss can corrupt a raw image, so etcd snapshots (not VM snapshots) are the recovery path.
- **Template 902 trap:** its netplan sets a static `10.10.1.100`, which is VM 400 (Argo CD and Rancher). Every clone is created with `link_down=1` and only linked up after `guest/prep.sh` has re-addressed it. **Never start a clone of 902 with its link up.**
- **Template identity:** hostname `dell`, a shared machine-id, shared SSH host keys and a 4 GB `/swap.img`. `prep.sh` resets each one and turns swap off.
- On pve-node1, root's login shell is **zsh**, which does not word-split `$var`. Run loops as `bash -c`.

## 3. Build from scratch (≈ 30 min)

Access: root on pve-node1 through the `proxmox-mcp-plus` container tunnel
(`docker exec -i proxmox-mcp-plus ssh -i /run/secrets/proxmox_mcp_tunnel root@host.docker.internal …`)
or any other root shell on the host. Copy `bootstrap/pve/*.sh` to `/root/` and
`bootstrap/guest/prep.sh` to `/root/lab-prep.sh` first.

1. **Pre-check** (stop if `local-lvm` would pass 90 % or a VMID or IP is taken):
   `qm list; pvesm status; for i in $(seq 60 99); do ping -c1 -W1 10.10.1.$i >/dev/null && echo used $i; done`
2. **Clone and size:** `bash /root/clone.sh`. This creates 610–612, 620, 621 and 630 with their links down. Servers and agents go on `local-lvm`; `lab-load` goes on `medisk`.
3. **Prep and link up, one VM at a time or in parallel:**
   ```bash
   bash -c '/root/bootprep.sh 610 lab-srv-1 61 no'
   ```
   The other VMs: `611 lab-srv-2 62 no`, `612 lab-srv-3 63 no`, `620 lab-cpu-1 71 yes`, `621 lab-cpu-2 72 yes`, `630 lab-load 80 no`. `linkup.sh` refuses an address that already answers ping.
4. **First server:** `bash /root/k3s-server1.sh`. Run it from a copy of the overlay, because it reads `kube-vip/*.yaml`. Then check that `ping 10.10.1.60` answers.
5. **Join the rest through the VIP,** in the order given at the top of `k3sjoin.sh`: server 2, server 3, then the two agents. Do not stop a server while only 2 etcd members exist.
6. **Agents:** `apt-get install -y nfs-common cryptsetup` on 620/621 (the Longhorn environment check).
7. **Platform.** Run on lab-srv-1 with `KUBECONFIG=/etc/rancher/k3s/k3s.yaml` and the overlay copied to `/root/lab/lab-multinode`. The helm binary is v4.3.1.
   ```bash
   kubectl apply -k lab-multinode
   ```
   ```bash
   mkdir -p charts && cd charts && grep -v '^#' ../lab-multinode/helm/charts.lock | while read -r n v url sha; do f=$(basename "$url"); curl -fsSLO "$url"; echo "$sha  $f" | sha256sum -c -; done && cd ..
   ```
   ```bash
   helm upgrade -i longhorn charts/longhorn-1.12.2.tgz -n longhorn-system --create-namespace -f lab-multinode/helm/longhorn-values.yaml --wait
   ```
   ```bash
   helm upgrade -i chaos-mesh charts/chaos-mesh-2.8.8.tgz -n chaos-mesh --create-namespace -f lab-multinode/helm/chaos-mesh-values.yaml --wait
   ```
   ```bash
   kubectl create ns monitoring && kubectl -n monitoring create secret generic grafana-admin --from-literal=admin-user=admin --from-literal=admin-password="$(openssl rand -base64 24)"
   ```
   ```bash
   helm upgrade -i monitoring charts/kube-prometheus-stack-93.4.1.tgz -n monitoring -f lab-multinode/helm/kube-prometheus-stack-values.yaml --wait
   ```

## 4. Health check

```bash
kubectl get nodes -o wide
```
Expect 5 Ready, all `v1.34.5+k3s1`.
```bash
kubectl -n kube-system get lease plndr-cp-lock -o jsonpath='{.spec.holderIdentity}'
```
This prints the VIP holder.
```bash
curl -sk -o /dev/null -w '%{http_code}\n' https://10.10.1.60:6443/livez
```
Expect `401` from outside the cluster, which means the API is up and needs credentials.
```bash
kubectl -n longhorn-system get nodes.longhorn.io; kubectl -n longhorn-system get settings.longhorn.io node-down-pod-deletion-policy default-replica-count
```
```bash
k3s etcd-snapshot list
```
- Time sync: `timedatectl` on every VM should show `System clock synchronized: yes` (systemd-timesyncd).
- etcd fsync p99 (Prometheus): `histogram_quantile(0.99, sum by (instance, le) (rate(etcd_disk_wal_fsync_duration_seconds_bucket[5m])))`.
- Longhorn 1.12 gotcha: `defaultSettings.defaultReplicaCount` must name both engines (`{"v1":"2","v2":"2"}`). A v1-only map is silently ignored and the value stays 3.

## 5. Secrets

- The k3s join token is generated on lab-srv-1 (`/etc/rancher/k3s/lab-token`, 0600). `k3sjoin.sh` copies it guest-to-guest through the host, and it is never printed or committed.
- The Grafana admin password is random and lives only in the Secret `monitoring/grafana-admin`. Read it with `kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d`.
- The Longhorn UI and Chaos Mesh dashboard have no ingress. Reach them by `kubectl port-forward` only. The Chaos Mesh dashboard needs an RBAC token (`securityMode: true`).

## 6. etcd recovery

- **Never restore a VM snapshot of one server.** It rewinds that etcd member behind its peers. Use k3s snapshots instead: `k3s etcd-snapshot save --name <n>`. Snapshots live under `/var/lib/rancher/k3s/server/db/snapshots/`.
- Full restore:
  1. Stop k3s on all servers.
  2. On one server, run `k3s server --cluster-reset --cluster-reset-restore-path=<file>`.
  3. On the other two, delete `/var/lib/rancher/k3s/server/db` and start k3s so they rejoin.

## 7. Teardown

Teardown is VMID-scoped. Never touch anything outside 610–612, 620–625 and 630, apart from the two host items in step 3 and VM 200's GPUs in step 2.
1. Stop and destroy the lab VMs:
   ```bash
   bash -c 'for i in 630 625 624 623 622 621 620 612 611 610; do qm stop $i; qm destroy $i --purge 1 --destroy-unreferenced-disks 1; done'
   ```
2. **Return the GPUs to VM 200 (OD-W7-9a) before any dev restore.** Restore its saved config (hope-v2 `results/W7-raw/vm200.conf.before-task1184-gpu-2026-11-21.txt`, sha256 c828a8cf…): `qm set 200 --hostpci0 0000:4f:00,pcie=1 --hostpci1 0000:d5:00,pcie=1`, then `diff` the live config against the saved copy, `qm start 200`, and run `nvidia-smi` in the guest (2 cards).
3. **Remove the E-1 host items (OD-W7-16a):**
   ```bash
   pvesh delete /cluster/mapping/dir/lab-hf
   ```
   ```bash
   umount /mnt/lab-hf-ro && rmdir /mnt/lab-hf-ro
   ```
4. Check `pvesm status`. Nothing in dev's Argo CD, Rancher or VM 200's config refers to the lab, so nothing else needs cleaning.

## 8. Experiment windows (TASK-1184 §6.1, OD-21)

- **The CPU-only phase needs no window.** It runs beside dev: 100 GB of RAM, and VM 200 is untouched.
- **A GPU phase needs a window.** Announce it first: stopping VM 200 also stops the GitHub Actions runners on it.
  1. Pause dev's Argo auto-sync.
  2. Run `qm shutdown 200`.
  3. Back up `/etc/pve/qemu-server/200.conf`, then remove `hostpci0`/`hostpci1`.
  4. Create `lab-gpu-1/2` (622/623), giving one hostpci to each: `4f:00` and `d5:00`.
  5. Run the experiments.
  6. Reverse every step, start VM 200 and re-sync Argo.
  7. Run hope-v2 memory `post-reboot-health-check-recipe`.
- Fault tools:
  - `qm shutdown <id>`: graceful.
  - `qm stop <id>`: hard power-off.
  - Chaos Mesh `NetworkChaos` and `IOChaos` in the workload namespaces.
  - E-0 scripts in `overlays/lab-multinode/e0/`.

## 9. Moving a server between datastores (done 2026-11-20 for D-E0-1)

One server at a time, live, so etcd keeps 3 members. The scripts are in `bootstrap/pve/`:
```bash
bash -c '/root/movesrv.sh 610 && /root/cycletrim.sh 610 && /root/gx.sh 610 90 < /root/lab-vgtrim.sh'
```
Repeat for 611, then 612.
- **`movesrv.sh`**: refuses unless all 3 members report a leader. Runs `qm disk move … local-lvm --delete 1` for `virtio0` and `efidisk0`, which takes about 190 s per 64 GB from the USB disk.
- **`cycletrim.sh`**: a graceful power cycle, then `fstrim`.
  - The cycle is needed because after a live mirror QEMU ignores guest discards until it reopens the disk.
  - Before the cycle, `fstrim` reported 24.5 GiB trimmed, yet the thin LV stayed at 100 %.
- **`guest/vgtrim.sh`** (copied to `/root/lab-vgtrim.sh`): discards the ~30 GB of unallocated space in the guest volume group, which `fstrim` never touches.
- Result: each server LV holds about 9.5 % of 64 GB, and the pool peaked at +3.7 % during each move.

## 10. W7: the HOPE app on the lab (2026-11-21, OD-W7-1..10)

Order follows hope-v2 `results/W7-lab-plan.md` §3. Everything runs on lab-srv-1 with `KUBECONFIG=/etc/rancher/k3s/k3s.yaml` unless it says otherwise. The repo's `deployment/k8s` + `scripts/preflight-ac9.py` go to `/root/lab/repo` with `bootstrap/pve/push.sh` (a tarball, sha256 checked at both ends).

| # | Step | How | State 2026-11-21 |
|---|---|---|---|
| 0 | `lab-cpu-3/4` | `clone.sh` (now lists 622/623), `bootprep.sh 622 lab-cpu-3 73 yes` / `623 lab-cpu-4 74 yes`, `k3sjoin.sh 62x agent 7x lab.hope/role=cpu node.longhorn.io/create-default-disk=true`, then `apt-get install nfs-common cryptsetup` | done, 7 nodes Ready |
| — | ~~kube-vip on the local API server (OD-W7-8 (b))~~ **reverted 2026-11-21: owner chose (a)**, no gain measured | DaemonSet mounts `/etc/rancher/k3s/k3s.yaml` at `/etc/kubernetes/admin.conf`, plus `hostAliases: kubernetes → 127.0.0.1` (kube-vip rewrites the server to `kubernetes:6443`). Without the alias the VIP drops: it happened once, for about 1 min | done; previous manifest at `/root/kube-vip.yaml.before-odw78b` on lab-srv-1 |
| — | kube-vip 5/3/1 (OD-W7-8) | new `kube-vip/daemonset.yaml` written to `/var/lib/rancher/k3s/server/manifests/kube-vip.yaml` (old copy `/root/kube-vip.yaml.before-odw78`) | done; re-measure pending |
| 2 | KEDA 2.21.0 | `helm upgrade -i keda … -f components/keda/values.yaml --set watchNamespace=hope-v2` **without `--wait`**, then `kubectl apply -k overlays/lab-multinode/keda-env` (the chart has RBAC off; the operator crash-loops until `install/` is applied), then `rollout restart` | done |
| 2b | KEDA metrics reachability | `keda-env` also admits the servers' flannel addresses 10.42.{0,1,3}.0/32: on this cluster the API server reaches the metrics pod from them, and without it namespace deletion hangs on `external.metrics.k8s.io` discovery | done |
| 3 | cert-manager → CNPG → Barman plugin | `components/cnpg/README.md` steps 1–4 | done. The CNPG chart sha256 in `components/cnpg/charts.lock` was wrong and is corrected (see that file) |
| 4 | lab CA + seal Vault | `bootstrap/guest/lab-ca.sh init` on lab-srv-1; `bootstrap/guest/seal-vault.sh install|csr|cert|setup` on lab-load; the CSR is signed by `lab-ca.sh sign` (the seal key never leaves lab-load); `bootstrap/pve/relay.sh 630 /root/lab-secrets/seal-token 610 /root/lab-secrets/seal-token` | done; Transit round-trip OK |
| 5 | namespace + Secrets | `bootstrap/guest/lab-secrets.sh values`, `apply`, `apply-m`. **No registry credential** (OD-W7-2 amended 2026-11-21): `lab-secrets.sh registry` is not used | done |
| 5e | lab registry + mirror | `registry:2.8.3` by digest on lab-load `:5000` (HTTP, LAN only, no auth), filled by CI's manual `lab-image-sync` job (`crane copy`, digest kept). Every node has `bootstrap/guest/registries.yaml` (`registry.taphuynh.dev` → `http://10.10.1.80:5000`), rolled by `bootstrap/pve/mirror-roll.sh` | done. Storage: 100 GB disk on `medisk` (VM 630 `virtio1`) at `/srv/lab-registry` (`bootstrap/guest/registry-disk.sh`, revert steps inside); the container was started by the orchestrator session, 2026-11-21 |
| 5b | bootstrap super admin | `lab-secrets.sh values` appends `BOOTSTRAP_SUPER_ADMIN_*` (username `lab-admin`, generated password) to hope-secrets for the seed's `92-bootstrap-admin` | done |
| 5c | E-13 Valkey Cluster | `valkey-cluster/` (Component) via `hope-m-valkey-cluster`; smoke-tested 2026-11-21 in a throwaway namespace: 16384 slots, CROSSSLOT refused, pod restart on a new IP rejoined (namespace deleted after) | ready |
| 5d | load generator | lab-load: Node 22 + bundled `stt-concurrency` driver + synthetic WAVs in `/opt/loadgen` (`w7/loadgen-install.sh`, `w7/make-synthetic-audio.py`); `/etc/hosts` maps `api|admin|grafana|temporal.hope.invalid` to Traefik 10.10.1.65; driver `HOPE_API_URL=http://api.hope.invalid` | done |
| 6 | HOPE Profile S | render `overlays/lab-multinode/hope-s` and `kubectl apply --server-side --field-manager=lab-w7` | done 2026-11-21 (sha-2f9ab377) |
| 7 | Profile S bootstrap | `w7/hope-s-bootstrap.sh` (postgres → minio → pgbackrest + postgres restart → mlflow-migrate); `bootstrap/guest/lab-vault-seed.sh` (platform KV from the deployed api image's `PLATFORM_SECRET_SETTINGS`, plus `platform/storage/minio`); `out-of-band/hope-db-seed.yaml` with `SEED_MODE=safe` (creates SUPER_ADMIN `lab-admin`); `bootstrap/guest/lab-gateway-key.sh` (API_GATEWAY_KEY: SERVICE_ACCOUNT on SYSTEM, scope `internal:stt:worker`, into hope-secrets + KV). STT's `await-models-bucket` init needs a non-empty `hope-models`: a `_lab/README.txt` marker object is used instead of publishing weights (synthetic STT; revert = `mc rm`) | done |
| 7b | silo on medisk (OD-W7-12, owner 2026-11-21) | each worker has a medisk disk (VM `virtio2`: lab-cpu-2 60 GB, others 40 GB) at `/data-medisk`; `storage/local-medisk.yaml` = StorageClass `local-medisk` (no-provisioner) + static local PVs (`medisk-silo-s` reserved for `data-hope-silo-0`; one `medisk-silo-ha-<node>` per worker for Profile M, which `hope-m` selects). The S silo was stopped, rsync'd (44.5 MB, 8597 entries, identical) and its PVC re-bound to `medisk-silo-s`; 15 buckets / 3997 objects before and after. Rollback: the old local-path PV `pvc-69d3c03b…` is kept (Retain). medisk 67.5 % after the disks | done |
| 7c | models into `hope-models` | `w7/models-publish-lab.py` renders `out-of-band/hope-models-publish.yaml` with its stage on `/data-medisk/models-stage` (lab-cpu-1, uid 10001) instead of an emptyDir on local-lvm. The 3 private rows need `HF_TOKEN`; the lab has none, so they are skipped | running |
| 9 | GPU window (OD-W7-9a; approved by the user in the L-LAB session, "until the end") | (1) `cp /etc/pve/qemu-server/200.conf /root/vm200.conf.before-task1184-gpu-2026-11-21` (copy in hope-v2 `results/W7-raw/`); `qm shutdown 200 --timeout 600` (03:23:20 UTC, 2 min); `qm set 200 --delete hostpci0,hostpci1`. (2) `clone.sh` creates 624/625 on `medisk`; `qm set 624 --hostpci0 0000:4f:00,pcie=1`, `qm set 625 --hostpci0 0000:d5:00,pcie=1`; `bootprep.sh 624 lab-gpu-1 75 no` / `625 lab-gpu-2 76 no`; `lvextend -r` the root to 60 GB. (3) In each guest: `bootstrap/guest/gpu-node.sh driver` → reboot → `gpu-node.sh toolkit` (Secure Boot is ON in 902 clones: Canonical-signed 595.91.07 modules + current kernel 6.8.0-151; `nouveau` blacklisted). Verify `nvidia-smi` → `NVIDIA RTX 2000 Ada Generation, 16380 MiB, 595.91.07`. (4) `k3sjoin.sh 624 agent 75 lab.hope/role=gpu` (adds the taint); k3s adds the nvidia runtime and ships RuntimeClass `nvidia`. (5) `kubectl apply -k components/gpu-sharing` **after** the namespace exists, then `helm upgrade -i gpu-operator gpu-operator-v26.7.2.tgz -n gpu-operator --create-namespace -f helm/gpu-operator-values.yaml` (driver/toolkit/CDI off). Verify allocatable `nvidia.com/gpu` = 1 on each GPU node and `nvidia-cuda-validator` Completed. **Return at the end:** delete 624/625's hostpci, `qm set 200 --hostpci0 0000:4f:00,pcie=1 --hostpci1 0000:d5:00,pcie=1` (or restore the saved conf), `qm start 200`, `nvidia-smi` shows both cards | done 2026-11-21 |
| 8 | preflight + smoke | `scripts/preflight-ac9.py --profile s --namespace hope-v2 --allow-no-gpu --fsync-warn-only --prom-url http://<monitoring prometheus clusterIP>:9090` → OK. Smoke from lab-load: `bootstrap/guest/lab-loadgen-key.sh` (SDK key, ArcaAI tenant, stt:transcription:*) relayed to `/root/lab-secrets/loadgen.env` on lab-load; `node stt-concurrency.mjs --audio-dir audio --n 1 --duration-s 30` with `HOPE_API_URL=http://api.hope.invalid HOPE_STT_AGENT_SLUG=realtime-transcription-en` | done: 1 started, 0 lost |
| — | worker disks | the 30 GB worker roots filled with images (DiskPressure evicted pods; local-lvm hit 85.9 %). Fix: `lvextend -r -l +100%FREE` on 620–623 (roots now 60 GB), `fstrim -av` (local-lvm back to 83.9 %), and kubelet image GC 60/50 % (`bootstrap/pve/kubelet-gc-roll.sh`, also in `k3sjoin.sh`). **Check `pvesm status` before every experiment; stop at 88 %** | done |

**SYSTEM settings an overlay cannot express** (global-kv rows): `bootstrap/guest/lab-settings.sh s|m` writes `sttStreaming.audioDurabilityLevel` = `none` (S, until E-3) or `replica` (M, only after the Valkey replicas are connected) through `PUT /api/v1/admin/settings/registry/:key` as `lab-admin`.

**Control metric:** `w7/etcd-control.sh` (prepend `Q_END=<epoch> Q_WIN=<len>`), run on a server through `gx.sh`, for every experiment window.

**Seal Vault after a lab-load reboot:** `bash /root/seal-vault.sh unseal` on lab-load. The Profile M Vault cannot unseal until that has run.

**Secrets:** generated values live only in `/root/lab-secrets/` (0700) on lab-srv-1. The seal init bundle and unseal key live only in the same path on lab-load. The scripts print key names, never values.


### 10.1 Experiment procedures (W7)

Every run: check `uptime` and `pvesm status` on pve-node1 first (stop at `local-lvm` 88 %), and record the etcd control metric for the window. Results and raw data go to hope-v2 `results/E-<n>-*.md` and `results/E-<n>-raw/`.

| Exp | Preconditions | Run (on pve-node1) | Verify | Restore afterwards |
|---|---|---|---|---|
| E-3 durability | `hope-api` HPA pinned 1/1; SYSTEM `stt.streaming.maxConcurrent=300` + hope-stt restart (read at boot) | `w7/e3/e3-run.sh <A|B|C> <everysec|always> <none|local>` | `w7/hope-prom.py` over the load window; Redis commandstats before/after | `appendfsync everysec`; durability level as decided (S: `local`) |
| E-4 Redis kill | as E-3, plus: (1) STT trimming OFF: `kubectl -n hope-v2 set env deploy/hope-stt -c stt STREAMING_AUDIO_TRIM_INTERVAL_S__MOVED_TO_CONTROL_PLANE=0` (the SYSTEM key alone is ignored at boot, hope-v2 caveat #42); (2) optional: SYSTEM `rateLimit.maxRequests` raised (`lab-settings.sh set rateLimit.maxRequests 3000`) so refresh-ticket 429s (caveat #45) do not end sessions; (3) restart `hope-api` right before each run (caveat #44: its cache client may already be dead) and preflight 2 sessions | `HOLD=240 PROBE_ARGS="--client <naive|gated> --max-resume 600" w7/e4/e4-run.sh <run> <kill9|force|graceful> 50 200 5 30 30`; probe bundle: `w7/e4-probe/build.sh <hope-v2 checkout> e4-probe.mjs` → lab-load `/opt/loadgen/e4-probe.mjs`; verifier `w7/e4-probe/verify.py` → lab-srv-1 `/root/e4-verify.py` | `verify.json` / `verify.err` TOTAL: `acked_missing` must be 0 (AC-3). Between runs UNLINK the closed sessions' audio streams (TTL > 0) or Redis reaches `maxmemory` (about 290 MB per run with trimming off) | `kubectl -n hope-v2 set env deploy/hope-stt -c stt STREAMING_AUDIO_TRIM_INTERVAL_S__MOVED_TO_CONTROL_PLANE-`; `lab-settings.sh set rateLimit.maxRequests 150`; HPA `hope-api` back to 1–3; restart `hope-api` |

**E-4 traps** (hope-v2 caveats #42–#46):
- **`kill9`** must come from the node (`pkill -9 -x valkey-server`); PID 1 ignores SIGKILL from inside the container.
- **In-place restarts back off** (CrashLoopBackOff), so outages grow with each kill. A pod delete resets the back-off.
- **Any Redis restart can end the gateway's cache client for good**, seen after a 3.4 s outage. Every new session then closes 4401 until `hope-api` is restarted.
- **Raising SYSTEM `rateLimit.maxRequests` does not lift the refresh-ticket 429s:** the tenant's plan entitlement caps the tier (`limit 150`).
- **Apt timers are disabled on every lab VM** (`systemctl disable --now apt-daily.timer apt-daily-upgrade.timer`, 2026-11-21). `unattended-upgrade` restarted `qemu-guest-agent` mid-run and killed a probe started through it. Long-running guest processes go in their own `systemd-run` unit. lab-load has a pending `reboot-required`; after a reboot, run `seal-vault.sh unseal`.

**Until W8 (OD-W7-22): run exactly ONE `hope-stt` replica per pool** (`hope-stt` HPA min = max = 1). With more than one replica, sessions land unevenly. A saturated pod's worker heartbeat lapses, and its peers take over its sessions while it keeps consuming them, with no lease or fencing. Measured 2026-11-21 at 100 streams: 59/100 sessions late with ×3, against 0/100 with ×1 (hope-v2 caveat #61, `E-2-raw/r61/`). This applies to every estate, not only the lab.

### 10.2 E-1: the vLLM ASR pool on the GPU nodes (OD-W7-16a, owner 2026-11-21)
Exact steps as run on 2026-11-21 (07:40–07:55 UTC). Undo is in §7 step 3.
1. **Read-only host share of the HF cache, that subtree only** (pve-node1). The PVE `virtiofs` option has no read-only flag, so read-only is enforced by a read-only bind; it is not persistent across a host reboot (re-run after one):
   ```bash
   mkdir -p /mnt/lab-hf-ro && mount --bind /mnt/medish/huggingface /mnt/lab-hf-ro && mount -o remount,bind,ro /mnt/lab-hf-ro
   ```
   ```bash
   pvesh create /cluster/mapping/dir --id lab-hf --map node=pve-node1,path=/mnt/lab-hf-ro --description 'TASK-1184 E-1: read-only HF cache for lab-gpu-1/2 (OD-W7-16a); remove at lab teardown'
   ```
2. **Attach it to 624 and 625 only**, then reboot them (the device applies on a cold start). Cordon the nodes first, uncordon after:
   ```bash
   qm set 624 --virtiofs0 lab-hf && qm set 625 --virtiofs0 lab-hf && qm reboot 624 && qm reboot 625
   ```
3. **In each GPU guest**, mount it read-only at the same path:
   `echo 'lab-hf /mnt/medish/huggingface virtiofs ro,nofail 0 0' >> /etc/fstab; mkdir -p /mnt/medish/huggingface; mount /mnt/medish/huggingface`.
   Verify: `touch` fails (read-only), and `…/models--openai--whisper-large-v3-turbo/snapshots/41f01f3fe87f28c78e2fbf8b568835947dd65ed9/model.safetensors` is 1 617 824 864 bytes (sha256 542566a4…eb9d1).
4. **Model row and pin:** `w7/e1/e1-model.sh create` on lab-srv-1.
   - It creates the SYSTEM row `lab-whisper-large-v3-turbo-vllm`, sourced from the public `openai/whisper-large-v3-turbo` @ 41f01f3f…, with `bucketPrefix <sha>/`.
   - It sets the serving facts (vramGiB 5, maxNumSeqs 64) and the checksum.
   - It pins the row on pool `asr` through `POST /admin/model-residency/vllm/load`.
5. **Instances:** `kubectl kustomize overlays/lab-multinode/vllm-lab | kubectl apply --server-side --field-manager=lab-w7 -f -`. This creates `hope-vllm-asr-gpu0` on lab-gpu-1 and `-gpu1` on lab-gpu-2, each on CUDA index 0.
   - No s3fs: the models-bucket volume is the snapshots directory, read-only.
   - `HF_HOME=/mnt/medish/huggingface`, `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, no token.
   - `hope-lmstudio` is scaled to 0 for E-1 (07:48:10 UTC).
6. **Verify:** both pods 1/1 and `vllm.model_source.local_path_hit` in each log, with 0 Hub references. Each card shows 4 986 MiB used, KV cache 28 387 tokens, about 63 concurrent requests, and a load time of about 85 s.
7. **Fixes met:**
   - The platform ConfigMap name carries a content hash (`hope-platform-config-2bffg4tfb2`), and the overlay names it.
   - A nested mount under the read-only models-bucket volume cannot be created, hence step 5's layout.
   - A pause-image DNS lookup failed once right after the reboot; it was transient.

### 10.3 Resource capture for every experiment (OD-W7-17, owner 2026-11-21)
Every run records CPU, memory, GPU and disk activity over its exact UTC window, and its report carries the resource table.
- **One call on pve-node1:**
  ```bash
  /root/resources-export.sh <out-dir> <start-epoch> <end-epoch> [step-s=15]
  ```
  `e2-run.sh`, `e3-run.sh` and `e4-run.sh` call it at the end of every run, into `<run>/resources/`. Copy that folder to hope-v2 `results/E-<n>-raw/resources/<run>/`.
- **In-guest:** the cluster Prometheus (`monitoring/monitoring-kube-prometheus-prometheus`, 15 s, 7 d retention), through `w7/res-prom.py` on lab-srv-1 (`/root/res-prom.py`). It covers:
  - node CPU %, load1, memory used/available, PSI cpu/mem/io (node-exporter);
  - disk read/write B/s, IOPS and util % per device;
  - per-pod CPU cores and working set in `hope-v2` and `gpu-operator` (cAdvisor);
  - GPU util %, FB MiB, power W and temperature °C per card (DCGM, labelled by node).
- **Hypervisor:** Proxmox `rrddata` for VMs 610–612, 620–625 and 630, the contention VMs 400 (GitLab), 411 (CI runner) and 200 (dev), and the host (CPU, iowait, load, memory, PSI). Resolution follows retention: `hour` = 60 s for the last hour, `day` = 60 s for the last 24 h, `week` = 30 min for the last 7 d. Export within a day to keep minute resolution.
- **Output:**
  - `table.md`, the compact table for the report: nodes, key pods, GPUs, VMs, host and the top consumers;
  - `summary.md` (every series, avg/p95/max) and `summary.json`;
  - raw `prom.json` / `rrd.json` and one CSV per metric or VM.

  A series with no data in the window is **NOT CAPTURED**, never estimated.
- **Back-fill:** `w7/resources-backfill.sh <windows-file> <out-root>`, where each line of the windows file is `<experiment> <run> <start> <end>`.
- **Report rows:** `w7/resources-report.py <E-n-raw/resources> <link-prefix>` prints one markdown row per run (busiest node, top pod, Redis-node disk, GPU, host, CI VM, NOT CAPTURED) for the E-n report.
- **Read-only:** it changes nothing anywhere.

### 10.4 Failover runs and the post-W8 queue (2026-11-21)
- **Failover script:** `w7/e1/e1-failover.sh <run> <n> [dur] [kill-at]` with either `MODE=pod TARGET=gpu0` (`kubectl delete pod`) or `MODE=vm VMID=624 DOWN_S=60` (`qm stop`, then `qm start`). The endpoint watcher runs on lab-srv-2.
  - **Recovery** is measured as two ready endpoints again after a not-ready sample. A hard node loss keeps the dead endpoint `ready:true` for about 48 s.
  - After a `qm stop` of a GPU VM, check `mount | grep virtiofs` and `nvidia-smi` in the guest before the next run.
- **Disk on the GPU nodes (caveat #68):**
  - The 60 GB roots hold vLLM alone at ~72 %.
  - Do not start LM Studio on a node that runs vLLM until the owner picks a fix from `results/OD-W7-23-lmstudio-x2.md` §4. LM Studio's cold start evicted vLLM.
  - After any `DiskPressure`, run `crictl rmi --prune` in the guest.
- **SILO (caveat #65):**
  - The lab data disk is 59 GB. Check `df -h /data` in `hope-silo-0` before long runs.
  - Load-test recordings may be removed with `mc rm --recursive --force` on `hope-recordings-arcaai`, run inside the pod with its own credentials (owner-approved 2026-11-21).
  - MinIO purges `.minio.sys` trash within minutes.
- **Post-W8 queue** (runs once the W2e+W2f+W8 lab image is built; the orchestrator sends the digests and a quiet-host moment):
  1. W8 acceptance.
  2. Final E-4.
  3. E-1b (STT ×2, real engine, N = 64/100/130).
  4. E-2 >150.
  5. E-18.
  6. **E-7 GPU node loss repeated** (`MODE=vm VMID=624`, 48 streams). Acceptance: **0 dropped utterances** (OD-W7-25: 2 s connect timeout plus one connect retry, from W8 lane D2).
