# Data tier, Profile S → Profile M: the migration plan (TASK-1184 W6b)

## Summary

- **What this is:** the order and the windows for moving an environment's data tier from Profile S (one Postgres StatefulSet, single-drive silo, single-node Vault, all-in-one Temporal, standalone Valkey) to Profile M (`components/data-tier-ha` plus L-W6's Valkey Sentinel). There is one runbook per store, linked below.
- **Status (2026-11-20):** the manifests render and pass the repo's CI gates. **Not yet run on any cluster.** The first run is the lab (E-11 for the migration, E-14 for failover, E-15 for Longhorn). Commands marked *(verify on lab)* depend on an image or operator behaviour that has only been read in docs.
- **Windows:** Vault about 30 min of downtime for Vault-dependent calls. Postgres under 5 min with writes stopped, after an online sync. MinIO under 10 min of write freeze, after an online mirror. Temporal and Valkey are each a rolling switch.
- **Next step:** rehearse the whole sequence on the lab after W6 and W6b merge.

## 1. What changes when the overlay adds the component

`components/data-tier-ha` is all-or-nothing: one commit that lists it switches all four stores. The two **migration sub-components** hold Postgres and MinIO on the old servers until their own cutovers:

| Store | At the first sync with data-tier-ha + both migration sub-components | Cutover |
|---|---|---|
| Postgres | CNPG `hope-pg` starts as a **replica cluster** streaming from the old StatefulSet. Clients stay on the old server (`hope-postgres-rw` keeps selecting it) | Remove `migration/postgres-from-statefulset` from the overlay → promote, and the Services follow the CNPG primary |
| MinIO | `hope-silo-ha` (4 drives, EC:2) comes up empty. `hope-minio` still selects the old silo | Remove `migration/minio-side-by-side` → `hope-minio` selects the distributed silo |
| Vault | The StatefulSet changes **immutable fields** (`serviceName`, `volumeClaimTemplates`). The sync cannot apply until the old StatefulSet is deleted (orphan). **That is the Vault window** | At the first sync, after the offline migration |
| Temporal | The four roles replace auto-setup, on the **same** database (still the old server through `hope-postgres-rw`) | At the first sync, rolling |

## 2. Order

| # | Step | Runbook | Downtime |
|---|---|---|---|
| 0 | Prerequisites (below) | this file §3 | none |
| 1 | Commit A: add `data-tier-ha` + `migration/postgres-from-statefulset` + `migration/minio-side-by-side` to the overlay, **with Argo auto-sync paused** | this file §4 | none yet |
| 2 | Vault window: orphan-delete the old StatefulSet, offline file→raft migrate, sync, seal-migrate to auto-unseal, voters 2 and 3 join | [vault](data-tier-ha-s-to-m-vault.md) | ~30 min for Vault calls |
| 3 | The same sync brings up the CNPG replica cluster, the empty distributed silo and the Temporal roles | [postgres](data-tier-ha-s-to-m-postgres.md) §4, [minio](data-tier-ha-s-to-m-minio.md) §3, [temporal](data-tier-ha-s-to-m-temporal.md) §3 | Temporal rolls |
| 4 | Postgres cutover (commit B) | [postgres](data-tier-ha-s-to-m-postgres.md) §5 | < 5 min writes stopped |
| 5 | MinIO mirror (online), then cutover (commit C) | [minio](data-tier-ha-s-to-m-minio.md) §4–5 | < 10 min write freeze |
| 6 | Valkey: standalone → replicas → Sentinel | [valkey](data-tier-ha-s-to-m-valkey.md) | seconds (client reconnect) |
| 7 | Soak 7 days, then clean up (old PVCs are an owner decision) | each runbook, "Cleanup" | none |

Postgres comes before MinIO because CNPG's WAL archive writes to `hope-minio`. A MinIO cutover that runs while Postgres is still on the old server would also move the S-era pgBackRest repository; doing Postgres first keeps the moving parts to one per window.

## 3. Prerequisites (all before commit A)

| Check | Command / where | Pass |
|---|---|---|
| Nodes: 3 servers + **≥ 4 schedulable workers** (OD-24) | `kubectl get nodes -L node-role.kubernetes.io/control-plane` | 4+ workers Ready. CNPG (3), Vault (3) and silo (4) use **required** anti-affinity: with fewer workers their pods stay Pending by design. On the lab this means the two GPU VMs must be up (CPU-only use is fine) |
| Data disks are XFS (silo) and local | on each worker: `findmnt -no FSTYPE,SOURCE -T <local-path root>` | `xfs`, a local block device. Not NFS |
| StorageClasses | `kubectl apply -k deployment/k8s/components/data-tier-ha/storage` (not on the lab, which has its own) | `kubectl get sc local-strict longhorn-replicated` |
| Longhorn 1.12.x for `longhorn-replicated` | lab: `overlays/lab-multinode/helm/` | `kubectl -n longhorn-system get nodes.longhorn.io` all schedulable |
| cert-manager, CNPG 1.30.2, Barman Cloud plugin | `components/cnpg/README.md` | CRDs present |
| Argo AppProject allows the CNPG kinds | `components/data-tier-ha/README.md` §5 | `argocd proj get <proj>` |
| New Secrets | `components/data-tier-ha/secrets.example.yaml` | `kubectl get secret hope-pg-superuser hope-minio-ca hope-silo-ha-tls hope-vault-seal-transit hope-pg-migration-source` |
| Seal Vault reachable (on-prem) or KMS key + IRSA (EKS) | [vault](data-tier-ha-s-to-m-vault.md) §2 | `curl --cacert ca.crt https://<seal-vault>:8200/v1/sys/health` = 200 |
| Fresh backups, off-cluster | pg_dump set (TASK-1184 §9.1a procedure), Vault PVC tar + bootstrap Secrets, `mc mirror` of critical buckets | checksums verified on the off-cluster copy |
| Temporal shards = 512 already | [temporal](data-tier-ha-s-to-m-temporal.md) §2 | `numHistoryShards: 512`; otherwise rebuild first (`docs/temporal-rebuild-512-shards.md`) |

## 4. Commit A and the first sync

```bash
argocd app set <app> --sync-policy none          # pause auto-sync for the whole migration
# overlay kustomization.yaml, components: (order matters: the migration ones LAST)
#   - ../../components/data-tier-ha
#   - ../../components/data-tier-ha/migration/postgres-from-statefulset
#   - ../../components/data-tier-ha/migration/minio-side-by-side
kustomize build deployment/k8s/overlays/<env> > /tmp/m.yaml   # must succeed
argocd app diff <app>                              # review: Vault sts, new CNPG/silo/temporal objects
```
Do NOT sync yet: the Vault runbook §3–4 runs first, then its §4.3 performs the sync.

## 5. Rollback at the plan level

Each runbook carries its own rollback. Until a store's cutover, rolling back means removing that store's part of commit A. The old servers are untouched: their StatefulSets are only scaled, and their PVCs are `Retain`/`Retain`. Removing `data-tier-ha` from the overlay restores the S objects as Git declares them. The CNPG Cluster, the new PVCs and the new silo stay behind (`Prune=false` on the Cluster) until they are deleted by hand.

## 6. Measuring it (E-11, E-14, E-15)

- **E-11 (migration):** record for each window the start and end timestamps, the client errors (gateway 5xx rate in Grafana), and the row counts and object counts before and after.
- **E-14 (failover):** each runbook's "Failover test" section. Per store: kill the primary pod, then `qm stop` its node. Record failover seconds, RPO (a write-counter loop), client errors, and the effect on live STT sessions.
- **E-15 (Longhorn):** only for workloads on `longhorn-replicated`, whose data tier is not in this component. Measure fsync p99 with and without Longhorn, and reattach time after a node power-off with `nodeDownPodDeletionPolicy` on.
