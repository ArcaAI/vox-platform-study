#!/bin/sh
# ══════════════════════════════════════════════════════════════════════════════
# lab-image-sync.sh — copy this pipeline's images into the TASK-1184 lab registry
# ══════════════════════════════════════════════════════════════════════════════
#
# Run by the `lab-image-sync` job (.gitlab/ci/lab-sync.yml) inside the crane debug
# image (busybox sh — keep this POSIX).
#
# Why (TASK-1184 OD-W7-2, amended 2026-11-21): the lab cluster must not hold a
# registry credential. CI already authenticates to its own registry with the
# GitLab-provided job credentials, so CI copies the images into a plain registry
# inside the lab (`registry:2` on lab-load), and the lab nodes pull from there
# through a k3s mirror with no credential at all.
#
# For each service in $LAB_IMAGES:
#   src  = $REGISTRY/$CI_PROJECT_PATH/<svc>:sha-<sha8 of this commit>
#   dest = $LAB_REGISTRY/$CI_PROJECT_PATH/<svc>:sha-<sha8>
#   `crane copy` keeps the digest byte-identical; the job then checks
#   dest digest == src digest. A mismatch or a missing source is a red job.
#   Never rebuilds, never re-tags a different digest.
#
# Env:
#   REGISTRY, CI_PROJECT_PATH, CI_COMMIT_SHA     source (same host the build jobs push to)
#   CI_REGISTRY_USER, CI_REGISTRY_PASSWORD       source credentials (GitLab-provided)
#   LAB_REGISTRY   destination host:port, given when the job is played (plain HTTP, lab-only)
#   LAB_IMAGES     space-separated SERVICE_NAMEs (default: the lab overlay's 12 + vllm)
set -eu

: "${REGISTRY:?REGISTRY is required}" "${CI_PROJECT_PATH:?CI_PROJECT_PATH is required}"
: "${CI_COMMIT_SHA:?CI_COMMIT_SHA is required}"
: "${CI_REGISTRY_USER:?CI_REGISTRY_USER is required}" "${CI_REGISTRY_PASSWORD:?CI_REGISTRY_PASSWORD is required}"
: "${LAB_REGISTRY:?LAB_REGISTRY is required: play the job with LAB_REGISTRY=<lab-load host:port>}"

IMAGES="${LAB_IMAGES:-api admin-console database guardrail harness harness-worker nlp qdrant-init stt-ml-runtime stt-worker text tts vllm}"
TAG="sha-$(printf '%s' "$CI_COMMIT_SHA" | cut -c1-8)"

echo "$CI_REGISTRY_PASSWORD" | crane auth login "$REGISTRY" -u "$CI_REGISTRY_USER" --password-stdin

fail=0
for svc in $IMAGES; do
  src="$REGISTRY/$CI_PROJECT_PATH/$svc:$TAG"
  dest="$LAB_REGISTRY/$CI_PROJECT_PATH/$svc:$TAG"
  want="$(crane digest --insecure "$src" 2>/dev/null || true)"
  if [ -z "$want" ]; then
    echo "FATAL: $svc: source $src not found (did its build job pass?)" >&2
    fail=1; continue
  fi
  have="$(crane digest --insecure "$dest" 2>/dev/null || true)"
  if [ "$have" = "$want" ]; then
    echo "SKIP  $svc  $dest already $want"
    continue
  fi
  echo "COPY  $svc  $src -> $dest"
  if ! crane copy --insecure "$src" "$dest"; then
    echo "FATAL: $svc: copy failed" >&2
    fail=1; continue
  fi
  have="$(crane digest --insecure "$dest")"
  if [ "$have" != "$want" ]; then
    echo "FATAL: $svc: $dest is $have after copy, source is $want" >&2
    fail=1; continue
  fi
  echo "OK    $svc  $want"
done

exit "$fail"
