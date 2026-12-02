# Research — brainstorming and assessments (not operational guidance)

Purpose: point-in-time research, assessments and homelab records for HOPE. Nothing here is
authoritative for current code or infrastructure. Each document carries a `> Status:` banner;
verify against the sources below before acting.
Status checked 2026-11-30 against hope-v2@9454ba28f (banners only; document bodies are as written at their dates).

Authoritative sources: `.claude/rules/09-infrastructure-devops.md` (topology), the `hope-v2-deployment`
repo (`docs/deployment-runbook.md`, `docs/lab-multinode.md`, manifests), `../operations/vault/README.md` (live Vault),
`../architecture/` (current design). A later code-verified assessment of the consultation vertical:
[`../architecture/consultation-session-workflow/assessment/README.md`](../architecture/consultation-session-workflow/assessment/README.md).

Status values: `current` (still a valid reference) · `historical` (accurate for its date only) ·
`superseded` (replaced, pointer in banner) · `research` (not adopted as written).

## Infrastructure (`infrastructure/`) — all historical

| Document | Status | Note |
|---|---|---|
| [proxmox-setup-dell-7920-step-by-step](./infrastructure/proxmox-setup-dell-7920-step-by-step.md) | historical | Proxmox install, IOMMU, GPU passthrough |
| [proxmox-gpu-self-hosted-deployment-2026-03-12](./infrastructure/proxmox-gpu-self-hosted-deployment-2026-03-12.md) | historical | Architecture analysis |
| [proxmox-infrastructure-gitlab-rancher-plan](./infrastructure/proxmox-infrastructure-gitlab-rancher-plan.md) | historical | VM/LXC plan; see rule 09 for current topology |
| [proxmox-network-topology-design](./infrastructure/proxmox-network-topology-design.md) | historical | VLANs, NAT, cloudflared ingress |
| [proxmox-shared-storage-nfs](./infrastructure/proxmox-shared-storage-nfs.md) | historical | NFS vs Samba |
| [resource-reallocation-plan](./infrastructure/resource-reallocation-plan.md) | historical | 2026-03-24 live-migration plan |
| [cloudflare-lan-path-incident-2026-08-31](./infrastructure/cloudflare-lan-path-incident-2026-08-31.md) | historical | LAN traffic transiting Cloudflare; read before touching Rancher/Argo network paths on VM 200 |

## Deployments (`deployments/`) — per-VM homelab records

| Document | Status | Current source |
|---|---|---|
| [deploy-vm430-432-vault](./deployments/deploy-vm430-432-vault.md) | superseded | `../operations/vault/README.md` |
| [dr-break-glass-runbook](./deployments/dr-break-glass-runbook.md) | superseded | `../operations/vault/README.md` |
| [vault-transit-key-rotation](./deployments/vault-transit-key-rotation.md) | superseded | `../operations/vault/README.md` |
| [encryption-at-rest-luks-minio-sse-runbook](./deployments/encryption-at-rest-luks-minio-sse-runbook.md) | historical | unverified spec |
| [deploy-vm500-502-postgres-ha](./deployments/deploy-vm500-502-postgres-ha.md) | historical | deployment repo `docs/data-tier-ha-s-to-m-postgres.md` |
| [deploy-vm420-421-redis](./deployments/deploy-vm420-421-redis.md) | historical | deployment repo `docs/data-tier-ha-s-to-m-valkey.md` |
| [deploy-vm402-minio](./deployments/deploy-vm402-minio.md) | historical | deployment repo `docs/data-tier-ha-s-to-m-minio.md` |
| [deploy-ct101-cloudflare-tunnel](./deployments/deploy-ct101-cloudflare-tunnel.md) | historical | deployment repo `docs/cloudflare-tunnel.md` |
| [deploy-vm200-k3s-gpu](./deployments/deploy-vm200-k3s-gpu.md) | historical | deployment repo `docs/deployment-runbook.md` |
| [deploy-vm400-master](./deployments/deploy-vm400-master.md) | historical | VM 400 = Argo CD + Rancher |
| [deploy-vm400-langfuse](./deployments/deploy-vm400-langfuse.md) | historical | unverified; no Langfuse manifest in the deployment repo |
| [deploy-vm410-gitlab](./deployments/deploy-vm410-gitlab.md) | historical | VM 410 = GitLab + registry |
| [deploy-vm411-gitlab-runner](./deployments/deploy-vm411-gitlab-runner.md) | historical | |

## Networking (`networking/`) — historical

| Document | Note |
|---|---|
| [ssh-cloudflared-setup-mac](./networking/ssh-cloudflared-setup-mac.md) | Mac SSH via Cloudflare Tunnel |
| [setup-database-access-cloudflare-tunnel](./networking/setup-database-access-cloudflare-tunnel.md) | DB access patterns |
| [ubuntu-desktop-networkmanager-conflict](./networking/ubuntu-desktop-networkmanager-conflict.md) | VM 400 NetworkManager conflict |

## AI / ML (`ai-ml/`)

| Document | Status |
|---|---|
| [stt-realtime-batch-sota-assessment-2026-07](./ai-ml/stt-realtime-batch-sota-assessment-2026-07.md) | historical |
| [stt-realtime-batch-sota-2026-07/](./ai-ml/stt-realtime-batch-sota-2026-07/README.md) (captured source reports 01-19) | historical |
| [whisper-onnx-apple-silicon-best-practices](./ai-ml/whisper-onnx-apple-silicon-best-practices.md) | historical |
| [whisper-onnx-optimum-inference-optimization-2025](./ai-ml/whisper-onnx-optimum-inference-optimization-2025.md) | historical |
| [mlflow-vllm-minio-onprem-inference-2026-09](./ai-ml/mlflow-vllm-minio-onprem-inference-2026-09.md) | research |
| [mlflow-gateway-jit-model-serving-2026-09](./ai-ml/mlflow-gateway-jit-model-serving-2026-09.md) | research |
| [s3fs-model-store-for-lmstudio-2026-09](./ai-ml/s3fs-model-store-for-lmstudio-2026-09.md) | research |

## Architecture (`architecture/`)

| Document | Status |
|---|---|
| [ai-streaming-timeout-audit-2026](./architecture/ai-streaming-timeout-audit-2026.md) | historical (2026-03-09) |
| [encounter-workflow-fit-gap-analysis-2026-03-10](./architecture/encounter-workflow-fit-gap-analysis-2026-03-10.md) | historical |
| [smr-task-key-findings](./architecture/smr-task-key-findings.md) | historical (TASK-707 finding; moved here from `docs/programs/`) |
| [system-config-multi-tenancy/](./architecture/system-config-multi-tenancy/00-overview.md) (00-04) | partly superseded by `../architecture/model-and-config-plane.md` |

## Clinical harness (`clinical-harness/`) — current research reference

See [clinical-harness/README.md](./clinical-harness/README.md) (documents 00-06: foundations, ambient documentation,
knowledge grounding, evaluation/governance, interoperability, India regulation, SOTA implementation).

## Competitor research (`heidi/`)

See [heidi/README.md](./heidi/README.md) — Heidi Health benchmark (2026-12-01, `research`): features, UX/UI,
technology and compliance, market and peers (00-04), and the 12 ideas for HOPE verified against `dev-2.3` (05).

## Config samples (`configs/`)

Historical homelab samples (`gitlab`, `gitlab-runner`, `langfuse`, `minio`, `redis`, `postgres-ha`).
Credentials in them are placeholders (`<...>`); never paste real values back.

## Lessons, ALaaS and AI Platform (`lessons/`, `alaas/`, `ai-platform/`)

- [lessons/](lessons/README.md) — durable engineering lessons by topic (STT, consultation notes, model platform, guardrails, observability, runtime, live proofs, ALaaS), each dated and ticket-linked
- [alaas/](alaas/README.md) — historical assessment of the ALaaS PRD against HOPE (2026-10-26)
- [ai-platform/](ai-platform/README.md) — historical browser e2e record of the AI Platform console screens (2026-11-09)
