# TASK-1184 W7: OD-W7-8, kube-vip lease 5/3/1 and the hard-stop VIP failover (lab, 2026-11-21)

## Summary
- **CLOSED, 2026-11-21.** Owner decision **(a)**: the lab keeps the kube-vip lease at **5/3/1** on the in-cluster client. Option (b), the local API server, was reverted the same day (deployment `task-1184-lab`, kube-vip DaemonSet). No etcd election tuning.
- **Recorded control-plane VIP RTO:** **7–15 s on a hard power-off**, 4–5 s on a graceful shutdown. It covers the Kubernetes API only, not HOPE traffic, which resumes on the gateway (E-5/E-7). The 15/10/2 starting point gave 19.8 s.
- **Cause of the upper end:** losing the etcd leader stalls the survivors' API servers until etcd re-elects (§8.1). The lease is not the bottleneck.
- **Evidence:** §6 (in-cluster, 13.0 / 8.7 / 8.7 s) and §8.1 (local API, 14.8 / 13.0 / 6.9 s). Both runs are valid under OD-W7-6 (fsync p99 13–14 ms). The runs in §2 and §8 are invalid (CI load).

## 1. Method
- **Orchestrator:** `overlays/lab-multinode/w7/e0/e0-failover.sh <run> stop`, unchanged from E-0. It runs on `pve-node1`.
- **Target:** the current VIP holder each time (lab-srv-2, then lab-srv-3, then lab-srv-1).
- **VIP probe:** from `lab-load`, `/livez` every 100 ms with a 500 ms timeout.
- **Node watcher:** on a surviving server, every 1 s.
- **Analysis:** `e0-analyse.py`. Raw files are in `W7-raw/` (`w7h{1,2,3}-events.log`, `odw78-analysis.txt`).
- **Setting check:** the kube-vip env shows `vip_leaseduration=5`, `vip_renewdeadline=3`, `vip_retryperiod=1` on all 3 pods, and the lease `plndr-cp-lock` has `leaseDurationSeconds: 5`.
- **Cluster:** 3 servers + 4 agents. `lab-cpu-3/4` joined just before these runs (OD-W7-3).

## 2. Numbers

| Run | Target | VIP worst outage | Failed probes | Lease to new holder | NotReady → Ready (wall) |
|---|---|---|---|---|---|
| E-0 h1 (15/10/2, reference) | lab-srv-2 | 19.8 s | — | — | — |
| w7h1 (5/3/1) | lab-srv-2 | **10.6 s** | 17 | lab-srv-3 at +7.9 s | 68.6 s |
| w7h2 | lab-srv-3 | **8.7 s** | 14 | lab-srv-1 at +8.1 s | 74.3 s |
| w7h3 | lab-srv-1 | **8.7 s** | 14 | lab-srv-2 at +7.6 s | n/a (see note) |

**Note on w7h3:** the watcher on lab-srv-2 reported `ERR` 1 s after the stop (its local API server briefly could not reach etcd), and the orchestrator counts a non-`True` status as NotReady. Its NotReady/Ready timings are therefore not valid. Its VIP numbers are, because they come from the outside probe.

## 3. Control metric (D-E0-3, OD-W7-6)
Window: 23:39:41–23:50:58 UTC, 12 min (`odw78-etcd-fsync-window.txt`).

| Member | WAL fsync p99 | p50 | backend commit p99 | leader changes seen |
|---|---|---|---|---|
| .61 | 400 ms | 7.0 ms | 620 ms | 0 |
| .62 | 355 ms | 8.4 ms | 532 ms | 2 |
| .63 | 307 ms | 8.3 ms | 583 ms | 1 |

- **Flagged (> 10 ms) and to be re-run (> 50 ms, OD-W7-6).** The leader changes were caused by the stops themselves (w7h3 stopped the member that held leadership). The fsync p99 alone already triggers the re-run.
- **Host at the time:**
  - VM 411 `gitlab-runner` at about 490 % CPU (pipeline 1741 builds) and VM 200 (dev) at about 450 %;
  - NVMe at 26 k writes/s, 172 MB/s, 189 flushes/s, 54 % utilisation;
  - load average 14–41.
- **Earlier baseline (D-E0-3):** 23–25 ms idle, 28 ms under synthetic load. Five minutes after the runs it was 62–85 ms, so the host, not the power cycles, carries most of the spike.

## 4. Reading
- With a 5 s lease, the new holder is elected about 8 s after power-off. That is the lease plus the time the surviving members need to write the lease update through etcd, which itself just lost a member and, in w7h3, its leader.
- With fsync p99 in the hundreds of ms, every lease write is slow. The clean re-run will show how much of the 8 s is lease and how much is disk.
- **If the clean re-run still exceeds 5 s,** a shorter lease (for example 3/2/1) is the only kube-vip lever left. On this host's etcd it risks VIP flapping under load. That would be an owner decision, raised with the re-run's numbers.

## 5. Not done
- The clean re-run (blocked on pipeline 1741 finishing).
- The graceful-shutdown runs at 5/3/1. E-0 had graceful at 3.8–4.8 s; that path does not depend on lease expiry.

## 6. Clean re-run (2026-11-21 00:26–00:38 UTC)
- **Host at start:** load average about 5 and the NVMe at 13 % utilisation. GitLab pipeline 1741 had finished, and dev's GitHub runners were stopped by the owner for an unrelated disk issue on VM 200.
- **Method:** the same orchestrator and analyser as §1, runs `w7r1..3`. Raw files: `W7-raw/w7r{1,2,3}-events.log`, `odw78-rerun-analysis.txt`, `odw78-rerun-etcd-fsync-window.txt`.

| Run | Target | VIP worst outage | Failed probes | Lease to new holder |
|---|---|---|---|---|
| w7r1 | lab-srv-1 | **13.0 s** | 21 | lab-srv-2 at +12.7 s |
| w7r2 | lab-srv-2 | **8.7 s** | 14 | lab-srv-3 at +10.0 s |
| w7r3 | lab-srv-3 | **8.7 s** | 14 | lab-srv-1 at +7.4 s |

**NotReady → Ready.** It is not valid in w7r1 or w7r2, for the same reason as w7h3: the watcher's local API briefly returned `ERR`. w7r3 gives 59.0 s wall, with 27.7 s from power-on to Ready.

**Control metric** (12 min window):

| Member | WAL fsync p99 | p50 | backend commit p99 | leader changes |
|---|---|---|---|---|
| .61 | 13.9 ms | 2.7 ms | 14.4 ms | 2 |
| .62 | 13.3 ms | 3.0 ms | 11.6 ms | 2 |
| .63 | 13.8 ms | 3.3 ms | 11.3 ms | 3 |

The run is flagged (> 10 ms) but valid under OD-W7-6 (< 50 ms). Each stop removed a voting member, and in two runs it removed the etcd leader, so the run caused the leader changes. This is the lowest fsync p99 yet recorded on this host. The baseline was 23–25 ms with dev's CI running.

## 7. Owner decision needed (recommendation first)

| Option | What | Cost / risk |
|---|---|---|
| **(b) kube-vip on the local API server** (recommended to try) | Each kube-vip pod uses its own server's API at `127.0.0.1:6443` (k3s kubeconfig) instead of the in-cluster Service, so a dead server cannot stall the survivors' lease calls. Lab manifest change only; then re-run 3 hard stops | A host-path kubeconfig mount in the DaemonSet. Undo = re-apply today's manifest |
| (a) Accept about 9 s | Record the Profile M control-plane VIP RTO as about 9 s on a hard power-off and 4–5 s graceful. Running sessions are not affected: the VIP serves the Kubernetes API, not HOPE traffic | The 5 s target stays unmet |
| (c) Lease 3/2/1 | A shorter lease | With etcd fsync p99 at 14–400 ms on this host, renewals can miss and the VIP can flap under load |

## 8. Option (b): kube-vip on the local API server (owner decision 2026-11-21)
- **Change:**
  - The kube-vip DaemonSet mounts the server's `/etc/rancher/k3s/k3s.yaml` at `/etc/kubernetes/admin.conf`, so kube-vip uses that file instead of the in-cluster token.
  - It gets `hostAliases: kubernetes → 127.0.0.1`, because kube-vip rewrites the server to `kubernetes:6443`.
  - The first roll had no alias: `lookup kubernetes on 8.8.8.8: no such host`, and the VIP was down for about 1 min, lab only.
  - Deployment commit (`task-1184-lab`) after `c5bd867`.
- **First 3 hard stops (`w7b1..3`, 00:48–01:01 UTC):** VIP worst outage **12.4 / 7.5 / 14.3 s**; lease to the new holder at +10.3 / +6.9 / +13.3 s.
  - **These runs are INVALID under OD-W7-6:** etcd WAL fsync p99 was **111–118 ms**, and VM 411 was at about 900 % CPU (a new `cicd` build). Raw files: `W7-raw/w7b{1,2,3}-events.log`, `odw78b-analysis.txt`, `odw78b-etcd-fsync-window.txt`.
- **Next:** re-run on a quiet host before any verdict on (b).

### 8.1 Option (b) clean re-run (2026-11-21 01:26–01:35 UTC, valid)
Host quiet after pipeline 1742: load about 5. Raw files: `W7-raw/w7c{1,2,3}-events.log`, `odw78c-analysis.txt`, `odw78c-etcd-fsync-window.txt`.

| Run | Target | VIP worst outage | Lease to new holder | Surviving server's own API returned ERR? |
|---|---|---|---|---|
| w7c1 | lab-srv-3 | **14.8 s** | +15.1 s | yes (+1.2 s) |
| w7c2 | lab-srv-1 | **13.0 s** | +12.7 s | yes (+0.9 s) |
| w7c3 | lab-srv-3 | **6.9 s** | +6.3 s | no |

**Control metric.** WAL fsync p99 was 13.1 / 13.4 / 14.4 ms, so the run is flagged (> 10 ms) but valid under OD-W7-6. There were 2–3 leader changes, all caused by the run.

**Comparison.** The in-cluster `kubernetes` Service at 5/3/1 gave 13.0 / 8.7 / 8.7 s (§6). The local API server gives 14.8 / 13.0 / 6.9 s. Option (b) is **no better**.

**Reading.**
- The long runs are the ones where the surviving server's OWN API server was briefly unavailable, shown by the watcher's `ERR` 1 s after the stop. That points to the stopped node holding etcd leadership: the survivors' API servers stall until etcd elects a new leader and their etcd clients reconnect.
- When that does not happen (w7c3, and w7h2/w7r2/w7r3 earlier), the VIP moves in 6.9–8.7 s, which is close to the 5 s lease plus the 1 s retry plus one probe interval.
- So the bottleneck is losing the etcd leader, not which API endpoint kube-vip uses. Leader identity was not captured per run; this reading comes from the `ERR` pattern.

### 8.2 Owner decision needed (recommendation first)

| Option | What |
|---|---|
| **(a) Revert (b), keep 5/3/1** (recommended) | Back to the in-cluster client. (b) gains nothing measurable and mounts k3s's admin kubeconfig into the kube-vip pods. Record the control-plane VIP RTO on a hard power-off as **7–15 s** (about 7–9 s, or 13–15 s when the etcd leader is lost), and 4–5 s graceful. The VIP fronts only the Kubernetes API, not HOPE traffic (sessions resume on the gateway, E-5/E-7) |
| (d) etcd election tuning | Lower `--etcd-arg=election-timeout` / `heartbeat-interval`. Not recommended: with WAL fsync p99 at 13–400 ms on this host it invites spurious elections |
| (c) Lease 3/2/1 | Not recommended; same reason as §7 |

### 8.3 Decision and revert (2026-11-21)
- **Decision:** owner, (a), recorded in README §8.1.
- **Revert:** the kube-vip DaemonSet lost its `/etc/kubernetes/admin.conf` hostPath mount and its `hostAliases`, and was re-rolled through the k3s auto-deploy manifest on lab-srv-1 at 02:24 UTC. The new pods show no mounts, no aliases and lease 5. VIP `/livez` answers 401 from lab-load, and `api.hope.invalid` health answers 200.

## Resources (OD-W7-17, back-filled 2026-11-21)
Captured by deployment `w7/resources-export.sh` (runbook §10.3) over each run's exact window:
- **In-guest:** cluster Prometheus, 15 s steps (node-exporter, cAdvisor, DCGM).
- **Hypervisor:** Proxmox rrd at the resolution its retention still held when back-filled.

Full per-run tables, CSV series and NOT CAPTURED lists are linked in the last column. Nothing is estimated.

- **Confirms the validity calls of §2 and §8:** the CI runner VM 411 was at 42–102 % CPU p95 in the invalid runs (w7b1–3, w7h1–3) and at about 0.3 % in the valid ones (w7c1–3, w7r1–3). Host CPU p95 was 12–22 % against about 6 %.
- **Reading:** the server VMs stayed under 21 % CPU p95. The 60–63 % on lab-srv-3 in w7h2/w7r3 is a server booting after its power cycle. Lease timing, not resources, set the RTO.

| run | busiest node CPU % p95 (max) | top pod CPU cores p95 | Redis node (lab-cpu-2) busiest disk util % max | GPU util % max | host CPU % p95 / iowait % p95 | VM 411 CI CPU % p95 | hypervisor res. | NOT CAPTURED | detail |
|---|---|---|---|---|---|---|---|---|---|
| w7b1 | lab-srv-2 16.7 (17.3) | - | 1.36 | - | 16.1 / 1.16 | 80.6 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7b1/table.md) |
| w7b2 | lab-srv-1 15.7 (17.3) | - | 1.1 | - | 13.7 / 1.11 | 67.6 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7b2/table.md) |
| w7b3 | lab-srv-1 19.9 (20) | - | 1.6 | - | 11.9 / 2.49 | 42.3 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7b3/table.md) |
| w7c1 | lab-srv-1 14.5 (14.5) | - | 0.431 | - | 5.12 / 0.207 | 0.301 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7c1/table.md) |
| w7c2 | lab-srv-2 15.8 (15.8) | - | 5.13 | - | 6.89 / 0.329 | 0.315 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7c2/table.md) |
| w7c3 | lab-srv-1 13.6 (13.6) | - | 0.973 | - | 6.27 / 0.247 | 0.31 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7c3/table.md) |
| w7h1 | lab-srv-1 15.5 (17) | - | 2.27 | - | 19.2 / 1.53 | 86.5 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7h1/table.md) |
| w7h2 | lab-srv-3 60.4 (60.4) | - | 6.48 | - | 19.4 / 7.55 | 28.1 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7h2/table.md) |
| w7h3 | lab-srv-2 20.4 (20.4) | - | 1.12 | - | 21.8 / 1.84 | 102 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7h3/table.md) |
| w7r1 | lab-srv-2 12.5 (13.4) | - | 0.347 | - | 6.11 / 0.287 | 0.322 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7r1/table.md) |
| w7r2 | lab-srv-1 12.7 (12.7) | - | 0.489 | - | 6.31 / 0.207 | 0.322 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7r2/table.md) |
| w7r3 | lab-srv-3 63.3 (63.3) | - | 0.262 | - | 7.59 / 0.202 | 0.342 | day | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm624, vm625 | [table](W7-raw/resources/w7r3/table.md) |
