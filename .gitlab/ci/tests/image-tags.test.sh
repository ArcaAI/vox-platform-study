#!/bin/sh
# ══════════════════════════════════════════════════════════════════════════════
# Tests for .gitlab/ci/lib/image-tags.sh — the registry tag rules (TASK-1189).
#
# The cleanup policy keeps the 5 newest tags per repo. That only means
# "5 versions" if a build pushes ONE tag (the commit hash) and a dev/staging
# promote pushes none (prod adds its release tag). These tests FAIL if a build
# or a dev/staging promote starts pushing a second tag.
#
# Needs nothing but sh.
# Run locally:  sh .gitlab/ci/tests/image-tags.test.sh
# ══════════════════════════════════════════════════════════════════════════════
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../lib/image-tags.sh
. "$HERE/../lib/image-tags.sh"

FAILS=0
pass() { echo "  ok    $1"; }
fail() { echo "  FAIL  $1" >&2; FAILS=$((FAILS + 1)); }
eq() {  # eq <name> <expected> <actual>
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 — expected [$2], got [$3]"; fi
}

SHA="0123456789abcdef0123456789abcdef01234567"

echo "build_tags (AC-1, AC-5)"
eq "dev branch → sha only"       "sha-01234567" "$(build_tags "$SHA" "")"
eq "release tag → tag + sha"     "ALL-26.11.0 sha-01234567" "$(build_tags "$SHA" "ALL-26.11.0")"
eq "release tag is slugged"      "TEXT-1.2.3-rc.1 sha-01234567" "$(build_tags "$SHA" "TEXT-1.2.3-rc.1")"
eq "odd chars are replaced"      "a-b sha-01234567" "$(build_tags "$SHA" "a/b")"

echo "promote_release_tag (AC-2)"
eq "dev pushes no extra tag"     "" "$(promote_release_tag dev "")"
eq "staging pushes no extra tag" "" "$(promote_release_tag staging "")"
eq "prod pushes the release tag" "v1.4.0" "$(promote_release_tag prod "v1.4.0")"

if [ "$FAILS" -gt 0 ]; then
  echo "$FAILS failure(s)" >&2
  exit 1
fi
echo "all image-tags tests passed"
