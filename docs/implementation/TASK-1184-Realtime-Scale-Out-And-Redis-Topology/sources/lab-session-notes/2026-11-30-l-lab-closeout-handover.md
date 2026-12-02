# L-LAB close-out hand-over (TASK-1184) — 2026-11-30

From: L-LAB session. Part A is docs, committed to the branches below and not pushed. Part B is a read-only inventory, taken 2026-11-30 00:20–00:40Z on pve-node1: nothing was stopped, deleted or moved.

## A. Documentation (branches to merge, nothing pushed)
| Repo | Worktree | Branch (base) | Commits |
|---|---|---|---|
| hope-v2-deployment | `~/Desktop/igglo/ARCAAI/hope-v2-deployment-task-1184-labdocs` | `task-1184-labdocs` (off main `ab228c4`) | `2829c1b` moves, `f69c55f` READMEs, `0dcce1c` e17 analysis scripts. **Tip `0dcce1c`** |
| hope-v2 | `~/Desktop/igglo/ARCAAI/hope-v2-task-1184-labdocs` | `task-1184-labdocs` (off dev-2.3 `2f35c92aa`) | **`88e35bc96`** |

- **Moves** (`git mv`, history kept), 77 renames:
  - the loose `w7/*.sh|*.py|*.yaml`, `w7/chains/*` and `e0/*` now sit in `w7/{a7,a9,e0,e1,e2,e3,e4,e5,e7,e8,e9,e9stt,e10,e11,e16,e18,w8,lms}/`;
  - the existing folders e2d, e4-probe, e6, e9g, e12–e15, e17, e19, e20, thp and w9 stay where they were;
  - the shared helpers stay in `w7/` (deploy-build, ci-prune, quiet, lvmguard, silo-clean, resources-*, hope-prom, etcd-control, first-load, err79*, loadgen/audio makers, …).
  - 8 tracked `__pycache__/*.pyc` files were removed, and `lab-multinode/.gitignore` added.
- **Path references:**
  - `w7/PATH-MAP.md` maps old → new for all 77 moves, and a LAB-DRIFT.log line points to it; the LAB-DRIFT entries keep their text.
  - The only repo references to moved paths, all fixed: `docs/lab-multinode.md` (deployment), and `E-0-lab-baseline.md` and `W7-OD-W7-8-kube-vip-lease.md` (hope-v2).
  - Every `w7/…` path cited in the new READMEs was checked to exist.
- **READMEs:**
  - **33 folders.** All 31 `w7/<exp>/` folders (e18's rewritten) and `bootstrap/pve`, `bootstrap/guest`. Each follows the asked structure: tests and pass bars, Files table (purpose, inputs and env, runs on), run order with approvals and disk gate, outputs and the hope-v2 landing place, cleanup and restore, Runs, D-n bugs and deviations.
  - **Top-level `lab-multinode/README.md`:**
    - the index table (experiment → folder → result doc → raw dir);
    - topology and VMIDs, the access path, shared helpers;
    - the lab-wide rules: 86.5 % gate, 88 % stop, never `/mnt/medish`, the medisk storage or `hope-models`.
- **hope-v2:**
  - `results/lab-experiments-index.md`: 31 rows, each with result doc, raw dir, deployment folder, and every run with date and verdict.
  - A `## Scripts and how to reproduce` section appended to 34 result docs. The diffs are append-only, except the two path fixes.
- **Gitleaks:**
  - both staged diffs: `no leaks found`;
  - all 30 new or edited files, checked by the writers: clean;
  - a full `gitleaks dir` of `lab-multinode/` shows **2 pre-existing false positives**, in files this branch did not change: `bootstrap/guest/lab-secrets.sh:63` (a URL built from `$PG_HOPE`) and `w7/LAB-DRIFT.log:115` (an image digest).
- **Gaps the writers recorded as "not recorded" (not fixed):**
  - per-step approval wording for E-0…E-4, E-10 and W8;
  - E-2 and E-4 original-run command lines;
  - helpers `e4chain8.sh` calls but that are not in the repo (`e4prep7.sh`, `e4clean.sh`, `e4apirestart.sh`, `e4post.sh`, `e4restore2.sh`);
  - `e14-analyse.py`, which is only in `E-14-raw/`;
  - E-12's fio-calibration VM, where LAB-DRIFT and the doc disagree;
  - E-15 D-9 (`wait $pid1 $pid2`), not applied in `e15chain-r3.sh`.
- **e9g is the GATED STT latency trigger** (E-9-stt-autoscale §9–10), not a gateway variant. The index says so.

## B. Inventory for the destructive step (read-only)

### B(a) VMs and containers on pve-node1 (single node)
**Created for TASK-1184 (the delete list): 10 VMs, all running, 0 snapshots, 0 backups.**

| VMID | Name | RAM / vCPU | Disks (storage:volume, size) | Notes |
|---|---|---|---|---|
| 610 | lab-srv-1 | 8 G / 4 | local-lvm:vm-610-disk-0 64G (root), vm-610-disk-1 efi 4M | k3s server (cluster-init) |
| 611 | lab-srv-2 | 8 G / 4 | local-lvm:vm-611-disk-0 64G, vm-611-disk-1 efi | k3s server |
| 612 | lab-srv-3 | 8 G / 4 | local-lvm:vm-612-disk-0 64G, vm-612-disk-1 efi | k3s server |
| 620 | lab-cpu-1 | 24 G / 12 | local-lvm:vm-620-disk-1 64G, vm-620-disk-2 150G (/data), vm-620-disk-0 efi; **medisk:620/vm-620-disk-0.raw 40G** (`/data-medisk`) | agent; e15 systemd drop-in |
| 621 | lab-cpu-2 | 24 G / 12 | local-lvm:vm-621-disk-1 64G, vm-621-disk-2 150G, efi; **medisk:621/vm-621-disk-0.raw 60G** | agent |
| 622 | lab-cpu-3 | 12 G / 8 | local-lvm:vm-622-disk-1 64G, vm-622-disk-2 40G, efi; **medisk:622/vm-622-disk-0.raw 40G** | agent |
| 623 | lab-cpu-4 | 12 G / 8 | local-lvm:vm-623-disk-1 64G, vm-623-disk-2 40G, efi; **medisk:623/vm-623-disk-0.raw 40G** | agent |
| 624 | lab-gpu-1 | 24 G / 12 | **medisk:624/vm-624-disk-1.raw 64G**, vm-624-disk-0.raw efi 528K | `hostpci0 0000:4f:00,pcie=1` (from VM 200), `virtiofs0: lab-hf` |
| 625 | lab-gpu-2 | 24 G / 12 | **medisk:625/vm-625-disk-1.raw 64G**, vm-625-disk-0.raw efi | `hostpci0 0000:d5:00,pcie=1` (from VM 200), `virtiofs0: lab-hf` |
| 630 | lab-load | 8 G / 4 | **medisk:630/vm-630-disk-1.raw 64G** (root), **vm-630-disk-2.raw 100G** (lab registry `/srv/lab-registry`), vm-630-disk-0.raw efi | load generator, lab registry 10.10.1.80:5000, seal Vault |

**Host items created for the lab (remove at teardown, runbook `docs/lab-multinode.md` §7 step 3):**
- Directory mapping `lab-hf`: `pvesh` `/cluster/mapping/dir/lab-hf` → `/mnt/lab-hf-ro`, with the description "TASK-1184 E-1 … remove at lab teardown".
- The read-only bind mount `/mnt/lab-hf-ro`. It is the same device as `/mnt/medish` (/dev/sda2, exfat), so **umount it only; never delete its content** (the HF cache on medisk).
- **pve-node1 `/root`:** 398 entries, 473 MB of lab scripts, logs and `deploy-sha-*` dirs, plus `/root/vm200.conf.before-task1184-gpu-2026-11-21` (keep until VM 200 is restored). There is also an older `/root/200.conf.bak-20260901-130244` that is not from the lab.

**EXISTED BEFORE THE LAB: never in the delete list.**

| VMID | Name | State | Note |
|---|---|---|---|
| 200 | ubuntu-live-gpu | **stopped** (since 2026-11-21 03:23Z, OD-W7-9a) | dev k3s `hope-v2-dev`, the "gpu-vm" (B(b)) |
| 201 | rb | running | |
| 400 | master | running | backup `local:backup/vzdump-qemu-400-2026_03_24…` (10.2 GB) |
| 402 | minio | running | |
| 410 | gitlab | running | |
| 411 | gitlab-runner | running | trimmed with `fstrim -v /` during the lab (data kept) |
| 420 / 421 | redis-01 / redis-02 | running | legacy |
| 500 / 501 / 502 | database-00/01/02 | running | legacy |
| 901 | ubuntu-live-gpu | stopped, **template** | also lists `hostpci0 4f:00` + `hostpci1 d5:00` (template only, never started) |
| 902 | ubuntu-live-template-2 | stopped, template | source the lab VMs were cloned from (`base-902-disk-1`) |
| 903 | alpine-3.23-template | stopped, template | |
| CT 101 / 102 | cloudflared / cloudflared-rb | running | |

- **Backups on `local`:** vzdump of VM 200 (2026-03-21, 37.0 GB) and VM 400. Neither is from the lab; keep both.
- **Unused disk:** VM 200 has `unused0: local-lvm:vm-200-disk-0` (0 GiB, pre-existing). Leave it.

### B(b) "gpu-vm" = VM 200 `ubuntu-live-gpu` (dev k3s, namespace `hope-v2-dev`)
- **Original config** (saved on the host as `/root/vm200.conf.before-task1184-gpu-2026-11-21`; the repo copy is hope-v2 `results/W7-raw/vm200.conf.before-task1184-gpu-2026-11-21.txt`):
  - q35/OVMF, 48 cores (host CPU, NUMA), 64 GiB RAM (balloon 0);
  - `virtio0` local-lvm:vm-200-disk-1 96G (root, 52.9 % used);
  - `virtio1` local-lvm:vm-200-disk-2 500G (99.97 % allocated);
  - `efidisk0` vm-200-disk-3;
  - net0 on vmbr1; onboot 1;
  - **`hostpci0: 0000:4f:00,pcie=1` and `hostpci1: 0000:d5:00,pcie=1`.**
- **Today `diff` saved-vs-live = exactly those two `hostpci` lines** (removed). Nothing else changed.
- **The GPUs now:** both are RTX 2000 Ada (10de:28b0). `4f:00` → VM 624 lab-gpu-1, `d5:00` → VM 625 lab-gpu-2. The host driver is `vfio-pci` for both.

### B(c) Restore plan for VM 200 / hope-v2-dev
1. Destroy (or at least stop) 624 and 625 first: a GPU can be attached to only one running VM.
2. `qm set 200 --hostpci0 0000:4f:00,pcie=1 --hostpci1 0000:d5:00,pcie=1`. `diff` the live config against `/root/vm200.conf.before-task1184-gpu-2026-11-21`: there must be no difference.
3. `qm start 200`. In the guest, `nvidia-smi` must show 2 cards.
4. **On VM 200, as root:** `bash devstop-restore-2026-11-21.sh` (hope-v2 `results/`). It reads `/home/dell/backups/task-1184-devstop-20261121T0143Z/state-before/` and puts back, in order:
   - the StatefulSet replicas (postgres, redis, vault, silo, qdrant);
   - the DaemonSet nodeSelectors;
   - the Deployment replicas;
   - the CronJob suspend flags.
   - A DB restore is needed only if a volume is damaged (§9.1a pg_restore; the dumps are in the same backup dir, with an off-host copy on medisk).
5. Re-enable Argo CD auto-sync on Application `hope-v2-dev` (automated, prune=true, as the runbook §212 states), then check the API health and a login.

**What Argo will deploy:**
- `hope-v2-dev` → `overlays/dev` on the `main` of GitLab origin. Origin/main is `f096dbe` (2026-11-25, "promote(dev): dev-ddb319a7 from pipeline #1201").
- **Local deployment `main` is 370 commits ahead of origin/main and unpushed** (520 files, +27 638 / −1 093). Most of that is lab-multinode.
- **Dev-affecting changes in those commits:**
  - `overlays/dev/kustomization.yaml`: hope-api moves from Ingress to a **Traefik IngressRoute** (OD-W7-41/43), the `hope-vllm` patch is dropped, and hope-stt gets the `loads-models` labels (TASK-1188);
  - `base/`: `vllm.yaml` is removed (hope-vllm retired, TASK-1188); stt, stt-worker, nlp and tts changes; the Prometheus rules;
  - new components (redis-ha, realtime-autoscaling, realtime-drain, realtime-observability, gpu-sharing). Each takes effect only where an overlay lists it.
  - **The dev image pins are identical** on origin/main and main: the same 22 pins, the dev-ddb319a7 era. No image changes.
- **Restore needs nothing pushed.** With auto-sync on, Argo applies origin/main `f096dbe`: the manifests dev ran before, plus the 2026-11-21…25 commits that landed while Argo was off.
- **If deployment main is pushed first,** Argo with prune=true will apply the 370 commits. That includes **deleting hope-vllm** and replacing the api Ingress with an IngressRoute.
- **Recommendation:** restore on origin/main as it is, check dev is healthy, then push main as its own deliberate, reviewed step.
- **The owner has now said "Push both to GitLab"** (relayed 2026-11-30). The order matters:
  - **If the push lands before step 5** (auto-sync on), Argo deploys main's manifests, not f096dbe's:
    - hope-vllm Deployment pruned, since `base/vllm.yaml` is removed (TASK-1188);
    - hope-api Ingress → Traefik IngressRoute;
    - the stt `loads-models` labels;
    - the new Prometheus rules.
    - The image pins are unchanged.
    - So after the push, check that the dev overlay on main is what dev should run, with `kustomize build deployment/k8s/overlays/dev` against main and a diff against the live cluster, before re-enabling auto-sync.
  - **Safer order:** devstop-restore, then auto-sync on the current origin/main, check health, then push, then let Argo roll main.
  - **Either way:** keep auto-sync off while `devstop-restore-2026-11-21.sh` runs. It scales objects that Argo would fight over.

### B(d) What a full teardown frees, and data to keep
| Storage | Now | Lab share (actual) | After teardown |
|---|---|---|---|
| local-lvm (thin, 1710 GiB) | 83.90 % (1434.7 GiB) | 214.6 GiB (610–623 volumes, used blocks) | **≈ 71.4 % (1220 GiB)** |
| medisk (exfat dir `/mnt/medish`, 954 GiB; files are fully allocated) | 81.0 % (772.7 GiB) | 472.0 GiB (`images/620,621,622,623,624,625,630`) | **≈ 31.5 % (300.7 GiB)** |
| local (dir, 94 GiB) | 53.4 % | 0 (the backups there are not lab) | unchanged |

- **Risk to flag:** the lab's medisk volumes sit on the storage the lab rules say never to touch (`/mnt/medish`).
  - `qm destroy --purge --destroy-unreferenced-disks` removes only those VMs' own `images/<vmid>/` files.
  - It must not be extended to anything else on medisk: `hope-models`, the HF cache behind `/mnt/lab-hf-ro`, the ISOs, or the dev DB dumps' off-host copy.
  - The user should confirm explicitly that deleting `medisk:6xx/*` is in scope.
- **Data on lab disks:**
  - All experiment raw data that matters is already in hope-v2 `results/<EXP>-raw/` (tgz + analysis txt per run; gitleaks-clean). Per-experiment raw dirs are listed in `results/lab-experiments-index.md` (Part A).
  - **lab-srv-1 `/root`:** 3.2 GB of original run dirs. They are the un-redacted originals of those raws, and some runs' raw copies in the repo had fields renamed for gitleaks. Nothing there is needed to reproduce a result. Optional: tar them to the host before destroy, if the user wants originals; it needs about 3 GB on `local` or medisk.
  - **`/root/lab-secrets` on 610 / 630:** test-only lab credentials (the lab CA, seal token, generated Secrets). They should be destroyed with the VMs, never copied.
  - **VM 630's 100G registry disk:** only images copied from the GitLab registry by `lab-image-sync`, all re-creatable.
  - **Lab Postgres / SILO / Valkey PVCs** on 620–623: lab test data only (TranscriptionJob rows, test users soft-deleted, and so on). Nothing to keep.
- **The lab-hf virtiofs mapping:**
  - Proxmox directory mapping id `lab-hf`, node pve-node1, path `/mnt/lab-hf-ro`, used as `virtiofs0: lab-hf` on 624 and 625 only.
  - `/mnt/lab-hf-ro` is a **read-only second mount of /dev/sda2** (the exfat disk that is `/mnt/medish`). It holds the HF model cache the vLLM pool read; the runbook §10.2 records its mount line.
  - **Teardown:** `pvesh delete /cluster/mapping/dir/lab-hf`, then `umount /mnt/lab-hf-ro && rmdir /mnt/lab-hf-ro`. Never `rm` under it: that is medisk content.
- **The 10.10.1.80:5000 registry:**
  - `registry:2.8.3` (by digest) in a container on lab-load (VM 630), data at `/srv/lab-registry` on VM 630's `virtio1` = `medisk:630/vm-630-disk-2.raw` (100 GiB raw, fully allocated).
  - It is filled only by CI's manual `lab-image-sync` job (crane copy from the GitLab registry), so nothing in it is unique. It goes with VM 630.
  - Afterwards, CI's `lab-image-sync` job has no target and must not be played (it is manual-only).
- **Order (when approved):**
  1. Stop and destroy 624 and 625.
  2. Give the GPUs back to VM 200, start it, then run the steps in B(c).
  3. Destroy 630, 623 … 610 (runbook §7 step 1).
  4. `pvesh delete /cluster/mapping/dir/lab-hf`, then `umount /mnt/lab-hf-ro && rmdir /mnt/lab-hf-ro`.
  5. Optionally archive and remove the host `/root` lab files.
  6. Check `pvesm status`.

## Host steps done (2026-11-30 00:32–00:34Z, L-LAB; user's own word in the L-LAB session: "Yes, run both (Recommended)")
- **Leftovers check (read-only, 00:32:40Z):**
  - no 6xx VMs or confs, no `vm-6xx` LVs, no `medisk:6xx/` volumes, no `/mnt/medish/images/6xx`;
  - local-lvm 64.70 %, medisk 31.52 %.
- **GPUs (00:33:14Z):**
  - backup of the live config first: `/root/vm200.conf.before-gpu-return-2026-11-30`;
  - `qm set 200 --hostpci0 0000:4f:00,pcie=1 --hostpci1 0000:d5:00,pcie=1`;
  - `diff` against `/root/vm200.conf.before-task1184-gpu-2026-11-21`: **IDENTICAL**;
  - VM 200 still **stopped** (not started, as asked). Both cards are still on host driver vfio-pci; template 901 also lists them, unchanged.
- **lab-hf (00:33:26Z):**
  - no VM referenced it; `pvesh delete /cluster/mapping/dir/lab-hf` leaves the dir mappings at `[]`;
  - `umount /mnt/lab-hf-ro`, then `rmdir` of the now-empty mountpoint;
  - no fstab line or mount unit existed;
  - `/mnt/medish` itself is still mounted rw and untouched.
- **Not done (not asked):**
  - pve-node1 `/root` lab files (398 entries, 473 MB) and the `deploy-sha-*` dirs;
  - `/root/vm200.conf.before-task1184-gpu-2026-11-21`, kept until dev is verified.
  - No LAB-DRIFT entry was added for these host steps: the lab branch is merged and gone. Record them in the next deployment commit if wanted.
