# TASK-1184 W7: lab deploy and experiment plan (L-LAB, 2026-11-20)

## Summary
- **Status:** plan only. Nothing applied, no VM changed, nothing pushed. The facts were read on 2026-11-20 from local `dev-2.3` (`ff42e8399`), deployment `task-1184-lab` (`b7ac748`) and `pve-node1`, using read-only commands.
- **Images:** do not push `dev-2.3` to GitLab yet. That push auto-promotes to dev and force-pushes the GitHub backup. Recommended: push the same commit to the GitLab `cicd` branch with `SKIP_TESTS=true`. It builds every image and does not promote.
- **Workers:** add `lab-cpu-3/4` (8c/12G) for the CPU-only phase, so dev keeps running. Bring up `lab-gpu-1/2` only in the GPU window.
- **Order:** platform prerequisites, then the lab on Profile S (E-2 to E-4), then E-11 S→M becomes the way M is installed, then the M experiments (about 7 working days). E-1 and the GPU half of E-7 run in one GPU window (1 day).
- **Next step:** owner decisions in §5. Then a W7 lane writes the lab app overlay, the Valkey Cluster component and the secret and seal scripts.

## 1. Images: how `dev-2.3` builds reach the lab

**Facts** (from `.gitlab-ci.yml`, `.gitlab/ci/{build,deploy,notify,mirror}.yml` on `dev-2.3`):
- Local `dev-2.3` is 72 commits ahead of `origin/dev-2.3` (fast-forward). None of the TASK-1184 code is on GitLab, so no CI image of it exists.
- CI pushes images to `10.10.1.110:5050`, and the clusters pull from `registry.taphuynh.dev`. The tags are `sha-<sha8>` plus a branch tag.
- Feature branches (`PIPELINE_TYPE=feature`) never build. Only `dev-*`, `staging-*` and `cicd` build.

| Option | What it triggers / touches | Cost | Verdict |
|---|---|---|---|
| **A. Push `dev-2.3` to GitLab** | A `dev` pipeline: tests off, scans on, all images built. **`promote-dev` runs automatically.** It commits the digests to deployment `main` `overlays/dev`, Argo deploys TASK-1184 to dev, and `verify-dev` runs. **`github-backup` also force-pushes to GitHub** (`4bits-vn/project-hope-v2`, branch `back-up`). | Runner time on VM 411, plus a dev rollout before the lab has verified anything. W5b's deploy order (api before stt/harness, drain BullMQ) would then apply to dev. | No. That is W7's final step (dev rollout), not its first. |
| **B. Push the same commit to the GitLab `cicd` branch** (recommended) | A `cicd` pipeline: all images built (tags `cicd-<sha8>`, `sha-<sha8>`), plus `mirror-images`. There is **no `promote-*`, no `verify-*` and no `github-backup`** (their rules are `dev`/`staging`/tag only). Send `-o ci.variable=SKIP_TESTS=true`, because gate ③ already ran locally (README §10.6a). | One pipeline on VM 411, registry space, and force-moving `cicd` (today at `5f85f55`). The header comment says "builds manual", but the rules have no `when: manual`, so expect automatic builds. | Yes. Later the dev rollout uses the same commit, so dev gets a fresh build of the code the lab verified (the dev pipeline rebuilds; it does not re-tag). |
| **C. Build off GitLab and side-load** | A temporary amd64 build VM on `pve-node1` (Mac arm64 → amd64 emulation is not realistic for the torch/CUDA images). The repo arrives by `git bundle`. Images go into a lab registry (`registry:2` on `lab-load`, a k3s `registries.yaml` mirror) or `k3s ctr images import` on each node. | About 8c/16G and 100–150 GB for hours. RAM is the scarce resource (§2) and would compete with `lab-cpu-3/4`. Digests differ from anything CI ever builds. | Fallback only, if the owner wants no GitLab push at all. |

With B or A, the lab needs a pull Secret `hope-registry-creds`. It should be a read-only deploy token that the owner creates, kept only in the lab cluster (the base overlays already expect that Secret). The lab app overlay pins every `hope-v2/*` image to the `sha-<sha8>` digests in its own `images:`. Third-party images keep profile-s's pins.

## 2. Workers (Profile M needs ≥ 4; silo, CNPG and Vault use required anti-affinity)

**Host, read-only on 2026-11-20 23:20 UTC:**
- 96 threads, 251 GiB RAM, MemAvailable 82 GiB. The 8 GiB host swap is already **full**. The sum of kvm RSS is about 182 GiB.
- Load average is about 6.5.
- `local-lvm` is at 79.3 % (371 GB free). The headroom to the 90 % stop line is about **183 GiB**.
- `medisk` is at 38 % (619 GB free, USB exFAT).
- The lab now uses 80 GiB allocated and about 39 GiB RSS. Once HOPE runs on `lab-cpu-1/2`, expect about +20 GiB more RSS.

| Option | Fit | Cost | Recommendation |
|---|---|---|---|
| **A. `lab-gpu-1/2` up, VM 200 stopped** | Fits (−64 + 48 GiB) | **Dev, Argo and the GitHub runners on VM 200 are down for the whole campaign** (about 7 days of CPU-only experiments) | **GPU experiments only** (E-1, the GPU part of E-7), in one owner window. `lab-cpu-3/4` stay up there too, giving 6 workers |
| **B. `lab-cpu-3/4` at the original 12c/24G** | +48 GiB on 82 available, with host swap full. If HOPE plus the new VMs touch all their RAM, about 12 GiB is left. OOM risk for dev, GitLab and runners | — | No |
| **B'. `lab-cpu-3/4` at 8c/12G** (VMID 622/623), 40 GB root + 40 GB data on `local-lvm` | +24 GiB RAM (about 35 GiB left under load); worst-case thin +160 GiB < 183 GiB headroom; real use about +20 GB at start; CPU overcommit already 150 vCPU / 96 threads at load ~6, fine | One clone run (`clone.sh` pattern, link-down guard) | **Yes, for every CPU-only experiment**, so dev keeps running. The lab app overlay pins silo/CNPG/Vault one-per-node across the 4 workers and keeps gateway, STT and Temporal on `lab-cpu-1/2` |

W6b's README §7 Q2 recommends Option A for the data tier. I disagree because of the cost: it takes dev down for a week, and Option B' meets the same 4-host anti-affinity. Do not relax anti-affinity (agreed with W6b).

The lab app overlay also trims capacity for the CPU-only phase:
- `lmstudio`, `vllm`, `tts`, `text` and `nlp` go to 0.
- `guardrail` and `harness` run 1 replica with lab requests.
- STT drops its GPU request and uses the synthetic engine:
  - `STT_SYNTHETIC_ASR=…`, `NODE_ENV=development`, `DEPLOYMENT_ENVIRONMENT=lab`;
  - the lab agent's spec has no VAD, denoise or diarization models (`apps/stt/README.md` §synthetic).
- This lets `check-capacity` pass on 4 workers.

## 3. Install order on the lab (namespace `hope-v2`: it is a separate cluster, so profile-m's Prometheus/KEDA URLs need no re-patch)

| # | Step | Gate before the next step |
|---|---|---|
| 0 | `lab-cpu-3/4` cloned, prepped and joined (labels `hope.arcaai/role=cpu`). Longhorn sees them | 7 nodes Ready. etcd fsync p99 baseline for the day recorded |
| 1 | Images from §1 B; Secret `hope-registry-creds` | `crictl pull` of one digest works on a worker |
| 2 | KEDA 2.21.0 (chart sha256-checked, `watchNamespace=hope-v2`) plus a lab KEDA env kustomization (pod CIDR `10.42.0.0/16`, svc `10.43.0.0/16`, API VIP `10.10.1.60` + `.61–.63`) | `keda-operator` Ready |
| 3 | cert-manager v1.21.3 → CNPG 1.30.2 (chart 0.29.2) → Barman Cloud plugin v0.16.0 (`components/cnpg/README.md` steps 1–4) | CRDs present, operators Ready |
| 4 | **Lab CA plus seal Vault** on `lab-load`, outside the cluster: Vault 1.18.3, single node, file storage, Shamir 1/1, Transit key and token, TLS leaf from a **lab-only CA** made on `lab-srv-1` | `vault status` unsealed. Transit encrypt/decrypt round-trip works |
| 5 | Namespace and Secrets. A script on `lab-srv-1` generates every value (`openssl rand`) into root-only `/root/lab-secrets/` and creates the Secrets: the base set (`hope-secrets` + `REDIS_SENTINEL_PASS`, `hope-postgres-superuser`, `hope-minio-root`, `hope-pgbackrest-s3`), `hope-valkey-auth`, and W6b's `hope-pg-superuser`, `hope-minio-ca`, `hope-silo-ha-tls`, `hope-vault-seal-transit`. ConfigMap `arcaai-internal-ca` = the lab CA public cert. **Nothing goes in git or the hub** | `check-config-refs` style check: every referenced Secret key exists |
| 6 | Lab app overlay, **S first** (`overlays/lab-multinode/hope-s` = profile-s + lab patches: images, synthetic STT, capacity trims, seal address). `kubectl apply -k` server-side. **No Argo: never dev's Argo** | All Deployments Available |
| 7 | Bootstrap Jobs: `base/db-migrate` (Prisma), `out-of-band/postgres-bootstrap.yaml`, the bucket bootstrap, Temporal schema + `HarnessTenantId` search attribute, then a lab seed (lab tenant and agent, placeholder data, no PHI) | Jobs Complete |
| 8 | Preflight: `scripts/preflight-ac9.py --profile s --namespace hope-v2 --allow-no-gpu --fsync-warn-only`; a one-stream smoke test from `lab-load` (`pnpm load:stt-concurrency`) | Preflight PASS except the fsync WARN. Smoke run gets a final transcript |
| 9 | **E-2, E-3, E-4 on S.** Then **E-11 = S → M** by the runbooks (`docs/data-tier-ha-s-to-m*.md`), switching the overlay to `hope-m` (= profile-m + the same lab patches) | Vault auto-inits on pod 0. **`hope-vault-init` is copied to `/root/lab-secrets/` at once** |
| 10 | Preflight `--profile m`, plus W6b §3 step 10 (CNPG healthy + `ContinuousArchiving`, 3 Raft voters, silo 4/4 drives, 512 shards, harness e2e) | All PASS (fsync WARN accepted per D-E0-3) |

If E-11 fails part-way, the fallback is a fresh M install (W6b README §3): delete the namespace and PVCs, then run steps 5–7 against `hope-m`. That takes about 1 h, and the failure itself is an E-11 result.

## 4. Experiment schedule

**Control metric for every run (D-E0-3):** `histogram_quantile(0.99, sum by (instance, le)(rate(etcd_disk_wal_fsync_duration_seconds_bucket[<run window>])))` for `.61–.63`. Record it with the etcd leader changes and the pve load average for that window. A run above 10 ms is flagged, as is every run on this host: the baseline is 23–25 ms idle and about 28 ms under load. The proposal is that a run with p99 above 50 ms, or with an etcd leader change it did not cause, is re-run (OD-W7-6).

**Common rollback:** every step is lab-only.
- A node comes back with `qm start` (VMIDs 610–630 only).
- A config change is reverted in the overlay and re-applied.
- Full reset: delete the namespace and PVCs, then re-run §3 steps 5–7 (about 1 h).
- **Never roll back an etcd member with a VM snapshot.**

### CPU-only windows (dev keeps running; nothing outside the lab stops)

| Exp | Profile | Est. duration | What is stopped/broken (lab only) | Rollback | Notes |
|---|---|---|---|---|---|
| E-2 writer | S | 3 h | nothing; 100/200/300 synthetic streams × 3 writer variants | reset writer setting | Whether the variants are settings rather than builds is **UNVERIFIED**. If they are builds, it needs one extra lab image (§1 B, another commit) |
| E-3 durability | S | 2 h | nothing; `appendfsync always` vs `everysec` + `WAITAOF local` at 100 streams | restore the Valkey config | Decides Profile S's level |
| E-4 Redis kill | S | 2 h | Valkey pod: `kill -9` ×5, pod delete ×5, 50 sessions | pod restarts by itself | AC-3: 0 acked frames lost |
| E-11 S→M | S→M | 1 day | downtime per store, as each runbook states | the runbooks' own rollbacks; else a fresh M install | Downtime, data kept, runbook defects |
| E-5 gateway roll | M | 2 h | `rollout restart` of the gateway ×5, 20–50 sessions; **plus the caveat #90 check (orchestrator, 2026-11-23)**: throughout the rollouts a steady stream of creating POSTs through Traefik (`POST admin/consultation-context-schemas`, one unique slug each), and one gateway pod force-killed (`kubectl delete pod --grace-period=0 --force`) while those POSTs are in flight; afterwards rows per slug are counted. Any slug with more than 1 row means Traefik's `hope-api-retry` replayed a request that had already reached a pod, so the guide must scope the middleware (WS upgrade / GET routes only) and it is fixed before close-out. Test rows are deleted through the API after counting | none needed | AC-2 |
| E-6 Sentinel failover | M | 3 h | primary pod kill ×5; `qm stop` of the primary's worker ×3 | `qm start`; Sentinel re-forms | AC-4; sets T_fo |
| E-7 (CPU part) | M | 2 h | `qm stop` of `lab-cpu-1` or `-2` with live sessions | `qm start` | AC-8 for the gateway and synthetic STT. Hard stop shows the D-E0-2 VIP effect only when a **server** stops; workers are not VIP holders |
| E-8 partition | M | 2 h | Chaos Mesh NetworkChaos gateway↔Valkey, 30 s / 2 min / 5 min | delete the chaos object | AC-6 |
| E-9 autoscale | M | 3 h | ramp 0→100→0, KEDA on | none needed | AC-7 (gateway and synthetic STT) |
| E-10 over capacity | M | 1 h | N+1 sessions against a lab cap | none needed | AC-5 |
| E-12 disk latency | M | 3 h | Chaos Mesh IOChaos (latency) on the Valkey and CNPG volumes | delete the chaos object | etcd part: observational (fsync vs elections across all runs). **No host-level noisy neighbour on the shared NVMe** (OD-W7-7) |
| E-13 Valkey Cluster | M (lab) | 1 day | a lab-only 3+3 Valkey Cluster StatefulSet (new `overlays/lab-multinode/valkey-cluster`); clients switched to `REDIS_MODE=cluster`; full stack; primary kill ×5 | clients back to Sentinel config; delete the Cluster | 0 CROSSSLOT; AC-4 on Cluster. It also measures the README §8.3 unknowns (MOVED during `XREADGROUP BLOCK`, consumer groups across a slot migration) and the hub's per-slot `XREAD` poll |
| E-14 data-tier HA | M | 1 day | in turn, for CNPG, Vault and silo: primary or leader pod kill, then `qm stop` of its worker | `qm start`; operators rejoin | Needs the 4 workers from §2 B'. RPO, failover time, client errors, session impact |
| E-15 Longhorn | M | 3 h | fio etcd-style test plus XADD path on `longhorn-replicated` vs `local-strict`; `qm stop` of a Longhorn replica node | `qm start` | overhead and reattach time |

That is about 7 working days in total. E-11 sits between the S and M groups.

### GPU window (owner-scheduled; README §6.1 window procedure)

| Exp | Est. duration | What is stopped | Rollback |
|---|---|---|---|
| Window open/close | 2 h total | VM 200 (dev k3s, Argo-managed apps, **the GitHub Actions runners**); Argo dev auto-sync paused; `hostpci0/1` moved to `lab-gpu-1/2` (config backed up) | §6.1 steps 7–8: GPUs back on VM 200, VM 200 started, Argo re-synced, post-reboot health check |
| E-1 calibration sweep (OD-32 method) | 4–5 h | nothing more | none needed |
| E-7 (GPU part) | 1 h | `qm stop lab-gpu-1` with live sessions, so STT hands off to `gpu-2` | `qm start` |

- E-1 runs 16/32/64/100/130 streams per engine on both GPU nodes, and publishes AC-11 and the knee as a method, not a production number.
- E-1 needs the model named and approved by the owner (§9.2).
- The whole window is about 1 day. The GPU data disks go on `medisk` if `local-lvm` would pass 90 % (check on the day).

## 5. Owner decisions needed (recommendation first)

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| OD-W7-1 | How images are built | Push the `dev-2.3` tip to the GitLab **`cicd`** branch with `SKIP_TESTS=true`. It builds and does not promote | Push `dev-2.3` itself (= dev rollout + GitHub backup force-push now); or an off-GitLab build VM |
| OD-W7-2 | Lab pull credential | You create a read-only GitLab deploy token. It lives only as `hope-registry-creds` in the lab cluster | — |
| OD-W7-3 | Workers for the CPU-only phase | Add `lab-cpu-3/4` (VMID 622/623, 8c/12G, 40 + 40 GB on `local-lvm`) | Both GPU VMs up with VM 200 stopped for about 7 days |
| OD-W7-4 | Path to Profile M | Install S first, run E-2..E-4, then E-11 migrates to M | Fresh M install now; E-11 later as its own teardown and reinstall |
| OD-W7-5 | Lab trust and seal | A lab-only CA and a stand-in Transit seal Vault on `lab-load`. Never the dev CA key (VM 402) | Reuse the dev internal CA |
| OD-W7-6 | Re-run rule beyond D-E0-3 | Re-run a result whose window has etcd fsync p99 > 50 ms or an unrelated leader change | Flag only |
| OD-W7-7 | E-12 scope | IOChaos inside the lab only. No host-level noisy neighbour on the NVMe that dev and GitLab share | A fio noisy-neighbour VM on `local-lvm` |
| OD-W7-8 | D-E0-2 (still open) | Before E-6/E-7, set the kube-vip lease to 5/3/1 on the lab and re-measure hard-stop VIP failover | Keep 15/10/2 and record a 20 s VIP RTO |
| OD-W7-9 | GPU window | One day you choose, with the model for E-1 named, and acceptance that dev and the GitHub runners are down for it | Two half-day windows |
| OD-W7-10 | Lab capacity trims | `lmstudio`, `vllm`, `tts`, `text` and `nlp` at 0 in the CPU phase (they are not on the realtime audio path) | Keep them at 1 with small requests (needs more RAM than the host has free) |
| OD-W7-14 (2026-11-21, E-4, pending) | AC-3 failed in the lab (`E-4-redis-kill-profile-s.md`) | Treat E-4 §6.1 (SDK sends before the resume handshake; ack tracker jumps a seq hole), §6.2 (gateway cache client stops reconnecting) and §6.3 (refresh-ticket throttled) as W2 defects blocking AC-3; fix in hope-v2 with unit tests, then re-run E-4 unchanged. E-11 proceeds meanwhile | Accept AC-3 for clients that send nothing before `resumed` (not recommended) |
| OD-W7-35 (2026-11-22, owner; confirmed to L-LAB in session) | Lab SILO was full (`XMinioStorageFull`) | Delete the four lab-run prefixes through MinIO (done: ~33 GB freed, E-18 §10). Standing rule: "you must cleanup disk after finished each experiments. do not touch the mounted external disk/directory": after each run, once its evidence is committed, delete that run's lab-run recording/audio prefixes (`w7/silo-clean.sh`) and report the size freed; never `/mnt/medish` or `hope-models` | — |
| OD-W7-36 (2026-11-22, owner "Prune CI runner + fstrim (Recommended)"; confirmed to L-LAB in session as a one-time exception to its VM scope) | local-lvm 87.4 %, held by non-lab VMs, before E-11 / Profile M | Only after pipeline 1759 (cicd c1a0c3b07) and lab-image-sync have finished, never during a CI job: in VM 411 `docker builder prune -af --filter until=24h` and `docker image prune -af --filter until=24h` (no volumes, no runner config); then `fstrim -av` in VMs 410, 411, 402 (as OD-W7-31). Nothing deleted in VM 200/402; `/mnt/medish` untouched. Report local-lvm % and 411 `docker system df` before/after; under ~3 points gained → stop before E-11 | **Carried out 2026-11-22 as the owner's direct runner change, not `ci-prune.sh` (never run).** Owner to L-LAB: "check and cleanup runner vms, do not destroy recent base images and built images", then "lower minFreeSpace to 20GB in the runner buildkit config". 16:35–16:47 UTC (`w7/runner-clean.sh`, deployment 4ec0f63), VM 411 only: `buildctl prune --keep-duration 168h` 0 B, journald vacuum 0 B, `fstrim -v /` 58 GiB; local-lvm 87.45 → 84.28 % (+3.17 pts), vm-411-disk-1 98.57 → 76.86 %; guest / 187G used / 47G free (81 %) before and after; `docker system df` Images 64 / 23.32GB before and after (no image removed). Then builder `buildx_buildkit_cibuilder-r20` GC `minFreeSpace` 49GB → 20GB (in-container `buildkitd.toml`, backup `.bak-20261122`), restarted 17:00:43 UTC between jobs, cache kept; verified "Minimum free space: 21.47GB". Cause of 1760's cold build-stt: 46G free < 49GB floor → GC evicted the cache every build; retried build-stt (job 34540) then took 14.5 min. No fstrim in 410/402. `.gitlab/ci/templates.yml` still 49GB (owner: leave it) |
| OD-W7-36b/c (2026-11-22, orchestrator, lab-only) | KEDA operator crash-loops; E-2 > 150 would OOM 512 MB Valkey | (b) fix keda-operator (root cause of the ScaledObject cache-sync timeout) and apply `components/realtime-autoscaling` ScaledObjects in the lab when E-9 comes up; record the fix as a finding. (c) for E-2 only: Valkey maxmemory 1 GB, container limit 1.5 Gi, memory per stream count to the knee, then restore 512 MB | — |
| OD-W7-37 (2026-11-23, owner via orchestrator; Traefik half, lab-only config) | E-18 node: WS upgrades sat 30 s per attempt on the powered-off gateway pod (Traefik default dial timeout); sessions offline ~64 s, past the SDK's 30 s replay ring (`E-18-inference-serving-failover.md` §11.7) | ServersTransport `hope-api-dial` (`forwardingTimeouts.dialTimeout: 3s`) + hope-api Service annotation (deployment `task-1184-w8c` e625657); SDK half (`sttStreaming.clientConnectTimeoutMs`, OD-W7-38 ack-paced replay) is lane W8 E2, not yet built | **Applied 2026-11-22T21:04:30Z.** Lab branch: merge 97094b0 + lab-app patch f67e514 (annotation `hope-v2-hope-api-dial@kubernetescrd`: the lab namespace is `hope-v2`, base's `hope-v2-dev-…` name does not exist there). Applied imperatively (`kubectl apply` of the rendered ServersTransport + `kubectl annotate` on svc/hope-api), no rollout. Verified: Traefik logs since 21:04Z have 6 ERR lines, all the pre-existing hope-minio one (caveat #87), closed 21:37Z, none for hope-api or `hope-api-dial`; through Traefik (`api.hope.invalid`) a 1-session `e4-probe-e1` WS run connected, sent 251 frames and finished with no close (21:05:53–21:06:23Z; 0 finals in the 20 s run); `POST auth/login` 200; `GET notifications/stream/me` 200 `text/event-stream`, held 60 s with 8 frames and no server close (21:09:51Z). The 3 s dial bound itself is exercised only by the next node repeat |
| OD-W7-39 (2026-11-23, owner via orchestrator: "Traefik retry + 60 s ring (Recommended)"; Traefik half, lab-only config) | E-18 node on build 1763: 15 of 31 frozen sessions kept picking the dead gateway pod (each pick a 3 s dial failure) until its endpoint went not-ready at ~+45 s, past the SDK's 30 s ring; 2509 acked frames lost (`E-18-inference-serving-failover.md` §12) | Middleware `hope-api-retry` (`retry.attempts: 3`, `initialInterval: 100ms`) + hope-api Ingress annotation `router.middlewares` (deployment `task-1184-w8c` 6690b56); SDK half (default replay ring 30 s → 60 s, vox and vox-node) and the caveat #89 fix are lane W8 E4, not yet built | **Applied 2026-11-23T01:07:22Z.** Lab branch: merge 925dcb7 + lab-app patch 3528058 (annotation `hope-v2-hope-api-retry@kubernetescrd`, lab namespace `hope-v2`). Applied imperatively (`kubectl apply` of the Middleware + `kubectl annotate ingress hope-api`), no rollout; Traefik 3.6.9. Verified through Traefik (`api.hope.invalid`): Traefik logs since 01:07Z have 0 ERR/WRN lines (no `middleware not found`); a 1-session `e4-probe-e2` WS run connected once, sent 251 frames, maxAck 251, 6 finals, no close (01:08:18–01:08:49Z); `POST auth/login` 200; `GET notifications/stream/me` 200 `text/event-stream`, held 60 s, 6 frames, no server close (01:10:17Z); one `POST admin/consultation-context-schemas` (201, 0.02 s) gave exactly 1 row for its slug, then deleted via the API (caveat #90 on what this does not prove). A dial to a stopped backend being retried was NOT tested (needs a dead pod in the endpoints); the next node repeat exercises it |
| OD-W7-41 (2026-11-23, owner via orchestrator: "Traefik active health check"; lab prototype) | E-18 node on b1767 (§14): resume p95 31.5 s because Traefik keeps the dead gateway pod in its pool until the endpoint goes (~+48..+60 s) and each pick costs a 3 s dial, on both reconnect legs | **Active health check is not possible on Traefik 3.6.9 for a ClusterIP Service backend**: the CRD provider rejects it (`kubernetes_http.go` `loadServers`: "healthCheck allowed only for ExternalName services") and drops the whole route; reproduced in the lab (hc-active.hope.invalid → 404, ERR logged). Prototyped instead: IngressRoute `hope-api` with `passiveHealthCheck` (failureWindow 10s, maxFailedAttempts 1) + middleware `hope-api-retry` + serversTransport `hope-api-dial` (`w7/e18/hope-api-ingressroute.yaml`); the hope-api Ingress is deleted (copy at lab-srv-1 `/root/lab-ingress-hope-api.pre-odw741.yaml`). Traefik JSON access log on (`w7/e18/traefik-accesslog.yaml`, HelmChartConfig; RequestPath and headers dropped because the WS URL carries the stream ticket; stdout, so kubelet rotation bounds it) | **Applied 2026-11-23** (access log 05:26:49Z, IngressRoute 05:28:51Z). Traefik moved from lab-cpu-2 to lab-srv-3 on the access-log rollout. Verified through Traefik: 0 ERR/WRN since 05:28:40Z; 1-session WS run 251/251 acked, 6 finals, no close; login 200; one create → 1 row (deleted via API); SSE 60 s, 6 lines, no server close. Eviction: a container kill is not a valid test (the kubelet marks the pod not-ready at once, no request failed); a silent 25 s iptables DROP from Traefik to one gateway pod showed the passive check working: ~8 requests in the first ~3.4 s paid one 3 s dial then succeeded on the other pod, the blocked pod then got no request for the 10 s window, was re-probed at +13.6 s (8 more slow requests) and excluded again; one request on an already-open keep-alive connection to the blocked pod hung to the client's 15 s timeout (dial timeout does not cover it). Evidence `E-18-raw/odw741-healthcheck/` |
| OD-W7-43 (2026-11-23, owner: "Scope it to STT reconnect paths (Recommended)"; orchestrator within scope: WS upgrade path only) | caveat #94: Traefik's passive health check counts any status ≥ 500, so on the whole hope-api route one downstream 503 black-holed the API for 10 s | IngressRoute `hope-api` with two routes: `PathPrefix(/ws/stt/stream)` (priority 100) with `passiveHealthCheck {10s, 1}`, and `Host(api.hope.invalid)` (priority 10) without; both with `hope-api-retry` + `hope-api-dial` (deployment ebe6307 `w7/e18/hope-api-ingressroute-v2.yaml`). The two routes get separate Traefik services, so separate health state | **Applied 2026-11-23T07:29:55Z**, the Ingress deleted. Verified (E-18 §17): REST 5xx storm, no ejection; ticket store down, refresh blocks then 404 briefly, no 5xx, no ejection; dead pod, the WS route never picks it; WS/SSE/login/create OK; node repeat b1767s p95 22.1 s, 0 loss, 0 duplicates, 0 black-holing under 345 × 503 |

## 6. Not verified
- Whether E-2's writer variants switch by setting or need a build.
- Whether the `cicd` branch is protected or used by someone else.
- That `pnpm load:stt-concurrency` runs from `lab-load` against the synthetic engine without changes.
- The W6b README §8 items: CNPG `dataDurability` in replica mode, the `cnpg.io/instanceRole` label, the Temporal image env, and `mc` in the silo image. E-11 and E-14 are their first run.

## 7. Added 2026-11-21 (owner requirement, README §6.2): E-16 to E-18

| Exp | Where it runs | Method | Pass |
|---|---|---|---|
| E-16 monitoring under scale | folded into E-5..E-9 and E-14 | Before each run: gateway, STT, harness-worker and the data tier at N ≥ 2. During it: every replica `up` per pod in the platform Prometheus (`job="kubernetes-pods"`), per-pod series on the dashboards, and the matching alert fires within its `for:` and resolves (`SttAudioAckDurabilityUnmet`, `ValkeyFailoverOccurred` / `ValkeyReplicaLagHigh`, sessions, ingest/relay lag, CNPG writes blocked) | every induced failure has its alert, firing and resolving; no replica missing from the scrape |
| E-17 queue fault tolerance | after E-11 (M) | BullMQ workers ×N under steady load: kill a worker mid-job, kill the Valkey primary, scale out/in. Batch STT on Temporal (`stt.batch.engine=temporal`): kill the batch worker mid-activity, scale on backlog with the KEDA Temporal scaler | 0 lost jobs, side effects once, stalled jobs reclaimed, chunk-level resume (W5), linear drain |
| E-18 inference serving scale-out/failover | after E-11 (M), with E-7 | gateway ×N behind Traefik, synthetic STT ×N, guardrail and harness ×2. Kill a gateway pod, an STT pod, and the node under them, with live sessions plus batch load | spread even; sessions resumed, not dropped; 0 acked audio lost; no duplicate or missing finals; errors and latency during failover recorded; fleet caps hold |

## 8. Added 2026-11-23 (OD-W7-42, owner: "yes, add those checks as new dedicated experiments. no need to check the quality of generated transcript or text (since it depends on model quality)"): E-19, E-20

Both follow OD-W7-32 in full: setup, reproducible procedure, process, results with NOT CAPTURED, analysis, findings → guide,
caveats. **No content, WER or text-quality comparison.** A run fails on any gap, duplicate, silent truncation or duplicated
side effect. Order: E-18b → E-19 → E-20 → E-5 → E-10 → E-8 → E-9 → E-16 → E-17 → E-2+W9 → E-11 → Profile M.

| Exp | Where it runs | Method | Pass |
|---|---|---|---|
| E-19 client-side transcript integrity across connection drop/restore | Profile S, build 1767 + IngressRoute (passive HC) | **Probe** `e4-probe-e7` (vox-node fe8ecaebc + logging): every partial AND final as the client sees it (`seq`, `isFinal`, `utteranceIndex`, `resultType`, startTime/endTime, receive time), every resume (`lastSeq` sent, first replayed seq), every SDK close/error, and `finalize` start/end. Deterministic audio (speech-0.wav, fixed offsets per session) so a run is comparable to its **baseline**: the same N sessions and offsets with no fault. **Faults** (one per run, ~N = 16–24 sessions, 180 s audio): (a) client network drop on lab-load (iptables DROP to the Traefik VIP for 2 s, 10 s, 30 s, at random times chosen to land mid-utterance and once during `finalize`); (b) client socket kill (probe closes its own socket, abnormal, mid-utterance); (c) gateway pod force-delete; (d) STT pod force-delete; (e) node loss (`qm stop` lab-cpu-4); (f) Redis kill (`kill -9` valkey). Trim off for the run; verify.py on audio as in E-18 | per session, as the client sees it: transcript `seq` contiguous across partials and finals (no gaps after a resume: replay covers `lastSeq+1..`), no duplicate seq, no duplicate final per `utteranceIndex`; every `utteranceIndex` that had a partial gets exactly one final; final count and the set of utterance indices equal the baseline's (same audio); nothing after the session's last final or after the stop/close; acked_missing 0 |
| E-20 client-side text-generation integrity across connection drop/restore | Profile S, LM Studio ×1 (lab-gpu-1), text ×2 | **Driver** (new, lab-load or lab-srv-1): `POST /api/v1/text-generations/generate` through Traefik, streaming (`stream: true`, SSE) and non-streaming, C = 2–4, a fixed deterministic prompt and max tokens, one logical request id per request. It logs per request: status, every SSE event type and its order, the terminal/done event and finish reason, bytes, timing; and for a dropped stream whether a resume is possible (`Last-Event-ID` honoured or not) or a client retry is needed. **Side effects:** count, per logical request, the rows/records the platform writes (token usage / inference-attempt records, any job), before/after. **Faults** (one per run): client drop mid-stream (socket kill, and iptables DROP on the driver host for 2/10/30 s); gateway pod kill; text pod kill; LM Studio restart; node loss | every request in flight at the fault ends as EITHER a complete response (streamed: terminal event with a finish reason; non-streamed: a full body) OR an explicit error (HTTP status or SSE error event); NEVER a silently truncated stream; exactly one set of side effects per logical request (closes caveat #90: Traefik retry vs a POST that reached a pod); resume-vs-retry behaviour documented |

**Capacity on 2026-11-21.**
- Workers have about 66 GiB allocatable, and HOPE requests use about 15.6 GiB. Guardrail ×2 plus harness and harness-worker ×2 add about 3 GiB.
- lab-cpu-3 (12 GB) is already at 173 % of its memory limits, so the ×2 replicas spread with preferred anti-affinity.
- The host has 46 GB available.
- **local-lvm is at 85.3 %, against the 88 % stop rule:** no model weights are published into the in-cluster silo before more headroom exists.

**Text, NLP, TTS and vLLM in the CPU phase (OD-W7-10 gap).** Proposal:
- **text:** this can be covered on CPU. The service is a stateless proxy, so ×2 failover only needs a backend. Run a tiny CPU LLM behind an OpenAI-compatible server in the lab namespace, as a SYSTEM self-hosted `openai-compatible` connection (configuration in the DB, not code). This needs the owner to name the model (§9.2). Suggestion: a ~0.5B instruct model, GGUF Q4, about 0.4 GB, stored outside the silo.
- **nlp and tts:** both are CPU-capable, but they need model weights published into `hope-models`. That costs local-lvm space the lab does not have now. Move them to the GPU day, unless the owner approves putting a models volume on `medisk`.
- **vllm:** CUDA only, so the GPU day (×2, one per GPU, E-18).

## 8. GPU sharing decisions (2026-11-21)
- **OD-W7-11a:** LM Studio serves `gemma-4-e2b` on GPU, time-sliced like dev. Both GPU nodes are labelled `nvidia.com/device-plugin.config=ts-4`, giving 4 units each. LM Studio, with dev's 4-unit request, is pinned to lab-gpu-1. E-1 runs with LM Studio at 0; E-18 runs with everything active.
- **OD-W7-11b:** for E-18 only, lab-gpu-1 is labelled `ts-8`, so a vLLM replica fits beside LM Studio and vLLM ×2 runs one per GPU. It goes back to `ts-4` afterwards. E-18's file records both label changes with timestamps.
