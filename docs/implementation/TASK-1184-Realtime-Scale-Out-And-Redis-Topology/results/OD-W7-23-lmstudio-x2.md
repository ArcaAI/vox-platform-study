# OD-W7-23 (LM Studio tier): LM Studio ×2, one per GPU node — does not fit as built (lab, 2026-11-21)

> **Superseded by OD-W7-24g (owner):** LM Studio ×2 is a separate follow-up ticket. TASK-1184 measures LM Studio ×1 only; see `OD-W7-24g-lmstudio-x1.md`. This file stays as the record of why ×2 did not fit.

## 1. Summary
- **Not run; it does not fit.** OD-W7-23 says to record why when ×2 cannot fit. It fits on GPU sharing units and on VRAM. It fails on node **disk**, and the attempt showed a cross-tier blast radius: **starting LM Studio on a GPU node evicted the co-located vLLM ASR pod**, and ASR on that GPU was down for ~11 min.
- **Units:** LM Studio requests 4 `nvidia.com/gpu`, which is all of a node's ts-4 units. vLLM requests none. Fits.
- **VRAM:** vLLM 5.1 GB plus LM Studio ~8.3 GB (gemma-4-e2b + granite-guardian, caveat #37) is under 16 GB. Fits.
- **Disk (60 GB GPU root):** fails.
  - With vLLM alone the node sits at 42 GB (72 %): the vLLM image is 9.7 GB, stored compressed and unpacked.
  - LM Studio adds its 4.0 GB image (plus unpacked layers) and ~6 GB written into its container layer on first start (`~/.lmstudio`: llmster 1.2 GB, extensions 1.4 GB).
  - lab-gpu-1 reached `DiskPressure` at about 15:20 UTC. The kubelet then:
    1. evicted the LM Studio pod (5 replacements also evicted at admission);
    2. evicted **vLLM `hope-vllm-asr-gpu0`**;
    3. garbage-collected the vLLM image.
  - The replacement vLLM pod spent ~4 min re-pulling 9.7 GB, then ~1 min loading. It was Ready at 15:30:58.
- **Placement:** the lab Deployment is pinned to lab-gpu-1 (`nodeSelector`) and its anti-affinity is only *preferred*. The base design is a GPU singleton: HPA 1–1, `maxSurge 0`, one residency agent (:8869) per pod behind the same Service as inference (:1234). A ×2 manifest is drafted (`lab-app/lmstudio-x2.yaml`) but was not applied.

## 2. What happened (timeline, UTC)
| time | event |
|---|---|
| 15:16:30 | `kubectl scale deploy hope-lmstudio --replicas=1` (×1 baseline on lab-gpu-1, its designed placement) |
| 15:18:23 | LM Studio container running, startup probe pending (model load from the s3fs-mounted `hope-models` bucket) |
| ~15:20:05 | lab-gpu-1 `NodeHasDiskPressure`; LM Studio evicted; vLLM gpu0 (`cvmf5`) evicted; DaemonSet `hope-gpu-process-exporter` denied admission ×6 |
| 15:21–15:26 | replacement vLLM pod `xqxds` waits, then pulls the vLLM image again (9.74 GB), because image GC removed it under pressure |
| 15:27 | second LM Studio pod (`kn8t7`) starts; disk climbs 38 → 52 GB in ~60 s (vLLM re-pull plus LM Studio's first-start writes) |
| 15:28 | LM Studio scaled to 0 by me to stop an eviction loop; failed pods deleted |
| 15:30:58 | vLLM gpu0 Ready again (the ASR outage on that GPU was about 11 min; gpu1 served alone, as in E-7) |
| 15:31 | `crictl rmi --prune` on lab-gpu-1: 90 % → 72 % |

## 3. Why the kubelet evicted vLLM, not only LM Studio
Neither pod declares `ephemeral-storage` requests or limits (the node shows `ephemeral-storage 0 (0%)` allocated). Under node `DiskPressure` the kubelet ranks pods by usage above request, and with every request at 0 that is raw usage. The pod that caused the pressure is not necessarily the one evicted. The co-located ASR engine went down for a text model's cold start.

## 4. Options to make ×2 fit (owner choice; none applied)
1. **Bigger GPU roots:** +40 GB each on 624/625 via `qm resize` and an in-guest `lvextend`. This is the simplest. It costs local-lvm as the space is written, ~15–20 GB per node, against a pool now at 86.1 % with the stop rule at 88 % (caveat #64). It is only safe after space elsewhere is freed.
2. **containerd `discard_unpacked_layers = true`** on the GPU nodes (guest config only). This frees the ~14 GB of compressed blobs kept next to the unpacked layers, so a node would run ~28 GB with vLLM and ~42 GB with both. No host change, but it is new lab config.
3. **Either way:** `ephemeral-storage` requests and limits on LM Studio (and on vLLM), plus a PriorityClass for the ASR engine, so pressure evicts the offender and never the ASR engine. This is prod-relevant (caveat #68).

## 5. Raw data
Not separately exported. The events and kubelet journal lines are quoted in §2 from `kubectl get events` and `journalctl -u k3s-agent` on lab-gpu-1. Node disk values come from `df -h /` in the guest. VRAM: vLLM 5150 MiB on lab-gpu-1 after recovery.

## 6. State
LM Studio at 0 (as for E-1). vLLM ×2 Ready. lab-gpu-1 at 72 % and lab-gpu-2 at 73 % disk. `lmstudio-x2.yaml` is in the deployment repo, not applied.

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/lms/README.md` (the x2 attempt was manual `kubectl scale deploy hope-lmstudio`; no script).
- The x2 manifest `lab-app/lmstudio-x2.yaml` is drafted, not applied. Superseded by `OD-W7-24g-lmstudio-x1.md`; raw data for x1 is in `LMS-raw/`.
