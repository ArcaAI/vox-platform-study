# CI/CD variables: what DevOps sets, and where

Purpose: every environment-specific value the pipelines use, where it is set and who reads it.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (`.gitlab-ci.yml` `variables:`, `.gitlab/ci/{deploy,templates,notify}.yml`, `.github/CI.md`); variable names were grepped in the CI files, no pipeline was run. Default values that name hosts are in `.gitlab-ci.yml` and are not repeated here.
See also: [deployment/README.md](../deployment/README.md) · [run-images-locally](../run-images-locally/README.md) · [versioning.md](../versioning.md)

## Summary

Every environment-specific value the pipelines use is a variable. GitLab reads CI/CD variables (Settings → CI/CD → Variables), GitHub reads repository or Environment variables and secrets. Images carry no environment value; runtime configuration such as the console's gateway origin lives in the GitOps overlays of `hope-v2-deployment`. Changing any of them needs no YAML edit. Source: TASK-1184.

## Three places, three kinds of value

| Kind | Example | Where it is set | Who reads it |
|---|---|---|---|
| Pipeline settings | registry, deployment repo URL, verify URLs | GitLab CI/CD variables; GitHub vars/secrets | the CI jobs |
| Runtime config per environment | `CONSOLE_GATEWAY_ORIGIN`, `API_URL`, hostnames | `hope-v2-deployment` overlays (`configMapGenerator`, Ingress patches) | the running pods |
| Build identity | version, git sha | written by CI into `/app/build-info.json` | `/health` endpoints |

The pipeline never writes runtime config. Promotion only pins image digests in the overlay, so the same image runs in dev, staging, prod, on-prem and on a laptop. How to run an image locally: [run-images-locally](../run-images-locally/README.md).

## GitLab

Precedence: a project or group CI/CD variable overrides the `variables:` defaults in `.gitlab-ci.yml` and in every job. An environment-scoped variable (scope `dev`, `staging` or `production`) applies to that environment's jobs only. Mark credentials **masked** and **protected**; a protected variable is invisible to unprotected branches.

### Registry and images

| Variable | Default | Used by |
|---|---|---|
| `REGISTRY` | LAN registry address, set in `.gitlab-ci.yml` | every build, scan, sign and mirror job (push side) |
| `PUBLIC_REGISTRY_HOST` | public registry host, set in `.gitlab-ci.yml` | `promote.sh`: the host the cluster pulls from, pinned into overlays |
| `KUSTOMIZE_IMAGE` | `registry.k8s.io/kustomize/kustomize:v5.4.3` | `promote-*` (point at an internal mirror to drop the external pull) |
| `BUILD_CACHE_SUFFIX` | empty | every image build: appended to the layer-cache repo (`<svc>/cache<suffix>`). Set per pipeline (`git push -o ci.variable=BUILD_CACHE_SUFFIX=-r2`) to start fresh caches when a cache repo references blobs the registry lost (`blob unknown to registry` on push) |

### Promotion (deployment repo)

| Variable | Default | Notes |
|---|---|---|
| `DEPLOY_REPO_URL` | the `hope-v2-deployment` repository URL, set in `.gitlab-ci.yml` | GitOps repo the `promote-*` jobs commit to |
| `OVERLAY_PATH` | `deployment/k8s/overlays/<env>` per job | environment-scope it to point an environment elsewhere |
| `PROMOTE_ALLOW_STALE` | unset | `true` for a deliberate rollback (recorded in the stamp) |
| `CI_GIT_AUTHOR_NAME`, `CI_GIT_AUTHOR_EMAIL` | `GitLab CI`, `ci@arcaai.com` | author of CI commits (pins, SDK bumps, backup) |
| Vault: `VAULT_ADDR`, `VAULT_OIDC_AUD`, `VAULT_AUTH_PATH`, `VAULT_KV_MOUNT` | see `.gitlab-ci.yml` | `VAULT_ADDR` empty = Vault off |

Production is promoted only by a protected `vX.Y.Z` tag, and `promote-prod` is a manual job.

### Verify (after each promotion)

`verify-dev`, `verify-staging` and `verify-prod` run `.gitlab/ci/verify-deploy.sh`. Set these environment-scoped:

| Variable | Meaning | dev default |
|---|---|---|
| `VERIFY_API_URL` | gateway base URL; `/api/v1/health` must report this build | the dev gateway URL set in `deploy.yml` (`DEV_HEALTH_URL` is still honoured) |
| `VERIFY_CONSOLE_URL` | console base URL; also the GitLab environment's URL | the dev console URL set in `deploy.yml` |
| `EXPECTED_GATEWAY_ORIGIN` | what the console must tell the browser: the overlay's `CONSOLE_GATEWAY_ORIGIN`, or `same-origin` | the dev overlay's `CONSOLE_GATEWAY_ORIGIN` |
| `VERIFY_TIMEOUT_S`, `VERIFY_INTERVAL_S` | polling | `900`, `15` |

Staging and prod have no defaults. An unset value skips its check with a log line, except that `verify-prod` fails without `VERIFY_API_URL`.

### GitHub backup (`github-backup`)

| Variable | Default | Notes |
|---|---|---|
| `GITHUB_BACKUP_REPO` | `github.com/4bits-vn/project-hope-v2.git` | host/owner/name, no scheme, no credentials |
| `GITHUB_BACKUP_USER`, `GITHUB_BACKUP_TOKEN` | from Vault (`github-backup` set) | never in YAML |

## GitHub

Repository variables apply to every workflow; Environment variables and secrets (Settings → Environments → `dev` / `staging` / `production`) apply to that environment's deploy job and override repository values of the same name.

### Repository

| Name | Type | Purpose |
|---|---|---|
| `IMAGE_REGISTRY` | var | registry host; unset = images build and scan but are not pushed |
| `IMAGE_NAMESPACE` | var | image path; default the lowercased repository |
| `IMAGE_PULL_REGISTRY` | var | host the cluster pulls from, if not `IMAGE_REGISTRY` |
| `REGISTRY_USERNAME`, `REGISTRY_PASSWORD` | secret | login for a registry other than ghcr.io |
| `COSIGN_SIGNING_ENABLED` | var | sign images |
| `DEPLOY_ENVIRONMENTS` | var | which of `dev,staging,production` deploy at all |
| `CI_RUNS_ON`, `CI_ALLOW_HOSTED`, `CI_ROUTER_RUNS_ON`, `RUNNER_ROUTER_TOKEN` | var/secret | runner selection (`.github/CI.md`) |
| `HOPE_GATEWAY_URL`, `HOPE_SVC_CLIENT_ID`, `HOPE_SVC_CLIENT_SECRET` | var/secret | SDK release notification |

### Per Environment (`dev`, `staging`, `production`)

| Name | Type | Purpose |
|---|---|---|
| `DEPLOY_REPO_URL` | var | GitOps deployment repo |
| `DEPLOY_TOKEN` | secret | push token for it |
| `DEPLOY_TOKEN_USERNAME` | var | `x-access-token` (GitHub) or `oauth2` (GitLab) |
| `DEPLOY_OVERLAY_PATH` | var | default `deployment/k8s/overlays/<env>` (`prod` for production) |
| `DEPLOY_GIT_AUTHOR_NAME`, `DEPLOY_GIT_AUTHOR_EMAIL` | var | default `github-actions[bot]` |
| `VERIFY_API_URL`, `VERIFY_CONSOLE_URL`, `EXPECTED_GATEWAY_ORIGIN` | var | as in GitLab above |
| `VERIFY_TIMEOUT_S`, `VERIFY_INTERVAL_S` | var | `900`, `15` |

Production also needs required reviewers on the `production` Environment and a deployment rule limiting it to tags (`.github/RELEASING.md`). `deploy.yml` refuses production for any run that is not for a tag, and fails its verify step without `VERIFY_API_URL`.

## Runtime values in the deployment repo

These are not CI variables. They live in `hope-v2-deployment`, one overlay per environment, and a commit there is the only way to change them (Argo CD applies it).

| Value | Where | Today |
|---|---|---|
| Console → gateway (server side) | `API_URL` in `hope-v2-deployment` → `deployment/k8s/base/config/platform.env` | `http://hope-api:8868` (in-cluster Service) |
| Console → gateway (browser streams) | `CONSOLE_GATEWAY_ORIGIN` in `hope-admin-console-config` | one value per overlay (dev, staging, prod); standalone unset (same-origin) |
| Hostnames | Ingress patches in `overlays/<env>/kustomization.yaml` | per overlay |
| Image digests | `images:` in each overlay | written by `promote-*` only |

New environment or on-prem install: `hope-v2-deployment` → `docs/deploying-to-any-kubernetes.md`. After changing `CONSOLE_GATEWAY_ORIGIN`, set the same value as that environment's `EXPECTED_GATEWAY_ORIGIN`, so verify checks it.
