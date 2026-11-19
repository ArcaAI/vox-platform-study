#!/bin/sh
# ══════════════════════════════════════════════════════════════════════════════
# Tests for .gitlab/ci/lib/pin-images.sh — the promotion's overlay edit.
#
# Guards the 2026-11-18 defect: every `kustomize edit set image` on an overlay
# whose patches contain `#` lines re-emitted those lines, so overlays/dev grew
# by ~60 lines per promoted service per promote (97,639 lines). These tests
# FAIL if a promote grows the overlay, touches anything outside `images:`, or
# is not idempotent.
#
# Needs: kustomize on PATH (CI job `promote-pin-idempotence` uses the same
# registry.k8s.io/kustomize/kustomize:v5.4.3 image promote-* extracts it from).
# Run locally:  sh .gitlab/ci/tests/pin-images.test.sh
# ══════════════════════════════════════════════════════════════════════════════
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=../lib/pin-images.sh
. "$HERE/../lib/pin-images.sh"

FIXTURE="$HERE/fixtures/pin-images"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

FAILS=0
pass() { echo "  ok    $1"; }
fail() { echo "  FAIL  $1" >&2; FAILS=$((FAILS + 1)); }

D1="sha256:$(printf '%064d' 2)"
D2="sha256:$(printf '%064d' 3)"
API="hope-v2/api=registry.example/arca/hope-v2/api"
LMS="hope-v2/lmstudio=registry.example/arca/hope-v2/lmstudio"

fresh() {  # fresh <name> → copy of the fixture tree, prints overlay path
  rm -rf "${WORK:?}/${1:?}"; mkdir -p "$WORK/$1"
  cp -R "$FIXTURE/base" "$FIXTURE/overlay" "$WORK/$1/"
  echo "$WORK/$1/overlay/kustomization.yaml"
}

kustomize version >/dev/null 2>&1 || { echo "kustomize is not on PATH" >&2; exit 2; }
echo "pin-images tests (kustomize $(kustomize version))"

# ── 0. Control: does upstream kustomize still duplicate? (informational) ──────
f="$(fresh control)"
before="$(wc -l < "$f")"
( cd "$(dirname "$f")" && kustomize edit set image "${API}@${D1}" && kustomize edit set image "${API}@${D1}" )
after="$(wc -l < "$f")"
if [ "$after" -gt "$before" ]; then
  echo "  info  plain 'kustomize edit set image' x2 grows the fixture ${before} → ${after} lines (the upstream behaviour pin_images works around)"
else
  echo "  info  plain 'kustomize edit set image' no longer grows the fixture (${before} → ${after}); the workaround is now belt-and-braces"
fi

# ── 1. A pin changes only images:, and promoting the same digests twice is a no-op
f="$(fresh idem)"
cp "$f" "$WORK/idem.orig"
pin_images "$f" "${API}@${D1}" "${LMS}@${D1}"
cp "$f" "$WORK/idem.first"
pin_images "$f" "${API}@${D1}" "${LMS}@${D1}"
if cmp -s "$WORK/idem.first" "$f"; then pass "second promote of identical digests is byte-identical"; else fail "second promote changed the overlay:"; diff "$WORK/idem.first" "$f" >&2 || true; fi

pin_images__strip "$WORK/idem.orig" > "$WORK/idem.rest0"
pin_images__strip "$f" > "$WORK/idem.rest1"
if cmp -s "$WORK/idem.rest0" "$WORK/idem.rest1"; then pass "nothing outside images: changed"; else fail "content outside images: changed"; diff "$WORK/idem.rest0" "$WORK/idem.rest1" >&2 || true; fi

# 16 promotes in a row (one per service, like promote.sh) must not grow the file.
n0="$(wc -l < "$f")"; i=0
while [ $i -lt 16 ]; do pin_images "$f" "${API}@${D1}"; i=$((i + 1)); done
n1="$(wc -l < "$f")"
if [ "$n0" -eq "$n1" ]; then pass "16 repeated pins: ${n0} → ${n1} lines"; else fail "16 repeated pins grew the overlay ${n0} → ${n1} lines"; fi

c0="$(grep -c 'Comment line inside a block scalar' "$WORK/idem.orig")"
c1="$(grep -c 'Comment line inside a block scalar' "$f")"
if [ "$c0" -eq "$c1" ]; then pass "patch-body comment count stable (${c1})"; else fail "patch-body comment duplicated ${c0} → ${c1}"; fi

# ── 2. Same pins as the old method: rendered output equals plain kustomize edit
g="$(fresh old)"
( cd "$(dirname "$g")" && kustomize edit set image "${API}@${D2}" && kustomize edit set image "${LMS}@${D2}" )
h="$(fresh new)"
pin_images "$h" "${API}@${D2}" "${LMS}@${D2}"
kustomize build "$(dirname "$g")" > "$WORK/render.old"
kustomize build "$(dirname "$h")" > "$WORK/render.new"
if cmp -s "$WORK/render.old" "$WORK/render.new"; then pass "render identical to plain 'kustomize edit set image'"; else fail "render differs from the old method"; diff "$WORK/render.old" "$WORK/render.new" >&2 || true; fi
if grep -q "image: registry.example/arca/hope-v2/lmstudio@${D2}" "$WORK/render.new" \
   && grep -q "image: registry.example/arca/hope-v2/api@${D2}" "$WORK/render.new"; then
  pass "existing pin updated and new image added (digest-pinned in the render)"
else
  fail "rendered images are not the pinned digests"; grep 'image:' "$WORK/render.new" >&2 || true
fi
pin_images__extract "$g" > "$WORK/images.old"
pin_images__extract "$h" > "$WORK/images.new"
if cmp -s "$WORK/images.old" "$WORK/images.new"; then pass "images: block byte-identical to kustomize's own output"; else fail "images: block formatting differs from kustomize's"; diff "$WORK/images.old" "$WORK/images.new" >&2 || true; fi

# ── 3. No images: key yet → appended, renders
f="$(fresh noimages)"
pin_images__strip "$FIXTURE/overlay/kustomization.yaml" > "$f"
cp "$f" "$WORK/noimg.orig"
pin_images "$f" "${API}@${D1}"
if kustomize build "$(dirname "$f")" | grep -q "image: registry.example/arca/hope-v2/api@${D1}"; then pass "missing images: block is created"; else fail "missing images: block not created"; fi
pin_images__strip "$f" > "$WORK/noimg.rest"
if cmp -s "$WORK/noimg.orig" "$WORK/noimg.rest"; then pass "  …and nothing else changed"; else fail "creating images: changed other content"; fi

# ── 4. Refusals leave the file untouched
f="$(fresh twokeys)"
printf 'images:\n- name: x\n  newTag: y\n' >> "$f"
cp "$f" "$WORK/two.orig"
if pin_images "$f" "${API}@${D1}" 2>/dev/null; then fail "two images: keys were accepted"; else pass "two images: keys refused"; fi
if cmp -s "$WORK/two.orig" "$f"; then pass "  …file untouched"; else fail "refusal modified the file"; fi

f="$(fresh inline)"
pin_images__strip "$FIXTURE/overlay/kustomization.yaml" > "$f"
echo 'images: []' >> "$f"
cp "$f" "$WORK/inline.orig"
if pin_images "$f" "${API}@${D1}" 2>/dev/null; then fail "'images: []' was accepted"; else pass "inline 'images: []' refused"; fi
if cmp -s "$WORK/inline.orig" "$f"; then pass "  …file untouched"; else fail "refusal modified the file"; fi

if pin_images "$WORK/does-not-exist.yaml" "${API}@${D1}" 2>/dev/null; then fail "missing file accepted"; else pass "missing file refused"; fi

echo ""
if [ "$FAILS" -ne 0 ]; then
  echo "pin-images: ${FAILS} failure(s)" >&2
  exit 1
fi
echo "pin-images: all tests passed"
