# Issue 89 R2: multi-node k3s on Proxmox, storage, single->multi path, experiments

Date 2026-11-20. Read-only research. "UNVERIFIED" = not confirmed on a primary page I fetched (general knowledge or from a truncated page).
Coverage gaps: Chaos Mesh/Litmus node-level faults, k6 binary-message/metrics pages, OpenEBS Mayastor prerequisites, Proxmox CSI, Ceph, MetalLB/kube-vip docs, Postgres/Valkey HA operators were NOT fetched.

## 1. k3s multi-node topology

### HA and conversion
- Embedded etcd HA needs an odd number of servers (quorum n/2+1), 3 or more recommended. First server starts with `--cluster-init` + shared token; others join with `--server https://<s1>:6443`. Agents are optional. Network CIDR and DNS flags must match on all servers. https://docs.k3s.io/datastore/ha-embedded
- **SQLite -> etcd conversion: YES.** Restart the existing server with `--cluster-init`; then add servers. Flags are ignored if an etcd datastore already exists on disk. Same page. (Take a copy of /var/lib/rancher/k3s/server/db first; backup advice itself is UNVERIFIED.) Implication: the current dev VM can become server 1 in place, no rebuild needed.
- Docs say embedded etcd "may perform poorly on slower disks" (SD cards given as the example); no numeric latency spec is given.

### Sizing
- Minimums: server 2 core / 2 GB; agent 1 core / 512 MB. Sizing guide: 2 CPU/4 GB servers up to 350 agents. https://docs.k3s.io/installation/requirements
- Practical lab sizing is my judgement, UNVERIFIED: 3 small server VMs (2-4 vCPU, 4-8 GB, own SSD-backed disk, tainted so they run only control plane + etcd), N agent VMs for workloads, 1-2 GPU agent VMs.
- Ports between nodes: 6443, 2379-2380 (servers), UDP 8472 (flannel VXLAN), 10250, 5001 (Spegel registry). Same page.

### etcd cost on shared Proxmox storage
- etcd docs: "very sensitive to disk write latency"; each write must reach a majority; slow writes cause heartbeat timeouts and elections. Typical ~50 sequential IOPS, loaded ~500 (local SSD class). Sample configs assume machines dedicated to etcd, because co-located apps cause contention. Recommends fio benchmarking. https://etcd.io/docs/v3.5/op-guide/hardware/
- No fsync threshold is given on that page. The commonly quoted p99 wal_fsync < 10 ms target is UNVERIFIED here.
- Consequence for the lab: if all 3 server VMs sit on the same Proxmox datastore as the data-tier and GPU VMs, a noisy neighbour (MinIO/Postgres load, backups) can trigger leader elections that look like "cluster failures" in your experiments. Put server-VM disks on a separate datastore or at least cap neighbours, and record fsync p99 as a control metric.

### GPU nodes
- PCI passthrough: device is no longer available to the host; "VMs with passed-through devices cannot be migrated" (so no Proxmox live migration for GPU VMs). Needs IOMMU, interrupt remapping, own IOMMU group. https://pve.proxmox.com/wiki/PCI_Passthrough
- The page does not say explicitly that a device goes to one VM at a time (implied by "not available to the host"). With 2 physical RTX 2000 Ada you can dedicate 1 GPU per VM at most -> max 2 GPU nodes. Alternatively keep both GPUs in one VM (today). A split into 2 GPU VMs means each node gets half the vGPU slices (4 each if 4 replicas per GPU; today 8 total = 4 per card, UNVERIFIED mapping).
- Time-slicing via NVIDIA GPU Operator: ConfigMap with `sharing.timeSlicing.resources[].replicas`; "no memory or fault-isolation between replicas"; per-node config selected by node label `nvidia.com/device-plugin.config=<key>`; operator does not watch the ConfigMap (restart device-plugin DaemonSet). https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-sharing.html
- Scheduling pattern (standard k8s, UNVERIFIED on a fetched page): label nodes `workload=gpu`, taint `nvidia.com/gpu=present:NoSchedule`, give STT workers the toleration + nodeSelector so nothing else lands there.
- Tainted NoExecute semantics (evict immediately / tolerationSeconds / forever) confirmed at https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/ ; the 300 s default toleration for not-ready/unreachable was NOT in the fetched part of the page (UNVERIFIED there; Longhorn page below corroborates ~5 min).
- CPU type for GPU VM: Proxmox suggests `host` for 24GB+ GPUs under OVMF; host type is recommended only when no live migration is needed or CPUs are identical. https://pve.proxmox.com/wiki/PCI_Passthrough , https://pve.proxmox.com/wiki/Qemu/KVM_Virtual_Machines

### Networking, ingress
- Flannel VXLAN is the default (UDP 8472); WireGuard backend ports 51820/51821. Backend selection is on the k3s "basic network options" page, not fetched (UNVERIFIED). Other CNIs (Cilium, Calico) not researched; flannel is fine for the experiment unless NetworkPolicy enforcement is needed (k3s ships a policy controller, UNVERIFIED).
- ServiceLB (klipper): a DaemonSet per LoadBalancer Service using hostPort; Traefik by default uses ports 80/443 on ALL nodes; pods then forward to ClusterIP. Restrict with label `svccontroller.k3s.cattle.io/enablelb=true`. https://docs.k3s.io/networking/networking-services
- ServiceLB gives no virtual IP: clients must target one node IP or DNS round-robin; no automatic failover of the address when that node dies. For a single stable address use MetalLB or kube-vip (disable ServiceLB with `--disable=servicelb` on all servers, same page). The page does not mention kube-vip; kube-vip/MetalLB behaviour (L2 ARP VIP, leader election) is UNVERIFIED here.
- Also needed: a fixed registration address for the API (VIP or LB) so agents/kubeconfig survive a server loss (k3s `--tls-san`, UNVERIFIED on fetched page).
- WebSocket-specific: a node-loss drops all sockets on that node regardless; ingress VIP failover time adds to reconnect time. Client must auto-reconnect.

## 2. Storage when pods move between nodes

- local-path (Rancher): PV nodeAffinity is `kubernetes.io/hostname` by default, "volume is only accessible on the node where it was provisioned". Page does not describe node loss; consequence (inferred): the pod using that PV stays Pending/unschedulable until that node returns, and data is lost if the disk is lost. `nodeAffinityKey` allows a stable custom label; capacity limits are not enforced. https://github.com/rancher/local-path-provisioner/blob/master/README.md
- Longhorn (https://longhorn.io/docs/latest/best-practices/):
  - Default replica count 2 recommended (balance of availability, space, performance); keep Replica Node Level Soft Anti-Affinity false in production; auto-balance `least-effort`.
  - Latency matters more than IOPS/throughput; SSD/NVMe recommended; HDD unstable under rebuild/backup; 10 Gbps between nodes advised; dedicated disk, not root disk.
  - For apps that replicate themselves use `strict-local` (single replica, avoids overhead). Default locality `best-effort`.
  - No numeric overhead percentage published on that page (UNVERIFIED; measure with fio in lab).
  - Node power-off: NotReady ~1 min, pods Unknown ~5 min; StatefulSet pods are not force-deleted; Deployment RWO replacement may hang in ContainerCreating because volume still attached. Fix: enable "Pod Deletion Policy When Node is Down". Node back within 5-6 min -> remount; later -> 1-7 min recovery. https://longhorn.io/docs/latest/high-availability/node-failure/
  - RWX = NFSv4 via a share-manager pod per volume. If it dies, client I/O blocks until recreated, then 90 s grace period (30 s with experimental fast failover); unreclaimed locks lead to I/O errors; needs NFSv4 client on nodes and unique hostnames. https://longhorn.io/docs/latest/nodes-and-volumes/volumes/rwx-volumes/
- OpenEBS (https://openebs.io/docs, page is thin): Local PV (hostpath/LVM/ZFS) is single-node, no data-path overhead, suited to apps with built-in HA. Replicated PV (Mayastor) replicates synchronously across nodes, NVMe/TCP, pod reschedules and reads remaining copies. Mayastor prerequisites (hugepages, cores, NVMe) NOT verified; likely heavy for a small on-prem node (UNVERIFIED).
- Proxmox CSI and Ceph: not researched. Proxmox CSI (community plugin) would create virtual disks on Proxmox storage and only fits the lab, not hospital hardware. Ceph/Rook is heavy: do not ship as a default (judgement).

### Recommendation by tier (judgement built on the above)
| Tier | Preferred | Why |
|---|---|---|
| Postgres | Application-level replication (operator with streaming replica, e.g. CloudNativePG; UNVERIFIED here) on local PVs, one per node, anti-affinity | Longhorn docs themselves say use strict-local when app replicates; avoids double replication and latency |
| Valkey (AOF) | Primary + replica (+ sentinel) on local PVs, or accept loss if only cache/session | Same; check whether Valkey holds anything not reconstructible |
| MinIO | Distributed mode over local PVs (erasure coding) at 4+ drives, UNVERIFIED | Own redundancy |
| Vault / Temporal | Vault raft integrated storage 3 nodes; Temporal rides on Postgres | UNVERIFIED |
| Stateless tiers, config, small PVCs | Longhorn 2 replicas best-effort | Only if hospital wants block HA |

## 3. Single-node -> multi-node product path

- Same manifests, different overlays (Kustomize bases + components). What changes (standard practice, UNVERIFIED against a hospital-product source):
  - replicas 1 -> 2/3 for gateway, Python services; STT workers scale by GPU slices
  - add `topologySpreadConstraints` (hostname) and podAntiAffinity (preferred on small clusters, required for data tier)
  - PodDisruptionBudgets (minAvailable) so drains do not kill all replicas; NOT useful on single replica (blocks drain)
  - StorageClass: `local-path` (standalone) vs local PV per node + replicated operator, or Longhorn (scale-out)
  - ingress: ServiceLB (single) vs MetalLB/kube-vip VIP (multi)
  - data tier: single instances vs operator-managed HA
- Datastore migration: standalone should install k3s with `--cluster-init` from day 1 so a later `server` join needs no conversion; otherwise the documented conversion exists (section 1). Consider that SQLite vs etcd differ in memory/disk cost, and standalone on etcd costs extra fsync pressure (judgement).
- Data migration from local-path to replicated storage is NOT in-place: needs backup/restore (pg_dump/basebackup, MinIO mirror) or PVC copy (judgement). Plan this as the documented "upgrade path".
- Preflight/capacity validation for unknown clusters: not researched from a primary source. Candidate checks (UNVERIFIED as a pattern): kernel/cgroup, time sync, disk fio fsync p99 and IOPS, free RAM/CPU vs requested sum, GPU presence and driver, node count vs overlay, StorageClass present, DNS/egress, required ports from the k3s requirements table. Ship as a script/Job that outputs pass/warn/fail and picks the overlay.

## 4. Experiment design

### Load generation
- k6 `k6/websockets` is the recommended module (WebSocket API living standard, global event loop); `k6/ws` older; `k6/experimental/websockets` deprecated. https://grafana.com/docs/k6/latest/using-k6/protocols/websockets/
- Binary frames and ws_* metrics were NOT documented on the fetched page (UNVERIFIED). xk6 extensions not researched.
- Risk: realtime audio needs paced 20-100 ms frames and real clock accuracy; k6 timers in JS at 100+ VUs may skew. Alternative (judgement): small custom driver (Node/Python/Go) that replays pre-recorded PCM at real time, timestamps each frame and transcript event, and exposes Prometheus metrics. Use k6 only for control-plane REST load. Decide after a 10-minute pilot of k6 at 100 VUs.
- The audio source must be deterministic (same WAV with known reference transcript) so WER and latency are comparable.

### Fault injection
| Fault | Tool |
|---|---|
| Pod kill, node drain | `kubectl delete pod`, `kubectl drain` (simplest, no extra install); Chaos Mesh PodChaos / Litmus pod-delete |
| Node hard power-off | Proxmox `qm stop <vmid>` = hard stop, "may damage VM data"; `qm shutdown` = ACPI graceful; `qm reset` = reset; `qm suspend` exists (no `qm pause` seen). https://pve.proxmox.com/pve-docs/qm.1.html Use `qm stop` for crash test, `shutdown` for graceful |
| Network partition/delay/loss | Chaos Mesh NetworkChaos: partition (direction to/from/both), delay, loss, netem, bandwidth; needs NET_SCH_NETEM kernel module. https://chaos-mesh.org/docs/simulate-network-chaos-on-kubernetes/ Alternative on VM level: iptables/tc on the VM (UNVERIFIED) |
| Disk latency | Chaos Mesh has file I/O fault pages (not read, UNVERIFIED details); or Proxmox disk throttling (`bps`/`iops` limits per disk, UNVERIFIED) on the VM disk; or `dm-delay` in guest |
| CPU/mem stress | Chaos Mesh StressChaos (listed in docs sidebar) |
- Chaos Mesh vs Litmus: Litmus is CNCF Incubating with reusable experiments and probes (https://docs.litmuschaos.io/docs/introduction/what-is-litmus); its page did not list experiments or resilience score in fetched text (UNVERIFIED). For a VM lab, scripted `kubectl` + `qm` via the Proxmox API gives the most important faults (node loss) that neither tool does inside the cluster. Suggest: scripts for node faults, Chaos Mesh only for network/disk/stress. Note: proxmox-mcp-plus in this session failed to connect, so scripts need direct API token.
- Expected timing facts to model: NotReady ~1 min, pod eviction ~5 min with default tolerations (Longhorn doc above; tune `tolerationSeconds` on gateway/STT pods to ~30 s to speed failover).

### Metrics
- Session loss rate (sessions dropped / started), reconnect success and time-to-reconnect, resumed vs new session.
- Audio loss: frames sent vs acknowledged/processed, gaps > N ms.
- Transcript latency: audio time -> final/partial transcript arrival p50/p95/p99.
- Failover time (fault -> first healthy new session), recovery time (fault end -> metrics back to baseline).
- Resource: GPU slice utilisation, etcd wal fsync p99, API server latency, node CPU/mem, queue depth.
- Data integrity: Postgres replication lag, RPO (writes lost), MinIO objects readable.

### Matrix with pass/fail (proposal, thresholds are placeholders for the owner)
Axes: topology (1 node / 3s+2a / 3s+2a+2GPU) x load (10 / 50 / 100 / 150 sessions) x fault (none / pod kill gateway / pod kill STT / drain agent / `qm stop` agent / `qm stop` GPU node / partition gateway-STT / partition data tier / disk latency +50 ms on DB node / etcd leader loss).
Pass criteria per cell (examples): baseline no-fault at 100 sessions: transcript p95 < X s and 0 audio gaps; gateway pod kill: >= 95% sessions reconnect < 10 s; GPU node loss: surviving capacity serves rest, no cascading failure; DB node loss: RPO 0 for committed writes, RTO < Y min; etcd leader loss: no session impact. Each cell run 3 times; record config git SHA + Proxmox disk/etcd baseline.

## 5. Pitfalls k3s on Proxmox
- Time sync: k3s requirements page gives no time guidance. Etcd, Vault TLS/leases, JWT and Temporal are time-sensitive (UNVERIFIED); use chrony on every VM, check drift after VM suspend/snapshot-rollback.
- VM snapshots and etcd: restoring one server VM snapshot (especially with RAM, `qm snapshot --vmstate`; rollback auto-starts with RAM state, per qm man page) rewinds that member behind its peers: stale etcd member, term/index mismatch (UNVERIFIED mechanism). Use k3s etcd snapshots instead: default every 12 h, retain 5, restore via `--cluster-reset --cluster-reset-restore-path` on one server, delete `/var/lib/rancher/k3s/server/db` on the others. https://docs.k3s.io/cli/etcd-snapshot Never snapshot-roll back only one server of three. Snapshot all three or none.
- Memory ballooning: Proxmox advises leaving the balloon driver on, or disable with `balloon: 0`; automatic mode grows RAM when host usage < 80% target. https://pve.proxmox.com/wiki/Qemu/KVM_Virtual_Machines For passthrough VMs, pinned memory is required by VFIO, so ballooning cannot reclaim (UNVERIFIED on the passthrough page, which does not mention ballooning). Set `balloon: 0` and fixed RAM for server, data and GPU VMs, otherwise OOM/ latency noise corrupts experiments.
- CPU type for AVX: `x86-64-v2-AES` is the UI default (no AVX); `x86-64-v3` adds AVX/AVX2; `host` exposes all host flags but tie VM to host CPU. Python wheels (numpy/onnx/torch CPU paths) that need AVX2 will fail or slow on v2. Use `host` (single-host lab, passthrough VMs anyway) or `x86-64-v3` minimum. Same page.
- Nested virtualization: only relevant if hospital runs the product inside VMs and you want Kata/KubeVirt; not needed for k3s itself. Page section not read; UNVERIFIED.
- Passthrough VMs cannot live-migrate and a hard stop of a GPU VM may need GPU reset (host-level; reset bug behaviour UNVERIFIED): test `qm stop` + start on the GPU VM before relying on it in a matrix.
- Overcommit: 48 vCPU / 63 GiB host split across 6-8 VMs leaves little RAM (each k3s server 4 GB, data nodes more). Check host RAM before choosing the VM count; keep ~1 GB host reserve (Proxmox page).
- Embedded Spegel registry and node-to-node image pulls (port 5001) help air-gapped hospitals; not verified further.

## Recommendation candidates
A. **Lab: 3 server (2 vCPU/4 GB, tainted) + 2 CPU agents + 1-2 GPU agents; Longhorn only on the one experiment arm.** Pros: realistic HA, tests etcd and eviction. Cons: RAM-heavy on a 63 GiB host; etcd on shared storage noise (mitigate with a separate datastore).
B. **Lab-lite: 1 server-with-workload (converted via `--cluster-init`) + 2 more servers/agents** (3 servers all schedulable). Pros: fewer VMs, still etcd quorum; cons: control plane shares noise with workloads, results less transferable.
C. **Product: standalone = k3s `--cluster-init` single server, local-path, ServiceLB, replicas 1. Scale-out = overlay with 3 servers, MetalLB/kube-vip VIP, operator-managed Postgres/Valkey on local PVs, anti-affinity + PDB, Longhorn (2 replicas) only for non-replicated PVCs.** Pros: minimal block-replication overhead, matches Longhorn's own strict-local guidance; cons: needs 3 data operators and a documented backup/restore migration; pick after evidence from experiments.
D. **Product alternative: Longhorn everywhere under scale-out.** Simpler uniform story, but double replication under Postgres, extra latency on DB writes, 90 s RWX failover grace if RWX used; avoid RWX in the design.
Decision triggers for owner: node count minimum for hospitals (2 vs 3), whether GPU node loss must be survivable (needs >= 2 GPU nodes, hence both GPUs in separate VMs), acceptable RPO/RTO for Postgres.
