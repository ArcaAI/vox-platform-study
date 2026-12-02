# MinIO (SILO) S → M: new distributed deployment + `mc mirror` cutover (TASK-1184 W6b)

## Summary

- **Path (OD-28):** a single-drive deployment cannot be expanded, so Profile M runs a **new** StatefulSet `hope-silo-ha` (4 pods × 1 drive, EC:2, `local-strict`). It is filled by `mc mirror` while the old `hope-silo` keeps serving. At cutover `hope-minio` switches to it.
- **Window:** the mirror is online (hours for hundreds of GB). The cutover is **< 10 min of write freeze** for a strict second pass.
- **Rollback:** re-point `hope-minio` at the old silo. Its data is frozen at the cutover point.
- **Status:** render-checked; not run. Reuses the `out-of-band/silo-migrate.yaml` Job proven in TASK-1029, with two env values changed.

## 1. Facts this relies on

| Fact | Where |
|---|---|
| Every client, both Ingresses and the TLS SANs use the Service name `hope-minio` | `base/minio.yaml` |
| In M, `hope-minio` selects `app: hope-silo-ha`; `migration/minio-side-by-side` keeps it on `app: hope-silo` and the old StatefulSet at 1 | `components/data-tier-ha/legacy.patch.yaml`, `migration/minio-side-by-side/` |
| The new deployment is also reachable as `hope-silo-ha:9000`, and its leaf carries that SAN | `components/data-tier-ha/silo.yaml`, `secrets.example.yaml` |
| `silo-migrate.yaml` copies IAM (users, groups, policies, service accounts), bucket metadata (versioning, lock, ILM, quota, policy, tags) and objects, then `mc diff`s every bucket | `out-of-band/silo-migrate.yaml` |
| Both deployments run the same release (`RELEASE.2026-09-16T00-00-00Z`) | `base/silo.yaml`, `silo.yaml` |

## 2. Before

- 4 schedulable workers with an XFS data disk under the local-path root (plan doc §3).
- Secret `hope-silo-ha-tls` with the SANs in `secrets.example.yaml`. Without the `*.hope-silo-ha-hl` names the nodes refuse each other and never reach quorum.
- Free space: the new deployment's usable capacity (4 × drive size ÷ 2 at EC:2) must exceed the old store's `mc du` plus growth.

## 3. Bring up the new deployment (commit A, no downtime)

```bash
NS=<ns>
kubectl -n $NS get pods -l app=hope-silo-ha -o wide            # 4 Running, 4 different nodes
kubectl -n $NS exec hope-silo-ha-0 -- sh -c 'mc alias set n https://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" --insecure >/dev/null && mc admin info n --insecure'
#   4 drives online, 0 offline; "Erasure set" of 4; Storage class STANDARD EC:2
kubectl -n $NS get endpoints hope-minio                          # still the OLD pod
```
*(verify on lab)*: that the silo image ships `mc`. If not, run the same commands from a one-off `pgsty/silo` pod with the `SSL_CERT_FILE` setup that `silo-migrate.yaml` uses.

## 4. Mirror, pass 1 (online, non-strict)

Edit an **untracked copy** of `out-of-band/silo-migrate.yaml`:

| Field | Value for S→M |
|---|---|
| `OLD_URL` | `https://hope-minio:9000` (still the old silo) |
| `NEW_URL` | `https://hope-silo-ha:9000` |
| `EXPECT_OLD_VERSION` / `EXPECT_NEW_VERSION` | `2026-09-16T00:00:00Z` (both) |
| `STRICT` | `"false"` |
| `hostAliases` | **delete the block**: both names are real Services with real SANs here |
| `environment` label | the environment's value |

```bash
kubectl -n $NS apply -f silo-migrate.s2m.yaml && kubectl -n $NS logs -f job/hope-silo-migrate
#   "=== pass OK ===" — differing buckets are expected while clients still write
kubectl -n $NS delete job hope-silo-migrate
```
Repeat pass 1 as often as needed, so the cutover pass only has to copy a small delta.

## 5. Cutover (write freeze, target < 10 min)

1. Pause Argo auto-sync. **Freeze writers** by scaling to 0 every workload that writes objects: api, stt, stt-worker, stt-batch-temporal, harness, harness-worker, checkpoint-worker, model-publisher, mlflow, loki, tempo. (Waiting for them to go: count only non-`Succeeded` pods; see the Postgres runbook §5 step 2.) Record the counts as in the Postgres runbook §5. CNPG keeps archiving WAL to `hope-minio`; a failed archive attempt during the freeze is retried and loses nothing.
2. **Pass 2, strict:** the same Job with `STRICT: "true"`. It must end `=== pass OK ===` with every bucket at `diff lines=0`.
3. **Commit C:** remove `migration/minio-side-by-side` from the overlay, then `argocd app sync <app>`. `hope-minio` now selects `hope-silo-ha`; the old StatefulSet goes to 0, and its PVC stays.
4. **Verify:**
   ```bash
   kubectl -n $NS get endpoints hope-minio                       # the 4 hope-silo-ha pod IPs
   # Through the Service name clients use, with TLS VERIFIED against the internal CA the pod mounts:
   kubectl -n $NS exec hope-silo-ha-0 -- sh -c 'export SSL_CERT_FILE=/certs/CAs/ca.crt; \
     mc alias set m https://hope-minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && \
     mc admin info m && mc ls m && mc admin user list m' | grep -E "drives online|EC:|/$"
   ```
   The silo image has no `grep`, `awk`, `sed`, `tar` or `find` (E-11 on the lab): filter on the caller's side of `kubectl exec`, never inside the pod.
   Measured on the lab (E-11, 2026-11-26): pass 1 (25 GiB, 15 buckets, 13 692 objects; 23 GiB of it `hope-models`) took 6 min 0 s; the strict pass 2 in the freeze took **29 s** (only one new object to copy, plus the diff of every bucket).
   Check: the bucket list and the users list match pass 2's output; `hope-models` quota and retention are as before (the Job prints them).
5. **Readmit writers** and run the smoke test: upload a recording, play it back, open a model artefact through MLflow. CNPG's next WAL segment lands in `s3://hope-backups/cnpg/hope-pg` on the new store, which must show `kubectl get cluster hope-pg -o jsonpath='{.status.conditions[?(@.type=="ContinuousArchiving")].status}'` = `True`.

## 6. Rollback

| When | How | Data |
|---|---|---|
| Before step 3 | Remove `data-tier-ha`'s silo part (or revert commit A). The old silo never stopped serving | Nothing lost |
| After step 3 | Re-add `migration/minio-side-by-side` and sync: `hope-minio` goes back to the old silo, which holds the state at the freeze | Objects written to the new store after cutover: mirror them back with the same Job, `OLD_URL`/`NEW_URL` swapped and `STRICT=false` |

## 7. Failover test (E-14)

```bash
# Writer/reader loop through hope-minio (any pod with mc + the CA), counting failures per second.
kubectl -n $NS delete pod hope-silo-ha-2 --grace-period=0 --force     # 1 of 4: reads AND writes continue (EC:2, write quorum 3)
# qm stop <node of hope-silo-ha-1>                                    # node power-off: the same expectation
# A SECOND node down at the same time: the store goes read-only (write quorum lost). Expected, not a defect.
kubectl -n $NS exec hope-silo-ha-0 -- sh -c 'mc admin info n --insecure | grep -E "Drives|offline"'
```
Pass (Q-5): with one node lost, there are 0 failed writes after the client retries, and healing completes when the node returns (`mc admin heal -r n --insecure` shows no pending items).

## Cleanup (after the soak; owner decision)

Old PVC `data-hope-silo-0` (300Gi, Retain) and the old `hope-silo` Service stay until the owner closes the migration. The old StatefulSet object stays at `replicas: 0`: the component never deletes it, so rollback stays possible.
