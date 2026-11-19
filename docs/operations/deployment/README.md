# Deployment — CI-side image promotion into the cluster GitOps repo

## Summary

- Covers the CI half of deployment: how a branch or tag in this repo becomes a digest-pinned image bump in the separate deployment repo (`arca/hope-v2-deployment`). Cluster manifests, Argo CD config and runbooks are in that repo, not here (there is no `deployment/` directory in this monorepo any more).
- Last verified: 2026-11-19 against `.gitlab-ci.yml`, `.gitlab/ci/deploy.yml`, `.gitlab/ci/promote.sh`, deployment repo 99a847d and the live dev snapshot. Applies to `dev`, `staging`, `prod` overlays.
- Live today: only `hope-v2-dev` (one Argo Application, auto-sync with prune ON, selfHeal not set). Argo CD runs on the separate management VM, not in the workload cluster.
- Start at "How it works"; for a new cluster go to the deployment repo's `docs/deploying-to-any-kubernetes.md`, and for Vault/secrets its `docs/vault-fresh-cluster-bootstrap.md`.

HOPE runs entirely in Kubernetes (k3s, Argo CD GitOps). This repo's GitLab CI builds, scans and
publishes images; it never touches the cluster directly. Every k8s manifest, the Argo CD config,
and the actual deploy/rollback/upgrade runbooks live in the SEPARATE `arca/hope-v2-deployment`
repo (a sibling checkout, for example `~/Desktop/igglo/ARCAAI/hope-v2-deployment`) — nothing under this directory
is a cluster manifest, and no path here is relative to that other repo.

## Layout

| Path | What it holds |
|---|---|
| `README.md` | This file — the CI-side promotion mechanics owned by this repo |
| `cdn-edge-requirements.md` | Strong-ETag preservation requirements for any CDN/WAF/proxy in front of HOPE (Cloudflare in front of the admin console today) — without it, optimistic-concurrency writes break after a deploy |
| `helm-kustomize-pattern.md` | The Helm/Kustomize hybrid pattern to follow if a third-party chart is ever vendored into `arca/hope-v2-deployment` — a documented pattern, not something currently built there |

## How it works

Promotion is digest-pinned and driven entirely by which branch or tag a pipeline runs against
(`.gitlab-ci.yml`, `.gitlab/ci/deploy.yml`, script `.gitlab/ci/promote.sh`):

| Ref | `PIPELINE_TYPE` | CI job | Target overlay in `arca/hope-v2-deployment` |
|---|---|---|---|
| `dev-*` (current active branch `dev-2.3`) | `dev` | `promote-dev` — runs automatically | `deployment/k8s/overlays/dev` |
| `staging-*` | `staging` | `promote-staging` — runs automatically | `deployment/k8s/overlays/staging` |
| a protected `vX.Y.Z` tag | `tag_release` | `promote-prod` — manual trigger | `deployment/k8s/overlays/prod` |

Each `promote-*` job resolves the already-built image's `sha-<sha8>` digest (`docker buildx
imagetools inspect`), copies the manifest to the environment tag, pins the target overlay's `images:` block to the
`sha256:` digest, records a promotion stamp under `deployment/k8s/promotion-state/`, commits, and pushes to
`arca/hope-v2-deployment`'s `main`. The job needs `DEPLOY_REPO_URL` and `DEPLOY_TOKEN` (a masked CI variable with
`write_repository` on the deployment repo, or Vault `deploy/DEPLOY_TOKEN` once CI Vault login is set up; see
`docs/operations/vault/README.md` §1.4). It never rebuilds an image, and it is the only thing
this pipeline does to that repo — Argo CD, watching `main` there, is what actually applies the
change to the cluster.

Cluster state (live dev snapshot 2026-11-19; `.claude/rules/09-infrastructure-devops.md` is the long-form
reference): only `hope-v2-dev` is a live namespace with a live Argo `Application`. The `staging`/`prod` overlays
(and `standalone`, plus `eks/overlays/aws-*` for EKS) and their `promote-*` jobs exist and render in the deployment
repo's CI, but no `hope-v2-staging`/`hope-v2-prod` namespace or Application exists yet. Argo CD itself runs on a
separate management VM, not in the workload cluster. Dev Application: auto-sync with prune ON, `selfHeal` not set;
the staging Application is defined with prune and selfHeal off and the prod one with no auto-sync block (see
`deployment/argocd/application-*.yaml` in the deployment repo).

## Gotchas

- **Git is the only durable write path.** Under Argo's auto-sync, `kubectl apply` / `kubectl edit`
  / `argocd app rollback` against the live cluster is not durable on its own — the next reconcile
  (or, once `selfHeal` is on, the very next one regardless of any new commit) can silently revert
  it. A rollback always needs a `git revert` pushed to `arca/hope-v2-deployment`'s `main`, not just
  a live-cluster mutation; the other repo's own runbook has the procedure.
- **Migrations are forward-only** (`.claude/rules/02-database-prisma.md`: "NEVER edit a committed
  migration; roll forward with a new migration"). Rolling back an image does not roll back a
  schema that already migrated past it — a bad deploy that crossed a breaking migration boundary
  needs a compensating forward migration, not an image revert.
- **The only live k3s node is a single machine** (dev snapshot 2026-11-19: node `dell` = Proxmox VM 200 `10.10.1.10`, k3s v1.34.5, 8 time-sliced GPUs from 2 RTX 2000 Ada cards passed through to the VM, StorageClass `local-path` only; see `.claude/rules/09-infrastructure-devops.md` Topology) — there is no second node to fail over to,
  so a k3s or kernel upgrade takes the whole cluster down for its duration; that is a deliberate,
  documented constraint of the platform, not a gap.

## Related

- [`.claude/rules/09-infrastructure-devops.md`](../../../.claude/rules/09-infrastructure-devops.md) — cluster topology, the GitOps write path, and configuration-tier rules (current and authoritative)
- [`.claude/rules/02-database-prisma.md`](../../../.claude/rules/02-database-prisma.md) — the forward-only migration rule
- the separate `arca/hope-v2-deployment` repo (`~/Desktop/igglo/ARCAAI/hope-v2-deployment`) — every k8s manifest, the Argo CD config, and the actual deploy/rollback/k3s-upgrade runbooks (start at its own `README.md` and `docs/deployment-runbook.md`)
- [`cdn-edge-requirements.md`](./cdn-edge-requirements.md), [`helm-kustomize-pattern.md`](./helm-kustomize-pattern.md) — siblings in this directory
- [`../observability/README.md`](../observability/README.md), [`../vault/README.md`](../vault/README.md) — on-call/alerting; the live Vault model (the Vault runbook itself is the deployment repo's `docs/vault-fresh-cluster-bootstrap.md`)
