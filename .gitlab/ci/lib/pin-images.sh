# shellcheck shell=sh
# ══════════════════════════════════════════════════════════════════════════════
# pin_images — set image pins in an overlay WITHOUT re-serialising the rest of it.
#
# Sourced by .gitlab/ci/promote.sh and by .gitlab/ci/tests/pin-images.test.sh.
#
# WHY NOT JUST `kustomize edit set image` ON THE OVERLAY (the 2026-11-18 defect)
#
# `kustomize edit` (5.4.3, and every 5.x checked) round-trips the WHOLE
# kustomization and tries to keep comments with a raw line scan
# (api/internal/... kustfile.go parseCommentedFields): any line whose
# left-trimmed text starts with `#` is a comment — including lines INSIDE a
# `patch: |` block scalar, which are not comments at all but patch text. Those
# lines are attached to the top-level field before them and written out again
# in front of `patches:`, while the block scalar keeps its own copy. So EVERY
# call re-emits every `#` line found inside every patch body, even when the
# digest does not change:
#
#   overlays/dev on 2026-10-01 (647 lines): +51 lines per call
#   overlays/dev on 2026-11-18 (97,639 lines): +60 lines per call
#
# and promote.sh made one call per promoted service (14-16 per promote), which
# is the +840 / +960 lines per promote commit seen since 2026-10-02.
#
# THE FIX: the only part of the overlay a promotion owns is the top-level
# `images:` list. pin_images copies that list into a scratch kustomization that
# contains nothing else, lets `kustomize edit set image` do the edit there (so
# the pin semantics and the list's formatting are exactly kustomize's, as
# before), and splices the resulting list back in place of the original one.
# Every byte outside `images:` is left as it was — and that is CHECKED, not
# assumed: the function fails if anything outside the list changed.
#
# What counts as the `images:` block: a line that is exactly `images:` at
# column 0, followed by the lines that start with `- ` or with two or more
# spaces and then a non-`#` character (the list items kustomize writes). The
# block ends at the first other line (blank line, comment, next key). More
# than one `images:` key, or an `images:` key with an inline value, is refused.
# If there is no `images:` key yet, the new block is appended at the end.
# ══════════════════════════════════════════════════════════════════════════════

# Print the `images:` block of $1 (nothing if absent).
pin_images__extract() {
  awk '
    state == 0 && /^images:[ \t]*$/ { state = 1; print; next }
    state == 1 {
      if ($0 ~ /^- / || $0 ~ /^  +[^ #]/) { print; next }
      state = 2
    }
  ' "$1"
}

# Print $1 with its `images:` block removed.
pin_images__strip() {
  awk '
    state == 0 && /^images:[ \t]*$/ { state = 1; next }
    state == 1 {
      if ($0 ~ /^- / || $0 ~ /^  +[^ #]/) next
      state = 2
    }
    { print }
  ' "$1"
}

# Print $1 with its `images:` block replaced by the contents of file $2
# (appended at the end when $1 has no `images:` block).
pin_images__splice() {
  awk -v blockfile="$2" '
    function emit_block(   l) {
      while ((getline l < blockfile) > 0) print l
      close(blockfile)
      done = 1
    }
    state == 0 && /^images:[ \t]*$/ { state = 1; emit_block(); next }
    state == 1 {
      if ($0 ~ /^- / || $0 ~ /^  +[^ #]/) next
      state = 2
    }
    { print }
    END { if (!done) emit_block() }
  ' "$1"
}

# pin_images <kustomization file> <kustomize image arg>...
#   each arg is what `kustomize edit set image` takes, e.g.
#   hope-v2/api=registry.example/arca/hope-v2/api@sha256:<digest>
# Requires `kustomize` on PATH. Returns non-zero (and leaves the file
# untouched) on any refusal or failure.
pin_images() {
  _pi_file="$1"; shift
  if [ ! -f "$_pi_file" ]; then
    echo "pin_images: no such file: $_pi_file" >&2
    return 1
  fi

  _pi_keys="$(grep -c '^images:' "$_pi_file" || true)"
  if [ "$_pi_keys" -gt 1 ]; then
    echo "pin_images: $_pi_file has ${_pi_keys} top-level images: keys — refusing to guess which one kustomize reads" >&2
    return 1
  fi
  if [ "$_pi_keys" -eq 1 ] && ! grep -q '^images:[ 	]*$' "$_pi_file"; then
    echo "pin_images: $_pi_file has an images: key with an inline value (e.g. 'images: []') — write it as a block list first" >&2
    return 1
  fi

  _pi_work="$(mktemp -d)" || return 1

  {
    printf 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\n'
    pin_images__extract "$_pi_file"
  } > "$_pi_work/kustomization.yaml"

  for _pi_arg in "$@"; do
    if ! ( cd "$_pi_work" && kustomize edit set image "$_pi_arg" ); then
      echo "pin_images: kustomize edit set image ${_pi_arg} failed" >&2
      rm -rf "$_pi_work"
      return 1
    fi
  done

  pin_images__extract "$_pi_work/kustomization.yaml" > "$_pi_work/images.new"
  if [ ! -s "$_pi_work/images.new" ]; then
    echo "pin_images: kustomize produced no images: block — refusing to write" >&2
    rm -rf "$_pi_work"
    return 1
  fi

  pin_images__splice "$_pi_file" "$_pi_work/images.new" > "$_pi_work/out"

  # Post-condition: nothing outside images: changed. This is the check that
  # makes the 2026-11-18 growth impossible to reintroduce silently.
  pin_images__strip "$_pi_file" > "$_pi_work/rest.before"
  pin_images__strip "$_pi_work/out" > "$_pi_work/rest.after"
  if ! cmp -s "$_pi_work/rest.before" "$_pi_work/rest.after"; then
    echo "pin_images: refusing — the edit would change ${_pi_file} OUTSIDE its images: block:" >&2
    diff "$_pi_work/rest.before" "$_pi_work/rest.after" | head -20 >&2 || true
    rm -rf "$_pi_work"
    return 1
  fi

  # `cat >` rather than `mv`: keep the file's inode and mode.
  cat "$_pi_work/out" > "$_pi_file"
  rm -rf "$_pi_work"
}
