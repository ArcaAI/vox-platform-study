# shellcheck shell=sh
# ══════════════════════════════════════════════════════════════════════════════
# Registry tag rules for HOPE images (TASK-1189). Sourced by .build-template
# (templates.yml) and promote.sh; tested by .gitlab/ci/tests/image-tags.test.sh.
#
# Retention depends on these rules. The GitLab cleanup policy (project 6) keeps
# the 5 newest tags of each repo, nothing else. "5 newest tags" means
# "5 versions" only because:
#   - a build pushes ONE tag, the commit hash `sha-<sha8>` (a release-tag build
#     adds the release tag itself, e.g. `ALL-26.11.0`);
#   - a dev/staging promote pushes NO tag: the overlay pins the digest of
#     `sha-<sha8>` (owner decision 2026-11-24);
#   - a prod promote adds the release tag `vX.Y.Z`.
# Adding another per-build or per-promote tag halves the versions kept. Don't.
# What an environment runs is protected only while it is among the 5 newest
# builds of its image (every build is deployed to dev, so dev always is).
# ══════════════════════════════════════════════════════════════════════════════

# build_tags <commit_sha> <commit_tag-or-empty> → space-separated tags; the
# first one is the primary tag (the image's version label).
build_tags() {
  _short_sha=$(printf '%s' "$1" | cut -c1-8)
  if [ -n "${2:-}" ]; then
    printf '%s sha-%s\n' "$(printf '%s' "$2" | sed 's/[^a-zA-Z0-9._-]/-/g')" "$_short_sha"
  else
    printf 'sha-%s\n' "$_short_sha"
  fi
}

# promote_release_tag <env> <commit_tag-or-empty> → the extra tag a promote
# pushes in its re-tag loop: the release tag on prod, nothing elsewhere.
promote_release_tag() {
  if [ "$1" = "prod" ]; then printf '%s\n' "${2:-}"; fi
}
