
## Summary
- The experiments prove the software path (0 acknowledged audio lost across 21 fault experiments, autoscaling, failover, S→M migration). They do not give production capacity numbers: one contended host, entry-level GPUs, synthetic English audio, one run per load point.
- For 25 users the CPU/data tier is 5–15× oversized already (gateway ≤120 streams/pod, Valkey ~400/primary). The limits are the GPUs: ASR has no N+1, and the text tier (LM Studio, ~0.55 req/s) cannot keep up with live notes for 25 sessions. Today's estate is one physical host: a ~10-user pilot, no HA.
- Target: at least 3 physical failure domains, separate GPU pools for ASR and LLM, N+1 GPUs, vLLM for text, enterprise NVMe with power-loss protection for etcd/Postgres/Valkey. Cloud: same pattern on EKS/AKS/GKE with managed Postgres, in-cluster Valkey and reserved GPU capacity.
- Cost (USD, India regions, peak-sized, 2026-11-30 prices): cloud self-hosted $4.4–6.5k/month on 3-yr commitments (GCP < AWS < Azure); hybrid (local ASR + managed LLM) $3.6–6.3k; on-prem lean HA $176k CapEx, 3-yr TCO about $215–235k ($6.0–6.5k/month, before staff). At 25 users committed cloud is cheaper; on-prem wins on data control and above ~50 users or a 5-yr life (§9).
- Next: run E-21 (25-session mixed soak), E-18c (vLLM text vs LM Studio) and an E-1 calibration on the target GPU, then get vendor quotes. Cross-GPU numbers marked (E) are estimates.

## 1. Current hardware (queried 2026-11-30)

| Part | Fact | Why it matters |
|---|---|---|
| Host | 1× Proxmox node `pve-node1`, 2× Intel Xeon Platinum 8168 (Skylake-SP, 2017; 2 × 24 cores, 96 threads, 2.7 GHz), 251 GB RAM (54 % used) | One failure domain. Every "node loss" in the lab is a VM stop on the same box. Older per-core speed, and the gateway and STT are bound by one event-loop core (E-1, E-2b) |
| vCPU allocation | Running VMs alone hold ~110 vCPU on 96 threads; with the lab up it was about 200 (≈2×) | Likely cause of the lab-cpu-4 soft lockups (22–54 s stalls), kube-vip lease loss and noisy numbers |
| GPUs | 2× RTX 2000 Ada, 16 GB GDDR6 (~224 GB/s), 70 W cap, PCIe link Gen3 x8 (host is Gen3), driver 590.48.01 | Entry workstation cards. At saturation each ran at its 70 W cap and 92–93 °C (E-1c): poor airflow, throttling risk. Bus addresses 4f:00 and d5:00 are probably on different sockets, while VM 200 shows one NUMA node |
| GPU VM | VM 200: 48 vCPU, 64 GB, both GPUs passed through, time-sliced ×4 | Dev staging shares ASR and the LLM on the same cards. E-18b/LM Studio checks show sharing halves LLM throughput and raises ASR p95 1.6 → 2.6–3.7 s |
| Disk | `local-lvm` = one consumer Samsung 990 PRO NVMe (1.67 TB thin, 65 % used, no power-loss protection), shared by dev, GitLab, CI runner and the lab; `medisk` = exFAT USB SSD (954 GB) | etcd WAL fsync p99 15.7–28.7 ms against the 10 ms bar (E-0). Longhorn random writes 6–22 % of local disk (E-15) |
| Network | Consumer ISP, single public IP, Cloudflare tunnel ~2 MB/s cap; LAN relay ~49 MB/s. NIC speed not captured (host SSH not allowed this session) | Not production ingress. 25 streams of raw 16 kHz PCM ≈ 6.4 Mbit/s ≈ 0.8 MB/s, already 40 % of the tunnel cap |
| Arca-lab | ArcaAI servers (1 master, 1 GPU worker, 5 workers) | Not queried: VPN was down. GPU model there unknown |

## 2. Evaluation of the results

**What is strong.**
- Correctness under failure: 0 acked frames lost across Redis kill, Sentinel failover, gateway rollout, partition, node loss, STT and vLLM kills. No transcript final lost and no silent text truncation (E-19, E-20).
- Every defect found was fixed and re-run on the fix build, with the pass line written in advance and an etcd control on each run.
- Admission control works: fleet and tenant caps refuse with 429 and protect admitted sessions (E-10).
- Autoscaling scales out and drains without visible client impact (E-9).
- Runbooks were proven by an actual S→M migration with checksummed data (E-11).

**What the results do not show** (each is a gap before production sizing):
1. **Capacity is not portable.** One contended host, about 2× vCPU oversubscription, CI on the same NVMe, one run per load point. OD-32 already says so; the numbers prove the method, not a production figure.
2. **The ASR knee depends on the SLO, and the SLO is not set.** E-1 calls ~64 streams the knee at p95 EOU→final 2.7 s; E-9 STT finds 16–20 streams at p95 0.9 s. For live clinical transcription I would hold **p95 ≤ 1.0 s target, ≤ 1.5 s limit**, which gives about **8–10 streams per RTX 2000 Ada**.
3. **Quality under load was not measured.** Punctuation fell back to raw text in 57–100 % of sessions at high load, and the lab had no punctuation weights (#82). No WER under load. All audio was English TTS, not two-speaker, noisy, en+ml code-switched consultations.
4. **The text tier is the weakest link.** LM Studio tops out at ~0.55 req/s / ~85 tok/s with the GPU at 8–21 %, so the engine, not the GPU, is the limit. It is a single point of failure (×2 did not fit), cold start ~99 s, and a hope-text pod stays 503 for ~4 min after a restart (F-ar).
5. **No end-to-end mixed load.** Each tier was tested alone. ASR, live notes, finalize, NLP and guardrail were never run together at the target user count. NLP/guardrail capacity was not measured, and GLiNER2 has a memory blow-up history.
6. **Open residuals:** a GPU node power-off drops ~2.5 % of in-flight finals until the endpoint-aware vLLM client exists; qdrant and mlflow are single replicas; idempotency keys for creating calls are missing; the refresh-ticket returns 500 instead of 503 on a store outage; BUG-066.

**My view.** The platform's HA design is now credible. Capacity planning is not done, and for 25 users it is entirely a GPU and LLM-engine question. The Redis/gateway work that drove TASK-1184 does not limit you below about 300 streams.

## 3. Demand model for 25 concurrent clinical users

Assumptions: one audio stream per consultation (double the ASR numbers for two-channel capture), 10–20 min consultations, peak = 25 live at once, 1.4× burst (~35).

| Tier | Demand at 25 (burst 35) | Basis |
|---|---|---|
| Audio ingress | 6.4 Mbit/s raw PCM (9 Mbit/s); ~310 frames/s (80 ms frames) | Trivial for Valkey (E-2: 300 streams fine) |
| ASR (vLLM whisper-large-v3-turbo) | ~17.5 req/s (~25 req/s) | E-1: 16 streams → 11.2 req/s ≈ 0.7 req/s per stream |
| Live note refresh (LLM) | ~0.4–0.8 req/s, growing transcript prompts (prefill several k tokens each), ~300–600 output tok/s | Assumes one refresh per 30–60 s of speech (`liveFlush.segmentThreshold` drives the rate in continuous speech) |
| Final note (LLM) | ~2 notes/min at peak, 1.5–3k output tokens, clinician waiting | Target p95 ≤ 30 s, so ≥ 60–100 tok/s per stream |
| Gateway / STT CPU | 2 gateway pods, 2–3 STT pods (HA, not capacity) | ≤120 sessions per gateway; STT sized at 1.5× its share (F-az); STT memory plateau ~2.5 GB at 48 sessions, plus 4.1 MiB × recorded minutes × streams while recording is on |
| Valkey | 2 CPU primary, io-threads 1, 1–2 GB maxmemory | E-2d; sized per stream plus a consumer-outage budget |
| Postgres | Low TPS; fsync p99 ≤ 10 ms; RPO 0 (`dataDurability: required`) | E-12, E-14 |
| Storage growth | Peak day ≈ 1,000 consultations: raw WAV ~29 GB/day, Opus ~3 GB/day; models 200–500 GB | 16 kHz mono 16-bit = 1.92 MB/min |

The LLM line alone exceeds the measured LM Studio ceiling (0.55 req/s, 0.4 req/s when it shares a GPU with ASR). That is the most important number in this report.

## 4. GPU sizing at SLO with N+1

| GPU class | ASR streams per GPU at p95 ≤ 1 s | ASR GPUs for 25 users, N+1 | LLM fit (vLLM) |
|---|---|---|---|
| RTX 2000 Ada 16 GB, 70 W (today) | 8–10 (measured: E-1, E-9) | 3 + 1 = **4** | 2–4B models only |
| L4 24 GB, 72 W | 12–16 (E) | 2 + 1 = **3** | ≤ 8B FP8 |
| A10 / A10G 24 GB | 20–30 (E) | 1 + 1 = **2** | ≤ 8–14B FP8 |
| L40S / RTX 6000 Ada 48 GB | 35–50 (E) | 1 + 1 = **2** | 14B dense or 30B-A3B MoE FP8 comfortably; 27–32B dense FP8 tight |
| A100 / H100 80 GB | 50–100+ (E) | 1 + 1 (or MIG slices) | 27–32B dense FP8, or several models |

(E) means scaled from the lab card by memory bandwidth and power and must be replaced by an E-1 sweep on the target card. The LLM model is decided by the TASK-1122 quality gate, not by this table.

## 5. Best practices (apply everywhere)

1. Write the SLOs down: ASR EOU→final p95 ≤ 1.0 s (limit 1.5 s); live-note refresh p95 ≤ 15 s; final note p95 ≤ 30 s; 0 acked audio lost; resume p95 ≤ 25 s.
2. Use separate GPU pools for ASR and LLM, with no time-slicing in production. Give ASR a higher PriorityClass, and give every GPU engine an ephemeral-storage request (LM Studio checks).
3. Plan N+1 GPUs per pool **across failure domains**, and run each GPU at ≤ 60–70 % of its saturation rate.
4. Serve text on vLLM (or SGLang), not LM Studio: continuous batching, prefix caching for the append-only transcript prompts, multiple replicas, Prometheus metrics. Keep LM Studio for dev.
5. Keep GPU pools warm (minimum = N+1, scale-from-zero off for realtime). Pre-pull images: new pods took 3–8 min without that. Use autoscaling only for burst and batch.
6. Always set the fleet cap and the per-tenant cap (never 0), and make clients retry a 429 create after Retry-After.
7. Data tier on local enterprise NVMe with power-loss protection and app-level replication (CNPG, Valkey replicas, SILO erasure). Use Longhorn only for low-rate volumes, with its 2 replicas in separate failure domains.
8. Valkey as Profile M: Sentinel, primary ≥ 2 CPU, io-threads 1, `replica` durability, 120 s client buffer. Valkey Cluster is not needed at this size.
9. Ship the endpoint-aware vLLM client (removes the 2.5 % GPU-node-loss tail), qdrant ×3, idempotency keys, and the refresh-ticket 503 fix before go-live.
10. Use the inference chain for text HA: a pseudonymized cloud LLM as the platform task default behind the local model, with `autoSwitch` on, survives a local LLM outage without a second local GPU.

## 6. On-premise pattern

**Minimum: 3 physical servers.** Three identical hyperconverged nodes give etcd, CNPG, Vault and Sentinel a real quorum, and N+1 in every pool. A 2 + 1 variant (two GPU nodes plus one CPU-only witness node) is cheaper with the same quorum.

| Per node | Lean (25 users, N+1) | Growth (50–75 users) |
|---|---|---|
| CPU | 1 socket, 32 cores current-gen (EPYC 9005 or Xeon 6), high clock: the gateway and STT are single-core event loops | 48 cores |
| RAM | 192 GB (6 × 32 GB; DRAM is 3–5× its 2025 price), 256–384 GB if budget allows | 384 GB |
| GPUs | 1× L4 (ASR) + 1× L40S-class 48 GB (LLM) | 2× L40S-class (or RTX PRO 6000) per node: 1 ASR + 1 LLM, or more ASR |
| Boot / etcd | 2× 960 GB M.2 NVMe with PLP, RAID 1 | same |
| Data | 4× 3.84 TB U.2/E3.S NVMe with PLP (Gen4+), local PVs for Postgres, Valkey AOF, SILO drives. Bar: fsync p99 ≤ 2 ms device, ≤ 10 ms in the guest | 4–6× 7.68 TB |
| Network | 2× 25 GbE bonded to two switches (MLAG); VLANs for pods, storage replication and management; 1 GbE BMC | same, or 100 GbE for storage |
| Power / cooling | Dual PSU ≥ 2 kW, UPS, server chassis with GPU airflow (today's cards hit 92–93 °C) | ≥ 2.4 kW |

Site: business fibre ≥ 200 Mbit/s symmetric with an SLA plus a second ISP or 5G failover; ingress through kube-vip/MetalLB to Traefik (the path E-18 tested), not a capped tunnel; off-site backups (CNPG Barman, SILO replication) with a written RPO/RTO.

Workload layout (Profile M, proven in E-11): CNPG ×3; Valkey primary + 2 replicas + 3 Sentinels; Vault Raft ×3 with auto-unseal; SILO erasure-coded across the 3 nodes (check that losing one node stays inside parity); Temporal on 512 shards; gateway ×2–3; STT ×3; vLLM ASR ×3 (one per node); vLLM text ×2–3; qdrant ×3.

**With today's host only (pilot, no HA, ~10 users):** GPU 0 = vLLM ASR alone, GPU 1 = vLLM text with a small model (no time-slicing); cloud LLM fallback in the chain; move the CI runner off the host or cap its CPU and I/O; stop oversubscribing vCPU; pin each GPU VM to its GPU's socket; put etcd/Postgres/Valkey on a PLP NVMe; fix the GPU airflow.

## 7. Cloud patterns (one region, 3 availability zones; researched 2026-11-30)

Common to all three: managed Kubernetes; a CPU pool across 3 zones; ASR and LLM GPU pools across at least 2 zones; **reserved GPU capacity** in each zone (zone failover cannot rely on on-demand GPUs); Traefik behind an L4 load balancer (keeps the tested WebSocket path); managed Postgres with a synchronous standby (RPO 0 matches D-27); Vault Raft ×3 with cloud KMS auto-unseal; data residency checked (India regions priced here, assuming the en+ml clinics are in India). Two variants: **A** self-hosts both ASR and LLM on GPUs; **B (hybrid)** self-hosts ASR and sends pseudonymized LLM calls to the provider's managed models (HOPE's inference chain already supports it).

**What changed in 2025–2026 (verified):**
- AWS has **G7e** (RTX PRO 6000 Blackwell, 96 GB), in Mumbai since 2026-07-15 (smallest is g7e.2xlarge, $5.49/h). It also added **G6f** fractional L4 sizes (too small for Whisper at full speed) and a **single-H100 p5.4xlarge**.
- **EKS Auto Mode** now manages GPU drivers. Its G-series fee was cut 35 % on 2026-07-01.
- EC2 Capacity Blocks do **not** cover G-series, so G-series capacity is reserved with ODCR (On-Demand Capacity Reservations, billed at the on-demand price).
- **ElastiCache for Valkey 9.0** adds synchronous durability (Multi-AZ log, about 2 ms writes). It blocks `CONFIG` and `BGREWRITEAOF`, and `WAITAOF` support is unverified.
- Azure has the **NC RTX PRO 6000 BSE v6** series in Central India with ¼, ½ and full-GPU sizes; there are no L4 or L40S VMs on Azure.
- **Azure Managed Redis** supports AOF on replicas with `WAITAOF numlocal=0`.
- AKS-managed GPU node pools (driver, device plugin and DCGM installed by AKS) are in preview.
- Azure OpenAI has no Central India deployment; South India serves Global and Data Zone deployments.
- Google Cloud **G4** (RTX PRO 6000) exists in asia-south1, but in zone c only, so it cannot be spread across zones there; Delhi has 2 zones of G4.
- Google Cloud L4 (G2) is in all 3 asia-south1 zones, and A100 is not offered in India.
- **Memorystore for Valkey** supports AOF and `WAIT`, and lists `WAITAOF`.

| Part | AWS ap-south-1 | Azure Central India | Google Cloud asia-south1 |
|---|---|---|---|
| Kubernetes | EKS ($0.10/h), Karpenter or Auto Mode | AKS Standard ($0.10/h, 99.95 % SLA) | GKE regional ($0.10/h; the free credit does not cover regional clusters) |
| CPU pool | 4× m7i.4xlarge (16 vCPU/64 GiB) | 4× D16ds_v5 | 4× n4-standard-16 |
| ASR GPU pool | 3× g6.2xlarge (1× L4 24 GB) | 3× NC24lds_xl RTX PRO 6000 v6 (¼ GPU, 24 GB); fallback 3–4× NC8as_T4_v3 | 3× g2-standard-8 (1× L4) |
| LLM GPU pool (A) | 2× g6e.xlarge (1× L40S 48 GB); g7e.2xlarge (96 GB) for 27–32B models | 2× NC72lds_xl RTX PRO 6000 v6 (½ GPU, 48 GB); NC24ads_A100_v4 (80 GB) for larger models | 2× g2-standard-24 (2× L4 = 48 GB, tensor-parallel); G4 only in a single zone |
| Managed LLM (B) | Bedrock (HIPAA-eligible): Nova Lite, gpt-oss-120b, Claude Haiku 4.5 regional in Mumbai | Azure OpenAI in South India: gpt-4.1-mini, gpt-5.4-mini (Data Zone) | Vertex AI: Gemini 3.1 Flash-Lite, Gemini 3 Flash |
| Postgres | RDS Multi-AZ db.m7g.xlarge | PostgreSQL Flexible D4ds_v5, zone-redundant HA | Cloud SQL HA 4 vCPU/16 GB |
| Valkey | In-cluster Profile M; ElastiCache only after a durability-wait test | In-cluster; Azure Managed Redis is the most compatible managed option | In-cluster; Memorystore for Valkey is a good candidate after the test |
| Objects / models | S3 directly | SILO in-cluster on Premium SSD v2 (Blob has no S3 API) | GCS through its S3 interoperability (HMAC) |
| Ingress | NLB → Traefik | Standard LB → Traefik | Passthrough Network LB → Traefik |
| GPU capacity | ODCR | Capacity reservations | Zonal reservations |

## 9. Cost breakdown and budget (USD, researched 2026-11-30)

**Basis.**
- Sized for the peak, around the clock: 730 h/month, 25 concurrent users for 10 h/day over 22 days.
- LLM demand at peak is 1.67 B input and 275 M output tokens per month, with 60 % of input tokens read from the prompt cache.
- Not included: support plans, staff, DR region, taxes. Add 10–15 % contingency.
- Sources:
  - AWS: Price List API, publication 2026-11-24.
  - Azure: Retail Prices API, queried 2026-11-30.
  - Google Cloud: gcloud-compute.com mirror of Google's SKUs. Cloud SQL, disk, storage, egress and NAT figures are my estimates (marked E), because the official pages could not be read.
  - LLM token prices: provider price files. Vertex output prices are not verified.

### 9.1 Cloud, monthly

| Line (variant A) | AWS OD | AWS 3-yr | Azure OD | Azure 3-yr | GCP OD | GCP 3-yr |
|---|---|---|---|---|---|---|
| Kubernetes fee | 73 | 73 | 73 | 73 | 73 | 73 |
| CPU pool (4 nodes) | 2,477 | 1,127 | 2,850 | 1,083 | 2,203 | 992 |
| ASR GPU pool (3 GPUs) | 2,571 | 1,180 | 3,465 | 1,524 | 1,946 | 876 |
| LLM GPU pool (2 × 48 GB) | 3,263 | 1,410 | 4,987 | 2,194 | 3,041 | 1,368 |
| Managed Postgres HA + storage | 751 | 751 | 785 | 785 | 554 E | 554 E |
| Block storage (incl. SILO on Azure) | 192 | 192 | 563 | 563 | 231 E | 231 E |
| Object storage 3 TB | 75 | 75 | — | — | 69 E | 69 E |
| Network (egress 500 GB, inter-AZ, LB, NAT) | 245 | 245 | 155 | 155 | 140 E | 140 E |
| KMS, backups, monitoring minimum | 80 | 80 | 102 | 102 | 50 | 50 |
| **Total A per month** | **9,728** | **5,132** | **12,981** | **6,481** | **8,308** | **4,353** |
| 1-yr commitment total | 6,782 | | 8,769 | | 5,647 | |

- 3-yr pricing:
  - AWS: EC2 Instance Savings Plans, no upfront. RDS is left on-demand; RDS reserved instances would cut it further.
  - Azure: 3-yr reservations.
  - Google Cloud: resource-based committed-use discounts.

| Variant B (hybrid: no LLM GPU pool, managed LLM tokens) | per month OD / 1-yr / 3-yr |
|---|---|
| AWS + Bedrock gpt-oss-120b ($496 tokens) | 6,961 / 5,222 / 4,218 |
| AWS + Bedrock Nova Lite ($143) | 6,608 / 4,869 / 3,865 |
| AWS + Bedrock Claude Haiku 4.5 regional ($2,359) | 8,824 / 7,085 / 6,081 |
| Azure + gpt-4.1-mini Data Zone ($889) | 8,883 / 6,466 / 5,176 |
| Azure + gpt-5.4-mini Data Zone ($1,996) | 9,990 / 7,573 / 6,283 |
| GCP + Gemini 3.1 Flash-Lite ($605, approx) | 5,872 / 4,336 / 3,590 |
| GCP + Gemini 3 Flash ($1,210, output price unverified) | 6,477 / 4,941 / 4,195 |

- Token costs scale with real use: at 50 % average occupancy they halve.
- A Sonnet-class model (Claude Sonnet 5, about $4.7k/month at peak) costs more than a self-hosted L40S pool.
- Which model is good enough is decided by the TASK-1122 quality gate. Every cloud LLM call is pseudonymized.

**Managed realtime STT, for comparison only:**
- AWS Transcribe streaming: $3,300/month at peak (330,000 stream-minutes). Malayalam streaming is supported in Mumbai.
- AWS Transcribe Medical: $24,750/month.
- Azure Speech real-time: $5,500/month; Malayalam real-time is listed.

Self-hosted ASR costs $0.9–3.5k/month, keeps the tested pipeline and keeps raw PHI local.

**Savings levers:**
- Graviton m8g CPU nodes would be about 40 % cheaper than m7i in Mumbai, but they need arm64 images.
- Scaling GPU pools to N (not N+1) outside clinic hours helps only on on-demand pricing; commitments are cheaper overall.
- Spot capacity is not suitable for realtime HA.

### 9.2 On-premise, 3-year TCO

DRAM is 3–5× its 2025 price (64 GB DDR5 RDIMM about $2,000–4,000; 32 GB about $1,000–1,450), so the lean nodes use 192 GB (6 × 32 GB). Prices are reseller snapshots, not quotes.

| Item | Unit (mid, range) | Lean HA: 3 nodes, L4 + L40S each | Minimum: 2 GPU nodes + 1 witness | Growth: 3 nodes, 2× RTX PRO 6000 96 GB each |
|---|---|---|---|---|
| Server base: 2U, EPYC 9355P (9455P for Growth), 2× 25 GbE NIC, dual PSU, 3-yr NBD support | 15k (12–18k) | 45k | 30k | 51k |
| RAM | 32 GB RDIMM 1.2k (1.0–1.45k) | 6/node: 21.6k | 6/node: 14.4k | 12/node: 43.2k |
| Boot 2× 960 GB PLP + data NVMe 3.84 TB PLP (2.7k, 2.2–3.3k) | — | 2 data drives/node: 19.2k | 12.8k | 4 data drives/node: 35.4k |
| GPUs: L4 3.6k (2.6–4.6k), L40S 10k (9.9–10.6k), RTX PRO 6000 Server 12.9k (12.0–13.8k) | — | 40.8k | 27.2k | 77.4k |
| Witness 1U (16c, 64–128 GB, 2× PLP NVMe) | 9k (6–12k) | — | 9k | — |
| Network: 2× 25 GbE switches with MLAG (MikroTik CRS518 about 1.5k each; enterprise about 6–10k each), firewall pair (FortiGate 100F about 2.4k each plus subscriptions), optics | — | 11k | 11k | 11k |
| UPS: APC SRT 8 kVA about 8.7–12.4k each; rack and PDUs about 3k | — | 2 UPS: 23k | 1 UPS: 13k | 2 UPS: 23k |
| Spares (GPU, drives, DIMMs) and integration | — | 15k | 12k | 20k |
| **CapEx** | | **≈ 176k (146–212k)** | **≈ 129k (105–155k)** | **≈ 261k (230–300k)** |
| Power on site (PUE 1.5, $0.10–0.16/kWh) or colocation ($95–300/kW-month in India; about $950/rack in HCMC) | | 290–900/month | 250–700/month | 520–1,400/month |
| Internet: 200 Mbit/s DIA in India about $480/month, plus a backup line | | 630/month | 630/month | 630/month |
| Off-site backup (3 TB object storage) | | 100/month | 100/month | 100/month |
| **OpEx** | | **≈ 1.1–1.6k/month** | **≈ 1.0–1.4k/month** | **≈ 1.3–2.1k/month** |
| **3-yr TCO (monthly equivalent)** | | **≈ 215–235k (≈ 6.0–6.5k/month)** | **≈ 165–180k (≈ 4.6–5.0k/month)** | **≈ 310–335k (≈ 8.6–9.3k/month)** |
| 5-yr TCO, monthly equivalent (support extended) | | ≈ 4.4k | ≈ 3.4k | ≈ 6.2k |
| Users served with N+1 (estimate) | | 25–35 | 25 (lower headroom) | 50–75+, 27–32B models |

Not priced: 0.25–0.5 FTE of operations staff (the biggest hidden on-prem cost), Ubuntu Pro ($500–1,775 per server per year, optional), NVIDIA AI Enterprise (not needed for vLLM; $4.5k per GPU per year list), Proxmox (not needed: run Kubernetes on bare metal).

### 9.3 Budget recommendation

| Solution | Year-1 budget | 3-yr budget | Fits when |
|---|---|---|---|
| GCP hybrid (L4 ASR + Gemini Flash-Lite), 1-yr commitment | ≈ $52k | ≈ $43k/yr on 3-yr | Lowest cost; a pseudonymized cloud LLM is acceptable |
| AWS hybrid (L4 ASR + Bedrock gpt-oss-120b), 1-yr | ≈ $63k | ≈ $51k/yr | Bedrock and HIPAA eligibility matter; the EKS overlays already exist |
| GCP self-hosted (all GPU), 3-yr | ≈ $68k (1-yr) | ≈ $52k/yr | No PHI may leave for an LLM API |
| AWS self-hosted (L4 + L40S), 3-yr | ≈ $81k (1-yr) | ≈ $62k/yr | Same, on AWS |
| Azure self-hosted (RTX PRO 6000 fractions), 3-yr | ≈ $105k (1-yr) | ≈ $78k/yr | Customer is on Microsoft; most expensive here |
| On-prem minimum 2+1 | ≈ $143k (CapEx plus 1 yr OpEx) | ≈ $55–60k/yr | Hospital wants data on site; cash for CapEx |
| On-prem lean HA (3 nodes) | ≈ $190k | ≈ $72–78k/yr (≈ $53k/yr over 5 years) | Data on site, best latency on the hospital LAN, room to 35 users |
| On-prem growth | ≈ $280k | ≈ $103–112k/yr | Planned growth to 50–75 users or larger models |

At 25 users, committed cloud (especially hybrid) costs less than on-prem over 3 years. On-prem wins on data control, LAN latency and cost per user above about 50 users or over a 5-year life.

## 10. Without HA, or with managed Kubernetes (added 2026-11-30)

**Why HA on-prem needs 3 servers.** etcd, CNPG, Vault Raft and Valkey Sentinel all need a majority of 3 to fail over by themselves. With two servers, losing either one also loses the majority, so two servers are no safer than one. A small third "witness" box provides that majority. It could be a VM on today's pve-node1, but its slow disk (etcd fsync p99 15–28 ms) makes it a weak witness: measure it first.

**With managed Kubernetes (EKS, AKS, GKE),** the provider runs the control plane across zones. Managed Postgres removes the database majority too. What is left is only the worker nodes you need.

**Without HA, one ASR GPU must carry all 25 streams.** That needs a 48 GB-class card (L40S, or ½ RTX PRO 6000) or 2× L4, not a single L4.

| Non-HA option, India regions | Nodes | Per month OD / 3-yr | 3-yr total |
|---|---|---|---|
| AWS: EKS, 2× m7i.4xlarge, 1× g6e.xlarge ASR, 1× g6e.xlarge LLM, RDS single-AZ | 4 | 5,320 / 2,791 | ≈ $100k |
| AWS hybrid: same with Bedrock gpt-oss-120b, no LLM GPU | 3 | 4,184 / 2,582 | ≈ $93k |
| GCP: zonal GKE (covered by the free credit), 2× n4-standard-16, g2-standard-24 ASR, g2-standard-24 LLM, Cloud SQL single zone (E) | 4 | 4,769 / 2,490 | ≈ $90k |
| GCP hybrid: same with Gemini Flash-Lite | 3 | 3,854 / 2,411 | ≈ $87k |
| Azure: AKS Free, 2× D16ds_v5, ½ RTX PRO 6000 ASR, ½ RTX PRO 6000 LLM, PG single, SILO on disk | 4 | 7,242 / 3,565 | ≈ $128k |
| Azure hybrid: with gpt-4.1-mini | 3 | 5,637 / 3,357 | ≈ $121k |
| On-prem: 1 server (EPYC 9355P, 192 GB, 2× L40S, PLP NVMe), UPS, firewall, off-site backup | 1 | CapEx ≈ $65k (55–80k), OpEx $0.7–0.9k | ≈ $90–100k |

**What you give up without HA** (from the experiments):
- **A node or GPU failure stops service.** The cloud replaces the node in about 5–15 min (node boot, a 3–8 min image pull, then model load), if capacity is available. On-prem it takes hours to days, depending on the support contract.
- **The client buffer holds only 120 s of audio.** Live consultations that span an outage lose audio beyond that unless the client records locally.
- **Upgrades need downtime.** Plan maintenance windows after clinic hours.
- **Durability holds for process crashes.** Profile S lost 0 acked frames on a Redis kill (E-4). A lost disk loses whatever was not yet backed up, so off-box backups decide RPO (CNPG Barman to object storage).
- **The path to HA is proven.** E-11 migrated S → M by runbook with identical data. Add a second zone's nodes, or a second server plus a witness, when an SLA is promised.

## 8. Experiments to run before fixing the numbers
- **E-21, mixed soak:** 25 (then 35) realistic two-speaker en+ml sessions × 15 min for 2–4 h, with live notes, finalize, NLP and guardrail all on; measure every SLO in §5.1 plus WER and the punctuation rate.
- **E-18c:** vLLM text against LM Studio on one RTX 2000 Ada, same model and prompts (live-flush and finalize shapes).
- **E-1 on the target card:** calibrate `stt.capacity.maxStreams` and `stt.streaming.maxConcurrent` per OD-32, and repeat each load point 3 times.
- **NLP/guardrail capacity** at 25 sessions.
