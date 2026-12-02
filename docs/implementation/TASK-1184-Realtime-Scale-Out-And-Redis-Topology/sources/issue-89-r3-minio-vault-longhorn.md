# Issue 89 R3: MinIO/silo, Vault, Longhorn research (gathered 2026-11-20)
Marks: [D] = derived by me from cited rules; UNVERIFIED = no primary source read.
Note: upstream MinIO community docs moved/404 (docs.min.io/community now AIStor-oriented, pages thin). Silo's own docs mirror them and were used.

## Q-5 MinIO / silo HA

### 5.1 Erasure coding minimums
- Set size 2..16 drives (32 with RELEASE.2026-02-02 or later); parity 0..N/2; EC:3+ for production; lower is dev/test. https://docs.min.io/community/minio-object-store/operations/concepts/erasure-coding.html
- Quorum: read = K data shards; write = K, or K+1 when K==M (parity half the set). https://silo.pgsty.com/operations/concepts/erasure-coding/
- Silo: a 2-drive set is supported (EC:1, K=M=1): reads OK with 1 drive down, writes stop (write quorum 2). Same page.
- Silo hardware checklist: bare-metal minimum "four dedicated hosts, 4 drives per MinIO Server" (recommends 8+); Kubernetes minimum 4 workers per Tenant, "4 PV per MinIO Server pod". "While MinIO may run on less than the minimum recommended topology" you trade reliability/performance. https://silo.pgsty.com/operations/checklists/hardware/
- 4 nodes x 1 drive [D]: one 4-drive set. Default parity for 4 drives not stated in sources read (UNVERIFIED; EC:2 is typical). With EC:2 (K=M=2) write quorum = 3 -> 1 node down OK for read+write, 2 down = read-only. With EC:1 (K=3): 1 node down OK, 2 down = data unavailable.
- 3 nodes x 1 drive [D]: valid 3-drive set (2..16) but below the documented production minimum of 4; EC:1 -> tolerates 1 node failure; a 2nd failure loses reads and writes. Capacity cost 1/3. Not a supported "minimum topology".
- 4 nodes x 2 drives etc. via silo example: "4-node, 16-drive EC:4: one offline node leaves 12 drives, still meets quorum."
- Single node never gives host-failure availability: "A single node doesn't provide availability during a host failure." (silo EC page)

### 5.2 Does pgsty/silo support distributed mode; maintenance
- Yes. Docs list Expand a Distributed Deployment, Decommission Server Pools, Site Replication, Node/Site Failure Recovery. https://silo.pgsty.com/docs/
- Repo: pgsty/silo, fork of minio, AGPL-3.0, not archived, last push 2026-11-19, ~4.7k stars (gh api repos/pgsty/silo).
- Releases (gh api .../releases): 2026-11-12, 11-09, 10-26, 10-18, 09-16, 09-03, 08-06, 08-04. Roughly every 1-3 weeks recently; README claims "every one to two months, at most a quarter apart", public advisory per fix, upstream MinIO/mc compat "best effort", Pigsty uses it in production. https://raw.githubusercontent.com/pgsty/silo/main/README.md
- Full web console restored (v2.7.2), no telemetry, binary/chart/image renamed `silo`, but `MINIO_*` env, `minio_*` metrics, `.minio.sys` retained (README).
- Upstream context: MinIO removed community console features May 2025, source-only distribution Oct 2025, "maintenance mode" 2025-12-03 (secondary sources only; archived Feb 2026 = single source, UNVERIFIED). https://blocksandfiles.com/2025/06/19/minio-removes-management-features-from-basic-community-edition-object-storage-code/ , https://linuxiac.com/minio-ends-active-development/
- Risk: single-maintainer-org fork (PGSTY); no upstream backport source.

### 5.3 SNSD -> distributed in place
- No. Silo docs: "MinIO does not support expanding Single-Node Single-Drive topologies." Expansion = add a server pool to an already distributed deployment; all nodes restart together (no rolling restart); pools independent, no auto-rebalance; new pool needs >= 2 drives per erasure set; same release on all nodes. https://silo.pgsty.com/operations/deployments/baremetal-expand-minio-deployment/
- Decommission needs >= 2 pools in a distributed deployment (SNSD not covered). https://silo.pgsty.com/operations/deployments/baremetal-decommission-server-pool/
- Therefore S->M for MinIO = new distributed deployment + data copy (`mc mirror` / bucket replication) + cutover. The `mc mirror` wording is the owner's; I did not find it in a primary page (UNVERIFIED as docs text). Also export bucket/IAM settings (`mc admin cluster bucket export|iam export`) before expansion (same expand page).
- Note: a single-node *multi-drive* (SNMD) deployment is not shown as expandable either in sources read; treat only distributed as expandable.

### 5.4 EC vs MinIO on Longhorn (quotes)
- "Format drives as XFS and present them to MinIO as a JBOD array with no RAID or other pooling configurations." https://silo.pgsty.com/operations/checklists/hardware/
- "MinIO cannot provide consistency guarantees if the underlying storage volumes are NFS."; "SAN/NAS, ext4, RAID, LVM" listed as reducing performance/reliability; "DAS ... locally-attached JBOD ... provide significant performance." Same page.
- "MinIO strongly recommends avoiding any CSI which formats drives as ext4, btrfs or other filesystems." (XFS recommended for PVs.) Same page. Longhorn supports ext4 and XFS (https://longhorn.io/docs/latest/deploy/install/), so XFS StorageClass fsType is needed.
- "requires exclusive access to the drives or volumes" (silo EC page).
- [D] MinIO EC x Longhorn 2 replicas = double redundancy: 4 drives EC:2 on 2 replicas = 4x raw-to-usable overhead (0.5 x 0.5), extra write latency. If MinIO is used on Longhorn at all, use a dedicated StorageClass `numberOfReplicas: 1`, `dataLocality: strict-local` (Q-7.2), XFS. Better: local-path/direct local disks per node (silo/MinIO model; DirectPV is the upstream K8s local-PV tool, https://docs.min.io/community/minio-object-store/operations/deployments/baremetal-deploy-minio-single-node-single-drive.html names it).

### 5.5 Site / bucket replication as alternative
- Site replication: independent deployments as peer sites; replicates buckets, objects, bucket config, IAM; async by default ("strongly recommends" async); sync depends on inter-site latency. Not replicated: notifications, ILM, site config; lifecycle-generated deletes not replicated as of 20261109. Requirements: only one site may hold data at setup, same IDP, same server version, versioning forced, same KMS for SSE. Mutually exclusive with bucket replication. Failed repl retried 3x then scanner requeues. Open issues #217 (delete-marker purge ordering) and #241 (replayed bucket creation). https://silo.pgsty.com/operations/replication/multi-site-replication/
- [D] Async => RPO > 0 (not RPO ~0). Fine for DR to a second cluster, not a substitute for in-cluster EC when RPO ~0 is required. Two single-node-style MinIOs replicated would have no in-site HA.

### 5.6 Kubernetes packaging
- Options per silo docs: standalone `helm/silo` chart v7.0.5 ("maintained", in pgsty/silo repo) https://silo.pgsty.com/docs/ ; and the upstream Operator + Tenant Helm charts. Operator page: minio/operator is archived, last upstream release v7.1.1; Silo runs on it by setting `tenant.image.repository: pgsty/silo` and pinning a tag/digest; "no ongoing upstream compatibility or support promise". https://silo.pgsty.com/operations/deployments/kubernetes/
- README: Helm chart exists, no operator of its own (README).
- Operator console removed in Operator 6.0.0 (same page). Tenant needs 4 PVs/pod, 4 workers min.
- Whether `helm/silo` supports distributed mode (replicas/drivesPerNode values): not verified (UNVERIFIED; read chart values before committing).

## Q-6 Vault HA

### 6.1 Raft, voters, autopilot, standbys, Helm
- Docs recommend at least 5 servers for standard production (tolerates 2); 3 nodes = quorum 2, tolerates 1; odd numbers; single server strongly discouraged. https://developer.hashicorp.com/vault/docs/internals/integrated-storage
- Raft performance bound by disk I/O and network latency (same page). [D] Longhorn/virtual disk latency matters.
- Autopilot OSS: server stabilization, dead-server cleanup, state API. Enterprise only: automated upgrades, redundancy zones. https://developer.hashicorp.com/vault/docs/concepts/integrated-storage/autopilot
- Performance standbys: Enterprise only ("Appropriate Vault Enterprise license or HCP Vault Dedicated cluster required"). https://developer.hashicorp.com/vault/docs/enterprise/performance-standby . OSS standbys forward requests to the active node.
- retry_join: per-stanza `leader_api_addr` OR cloud `auto_join`; with Shamir seal nodes still need manual unseal. https://developer.hashicorp.com/vault/docs/configuration/storage/raft
- Helm (vault-helm v0.34.1, 2026-08-13): `server.ha.enabled=true`, `server.ha.raft.enabled=true`, `setNodeId`, config `storage "raft" { path="/vault/data" }` + `service_registration "kubernetes" {}`; default required pod anti-affinity by hostname (one pod per node); dataStorage default 10Gi RWO; updateStrategy OnDelete; redundancy zones Enterprise (k8s 1.35+). https://github.com/hashicorp/vault-helm/blob/main/values.yaml , https://developer.hashicorp.com/vault/docs/deploy/kubernetes/helm/configuration . Note: default chart raft config in values has no retry_join; the chart's raft example adds it (check values for your version; I saw none in the lines read, UNVERIFIED).
- K8s ops: upgrade standbys before active; before deleting a standby pod remove its node from Raft; PDB. https://developer.hashicorp.com/vault/docs/deploy/kubernetes/helm/run

### 6.2 Unseal in HA
- Shamir: each pod unsealed manually after every restart; chart docs: "Repeat the unseal process for all Vault server pods." https://developer.hashicorp.com/vault/docs/deploy/kubernetes/helm/run ; https://developer.hashicorp.com/vault/docs/concepts/seal
- Auto-unseal: Transit supported in all Vault versions (seal wrapping/seal HA = Enterprise). Needs `address`, `token` (orphan, periodic), `key_name`, `mount_path`; keep old transit keys. https://developer.hashicorp.com/vault/docs/configuration/seal/transit
- With auto-unseal you get recovery keys, which "cannot decrypt the root key" (seal concept page).
- EKS: AWS KMS auto-unseal supported by chart/docs (helm run page; IAM via IRSA/Pod Identity not verified, UNVERIFIED).
- PKCS#11: Enterprise status UNVERIFIED (seal page did not say).
- On-prem without KMS [D]: options are (a) Shamir per pod + operator runbook (HA breaks on node reboot until unsealed; poor fit for unattended failover), (b) Transit auto-unseal from a separate small Vault/OpenBao which itself must be unsealed (chicken-and-egg; needs its own HA/manual unseal; transit vault outage blocks restarts of the main Vault, not running nodes), (c) k8s-secret-held key script (insecure, not recommended for PHI). I found no primary doc stating a recommended no-KMS approach (UNVERIFIED).

### 6.3 Migrating single-node to 3-node Raft
- `vault operator migrate -config migrate.hcl` (storage_source / storage_destination raft): offline; Vault must be stopped; destination must not be initialized; supported to raft; then start+unseal migrated node and join others (`raft join` / retry_join). https://developer.hashicorp.com/vault/docs/commands/operator/migrate
- If current storage is already single-node Raft: no migrate needed; add nodes with join (`raft join` or retry_join) then autopilot promotes to voters. Current storage type of our single replica is UNVERIFIED in this repo (not read).
- Seal migration (Shamir -> Transit/KMS) is a separate `-migrate` unseal flow; existing runbook covers it (not researched here).

### 6.4 Agent injector during leader failover
- Docs pages read do not describe failover behaviour (UNVERIFIED). https://developer.hashicorp.com/vault/docs/deploy/kubernetes/injector
- Facts: injector replicas default 1, >1 requires leader election for auto-TLS (`injector.leaderElector.enabled` default true) (helm config page). Init container prepopulates secrets before app start; sidecar keeps renewing.
- Community evidence (not primary): route traffic via the *active* service (`vault-active`) because standbys can't serve some requests; pods may start without init container when an injector restarts (hashicorp discuss threads: 58793, 38672). [D] Sidecars retry; short election (seconds) delays new pod starts/renewals but running pods keep cached secrets. Test it in M.

### 6.5 Licensing note
- Vault >=1.15.0 is BUSL 1.1, licensor IBM; production use allowed except hosting/embedding to compete with IBM's paid versions (LICENSE via gh api repos/hashicorp/vault/contents/LICENSE). Latest release v2.2.2 (2026-11-12). Secondary reports of conversion to MPL after 4 years not verified.
- OpenBao: LF Projects / OpenSSF Sandbox, docs current 2.7.x (https://openbao.org/docs/). MPL license not confirmed on page (UNVERIFIED here). Reference only.

## Q-7 Longhorn

### 7.1 k3s requirements
- Longhorn latest docs v1.13.0 (2026-09-29; v1.12.2 2026-11-09): needs Kubernetes >= 1.34 for v1.13.0; bash, curl, findmnt, grep, awk, blkid, lsblk; mount propagation; `open-iscsi` + `iscsid` on every node (avoid 2.1.12); `iscsi_tcp` module; ext4 or XFS. https://longhorn.io/docs/latest/deploy/install/ , https://longhorn.io/docs/latest/important-notes/
- RWX and NFS backup targets: NFSv4 client (`nfs-common`) on every node; RWX needs NFSv4.1. Same install page. (k3s latest v1.37.2+k3s1 2026-11-03, so >=1.34 OK; k3s docs not fetched.)
- Multipath: install page only warns when multipathd runs; KB: multipath grabs Longhorn `/dev/sd*` devices -> "already mounted or mount point busy". Fix: `/etc/multipath.conf` blacklist `devnode "^sd[a-z0-9]+"`, restart multipathd. https://longhorn.io/kb/troubleshooting-volume-with-multipath/
- k3s: only kubelet-root-dir note (default /var/lib/kubelet works since K3s 0.10). https://longhorn.io/docs/latest/advanced-resources/os-distro-specific/csi-on-k3s/
- Helper: `longhornctl check preflight`.
- Best practices: >= 3 nodes, 4 vCPU/4 GiB each, SSD/NVMe, dedicated disk (not root), 10 Gbps network, kernel >= 5.8. https://longhorn.io/docs/latest/best-practices/

### 7.2 Self-replicating workloads
- Best-practices page: default replicas 2; `best-effort` locality as default; for apps that replicate themselves use `strict-local`, which keeps a single replica on the workload node ("higher IOPS and lower latency"), incompatible with RWX. https://longhorn.io/docs/latest/best-practices/ , https://longhorn.io/docs/latest/high-availability/data-locality/
- [D] strict-local + 1 replica = node loss loses that volume copy; app-level replicas (Postgres standby, Valkey replica, MinIO EC) must supply the redundancy. Volume also pinned to node, so pod rescheduling is constrained to that node.
- [D] Therefore the OD-18 default of 2 replicas fits stateless-replication-free data (Vault Raft is itself replicated: 3 nodes x 2 Longhorn replicas = 6 copies; use 1 replica/strict-local or local-path there too). Longhorn is "not required" for self-replicating apps; local-path + app HA is the lower-overhead alternative (no primary doc states this; [D]).

### 7.3 Performance, v2 engine
- Overhead/latency numbers: Longhorn performance reference page 404'd; no primary benchmark gathered (UNVERIFIED). Docs only state latency matters more than throughput and strict-local gives higher IOPS/lower latency.
- V2 (SPDK) engine: GA since v1.12.0 per latest important notes; v1.13: live upgrade not supported (detach V2 volumes), attach latency grows with count, ARM64 NVMe caveat, +1 CPU core/node polling + 2 GiB hugepages, kernel >= 6.7 and modules vfio_pci/uio_pci_generic/nvme-tcp. https://longhorn.io/docs/latest/important-notes/ , install page. [D] For Proxmox VMs / k3s, V1 engine is the conservative choice.

### 7.4 Node power-off
- Timeline: NotReady ~1 min; pods Unknown ~5 min; eviction/Terminating at 5-6 min; StatefulSet pods never auto-force-deleted; Deployment RWO pods stuck ContainerCreating (volume still attached). Longhorn setting "Pod Deletion Policy When Node is Down" force-deletes Terminating StatefulSet/Deployment pods so volumes detach and pods reschedule. If node returns after 5-6 min, detach/reattach "may take 1 ~ 7 minutes". https://longhorn.io/docs/latest/high-availability/node-failure/
- [D] Realistic failover for a pod on Longhorn RWO ~6+ minutes unless the deletion policy is set and tolerations tuned. Self-replicating apps with their own failover (Patroni, Raft) avoid this.
- Recommended: disable replica node-level soft anti-affinity; replica auto-balance `least-effort` (best-practices page).

### 7.5 Backups
- S3/MinIO target: secret in `longhorn-system` with AWS_ACCESS_KEY_ID/SECRET/`AWS_ENDPOINTS`; URL `s3://bucket@region/` (trailing slash); `AWS_CERT` PEM for self-signed; NFS v4 also supported; do not apply own retention on the backupstore. https://longhorn.io/docs/latest/snapshots-and-backups/backup-and-restore/set-backup-target/
- Docs "highly recommend" at least one recurring backup per volume (best-practices).
- [D] Do not back up Longhorn to the same MinIO that sits on Longhorn (circular); use external S3/NFS/second site.

### 7.6 Proxmox VM virtual disks on shared storage
- No Longhorn primary doc on Proxmox/virtual-disk double replication (UNVERIFIED). Best-practices mention no RAID/virtual disks. Only relevant: dedicated disk, SSD/NVMe, >=3 nodes.
- [D] If the Proxmox datastore is already replicated (Ceph/ZFS replication/SAN), Longhorn 2 replicas stack redundancy: write amplification x2-3 and added latency; also all 3 VMs may share one failure domain (one SAN), so Longhorn replicas do not add real fault isolation. Consider 1 replica + app-level HA on Proxmox-shared storage, or Longhorn only where disks are node-local.

### 7.7 EKS: gp3 + Longhorn vs EBS CSI
- Not researched from primary sources (UNVERIFIED). Only Longhorn doc item: burstable AWS instances need unlimited CPU credits (V2). [D] EBS is already replicated within an AZ and is AZ-bound; EBS CSI gives native snapshots, resize, no extra CPU/memory cost; Longhorn on EBS = double replication + cost (replicas x EBS GB) and adds an operational layer; benefit is cross-AZ-ish replica spread and a uniform StorageClass across profiles. Recommend EBS CSI on EKS for self-replicating apps.

## Recommendation candidates (trade-offs)
1. MinIO M profile: distributed silo, 4 nodes x 1+ local XFS drive (EC:2+), NOT on Longhorn. Pro: matches vendor guidance, true node-failure tolerance, RPO 0 intra-cluster. Con: needs >= 4 nodes (M says >= 3); with 3 nodes use >= 2 drives per node (6 drives, EC:3 [D]) or accept sub-minimum 3x1. Needs raw disks/local PVs (e.g. local-path on a dedicated XFS mount or DirectPV).
2. MinIO on Longhorn with strict-local/1 replica: lets Longhorn do volume lifecycle, but nodes still need >=4 and no benefit over local; ext4 default must be overridden to XFS.
3. S->M for MinIO: stand up new distributed silo + `mc mirror`/replication + cutover; in-place SNSD expansion unsupported.
4. Vault: 3 Raft voters (docs prefer 5; 3 tolerates 1 failure) with Helm `server.ha.raft`, anti-affinity, per-node local PV; auto-unseal via Transit on a separate OpenBao/Vault, or KMS on EKS; Shamir runbook as break-glass. Con: no primary guidance for no-KMS on-prem; transit dependency.
5. Longhorn: keep 2 replicas for non-replicated workloads only; strict-local/1 replica or local-path for Postgres/Valkey/MinIO/Vault; set Pod Deletion Policy; multipath blacklist; V1 engine; external backup target.
6. Longhorn on EKS/Proxmox-shared: skip or 1 replica to avoid double replication; EBS CSI on EKS.
7. Maintenance risk: silo is a single-org fork with active cadence but "best effort" upstream compat; Operator path is archived upstream (last v7.1.1); prefer `helm/silo` chart after verifying it supports distributed values.
8. Open verification items: silo chart distributed values, Vault injector failover test, PKCS#11 license, Longhorn benchmarks, EBS vs Longhorn, Proxmox storage type.
