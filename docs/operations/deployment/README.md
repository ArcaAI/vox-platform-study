# Deployment — CI-side image promotion into the cluster GitOps repo

Purpose: the CI half of deployment, i.e. how a branch or tag in this repo becomes a digest-pinned image bump in the separate
`hope-v2-deployment`. Last verified: 2026-11-30 against hope-v2@dev-2.3 (`.gitlab-ci.yml`,
`.gitlab/ci/deploy.yml`, `.gitlab/ci/promote.sh`, `.gitlab/ci/lib/image-tags.sh`) and the deployment repo's
`deployment/argocd/` and README. The live cluster was not re-read.

HOPE runs in Kubernetes (k3s, Argo CD GitOps). This repo's GitLab CI builds, scans and publishes images; it never touches the
cluster. **Every k8s manifest, the Argo CD config and the deploy / rollback / upgrade runbooks live in `hope-v2-deployment`**
(a sibling checkout, `~/Desktop/igglo/ARCAAI/hope-v2-deployment`; there is no `deployment/` directory in this monorepo). Start
there:

| Need | Deployment repo document |
|---|---|
| Overview, overlays, repo layout | `README.md` |
| New environment on any Kubernetes | `docs/deploying-to-any-kubernetes.md` |
| Vault and secrets on a fresh cluster | `docs/vault-fresh-cluster-bootstrap.md` |
| Operate or debug the dev cluster, rollback | `docs/deployment-runbook.md` |
| What the deployment repo's CI gates prove | `docs/ci-and-template-readiness.md` |
| Public hostnames, tunnel, DNS | `docs/exposure-and-access.md` |

## How promotion works

Promotion is digest-pinned and decided by the ref a pipeline runs on (`.gitlab-ci.yml` `workflow:rules`, jobs in
`.gitlab/ci/deploy.yml`, script `.gitlab/ci/promote.sh`):

| Ref | `PIPELINE_TYPE` | CI job | Overlay pinned in `hope-v2-deployment` |
|---|---|---|---|
| `dev-*` (active branch `dev-2.3`) | `dev` | `promote-dev`, automatic | `deployment/k8s/overlays/dev` |
| `staging-*` | `staging` | `promote-staging`, automatic | `deployment/k8s/overlays/staging` |
| a protected `vX.Y.Z` tag | `tag_release` | `promote-prod`, **manual** | `deployment/k8s/overlays/prod` |

Each `promote-*` job resolves the already-built `sha-<sha8>` image digest (`docker buildx imagetools inspect`), pins the target
overlay's `images:` block to that `sha256:` digest, records a stamp under the deployment repo's
`deployment/k8s/promotion-state/`, commits and pushes to `hope-v2-deployment`'s `main`. Only `promote-prod` pushes a registry
tag (the `vX.Y.Z` release tag, `lib/image-tags.sh`); dev and staging push none. A freshness guard refuses to pin an image
older than the one already pinned; `PROMOTE_ALLOW_STALE=true` overrides it for a deliberate rollback. The job needs
`DEPLOY_REPO_URL` and `DEPLOY_TOKEN` (a masked CI variable with `write_repository` on the deployment repo, or Vault
`deploy/DEPLOY_TOKEN` once CI Vault login is set up; see [`../vault/README.md`](../vault/README.md) §3). It never rebuilds an
image and is the only thing this pipeline does to that repo: Argo CD, watching `main` there, applies the change.
`verify-dev`, `verify-staging` and `verify-prod` then check that the environment serves the promoted build; their variables are
in [`../ci-cd-variables/README.md`](../ci-cd-variables/README.md).

Which environments are live, and each Argo Application's sync policy, are defined by the deployment repo
(`deployment/argocd/application-*.yaml` and its `README.md`); read them there rather than from this page.

## Gotchas

- **Git is the only durable write path.** Under Argo auto-sync, `kubectl apply` / `kubectl edit` / `argocd app rollback` against
  the live cluster can be silently reverted on the next reconcile. A rollback needs a `git revert` pushed to the deployment
  repo's `main`; its `docs/deployment-runbook.md` has the procedure.
- **Migrations are forward-only** (`.claude/rules/02-database-prisma.md`). Rolling back an image does not roll back a schema
  that already migrated past it; a bad deploy that crossed a breaking migration needs a compensating forward migration.
- **A tag does not deploy.** `ALL-*` / `<SVC>-*` tags build images; only the branch pipelines promote to dev and staging, and
  prod needs the separate `vX.Y.Z` tag plus a manual `promote-prod` ([`../versioning.md`](../versioning.md)).

## Related

- [`cdn-edge-requirements.md`](./cdn-edge-requirements.md): strong-ETag preservation for any CDN/WAF in front of HOPE
- [`../ci-cd-variables/README.md`](../ci-cd-variables/README.md): every CI variable the promotion and verify jobs read
- [`../run-images-locally/README.md`](../run-images-locally/README.md): run a built image on a laptop
- [`.claude/rules/09-infrastructure-devops.md`](../../../.claude/rules/09-infrastructure-devops.md): topology, the GitOps write path and configuration tiers
- [`../vault/README.md`](../vault/README.md), [`../observability/README.md`](../observability/README.md): application-side Vault and observability contracts
